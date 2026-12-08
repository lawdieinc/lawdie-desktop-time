/* Screenshots of the window in front, opt-in ("Take screenshots"), so a person reviewing
   their time can see what it was. Taken through Electron's desktopCapturer (macOS: the
   Screen Recording permission window titles already need; Windows: nothing to grant), of
   that one window only, as a JPEG in a folder beside the workspace. They never leave this
   computer, are never synced, and reach only Kiwi's model, one per sitting made small, to write
   that sitting's summary when AI suggestions are on (src/shared/summaries.ts). When to take one and which segment it belongs
   to is src/shared/model.ts (screenshotDue, addScreenshot); a file nothing refers to any
   more (dismissed, pruned, cleared, its entry deleted) is deleted by collect(). */

import { mkdirSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { report } from "./errors";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { desktopCapturer, nativeImage, net, protocol, screen, systemPreferences, type NativeImage } from "electron";
import { cropRectForDisplay } from "@shared/captureSignals";
import { isScreenshotName, screenshotsToDelete } from "@shared/model";

export type WindowBounds = { x: number; y: number; width: number; height: number };
export type ShotResult = { ok: true } | { ok: false; reason: string };

/** The window loads screenshots as lawdie-shot://shot/<name>; registered as privileged before the app is ready. */
export const SHOT_SCHEME = "lawdie-shot";
const SIZE = { width: 1440, height: 900 };
const QUALITY = 65;
/** The width a screenshot is shrunk to before it goes to the model for a sitting's summary. */
const SUMMARY_IMAGE_WIDTH = 960;
/** A file this new may be one just taken and not attached yet: collect() leaves it. */
const COLLECT_GRACE_MS = 10 * 60_000;
/** A capture still going after this long is abandoned; the next one is due in five minutes. */
const CAPTURE_TIMEOUT_MS = 10_000;
/** Holds the time a fresh workspace started beside older screenshots (`protectExisting`). */
const PROTECT_FILE = ".kept-before";

export class Screenshots {
    /** The last failure, logged once per kind rather than every five minutes. */
    private warned = new Set<string>();

    constructor(readonly dir: string) {}

    /**
     * A screenshot made small for the model (sitting summaries, src/shared/summaries.ts): at
     * most SUMMARY_IMAGE_WIDTH wide, JPEG, base64. Null when the file is gone or unreadable.
     */
    forSummary(name: string): string | null {
        const file = this.file(name);
        if (!file) return null;
        try {
            const image = nativeImage.createFromPath(file);
            if (image.isEmpty()) return null;
            const { width } = image.getSize();
            const small = width > SUMMARY_IMAGE_WIDTH ? image.resize({ width: SUMMARY_IMAGE_WIDTH, quality: "good" }) : image;
            return small.toJPEG(70).toString("base64");
        } catch {
            return null;
        }
    }

    /** The file for a name, or null for anything that is not a screenshot name (never a path). */
    file(name: string): string | null {
        return isScreenshotName(name) ? join(this.dir, name) : null;
    }

    /**
     * Capture one window (get-windows' id: the CGWindowID on macOS, the HWND on Windows) to `name`.
     * When the OS refuses to offer the window directly, falls back to capturing the matching display
     * cropped strictly to `bounds`. Still guarded by `stillInFront` before writing.
     */
    async take(windowID: number, name: string, stillInFront: () => Promise<boolean> = async () => true, bounds?: WindowBounds): Promise<ShotResult> {
        const file = this.file(name);
        if (!file) return { ok: false, reason: "invalid screenshot name" };
        if (process.platform === "darwin" && systemPreferences.getMediaAccessStatus("screen") !== "granted") {
            return { ok: false, reason: "Screen Recording permission is off" };
        }
        try {
            let timer: NodeJS.Timeout | undefined;
            const timeout = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), CAPTURE_TIMEOUT_MS); });
            const sources = await Promise.race([desktopCapturer.getSources({ types: ["window"], thumbnailSize: SIZE, fetchWindowIcons: false }), timeout]).finally(() => clearTimeout(timer));
            if (!sources) {
                this.fail("timeout", `window capture took over ${CAPTURE_TIMEOUT_MS / 1000} s`);
                return { ok: false, reason: "capture timed out" };
            }
            const source = sources.find((s) => s.id.split(":")[1] === String(windowID));
            let image: NativeImage | null = source && !source.thumbnail.isEmpty() ? source.thumbnail : null;
            if (!image && bounds && bounds.width >= 32 && bounds.height >= 32) {
                image = await this.captureCroppedScreen(bounds);
            }
            if (!image || image.isEmpty()) {
                this.fail(source ? "empty" : "not-found", `window ${windowID} ${source ? "came back empty" : "was not offered"}`);
                return { ok: false, reason: "window not available" };
            }
            if (!(await stillInFront())) return { ok: false, reason: "switched before capture finished" };
            mkdirSync(this.dir, { recursive: true, mode: 0o700 });
            await writeFile(file, image.toJPEG(QUALITY), { mode: 0o600 });
            return { ok: true };
        } catch (err) {
            this.fail("error", err instanceof Error ? err.message : String(err));
            return { ok: false, reason: "capture failed" };
        }
    }

    /** Capture the display holding `bounds` and crop strictly to the active window's rectangle. */
    private async captureCroppedScreen(bounds: WindowBounds): Promise<NativeImage | null> {
        const display = screen.getDisplayMatching(bounds);
        const targetSize = {
            width: Math.min(2560, Math.max(320, Math.round(display.size.width * display.scaleFactor))),
            height: Math.min(1600, Math.max(200, Math.round(display.size.height * display.scaleFactor))),
        };
        let timer: NodeJS.Timeout | undefined;
        const timeout = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), CAPTURE_TIMEOUT_MS); });
        const sources = await Promise.race([desktopCapturer.getSources({ types: ["screen"], thumbnailSize: targetSize, fetchWindowIcons: false }), timeout]).finally(() => clearTimeout(timer));
        if (!sources?.length) return null;
        const match = sources.find((s) => s.display_id === String(display.id)) ?? (sources.length === 1 ? sources[0] : undefined);
        if (!match || match.thumbnail.isEmpty()) return null;
        const imgSize = match.thumbnail.getSize();
        const rect = cropRectForDisplay(bounds, display.bounds, imgSize);
        if (!rect) return null;
        const cropped = match.thumbnail.crop(rect);
        if (cropped.isEmpty()) return null;
        return rect.width > SIZE.width ? cropped.resize({ width: SIZE.width, quality: "good" }) : cropped;
    }

    /** Delete every screenshot file not in `keep` (and older than a few minutes), never one from before a fresh start (`protectExisting`). */
    collect(keep: Set<string>, now = Date.now()): void {
        let names: string[];
        try { names = readdirSync(this.dir); } catch { return; }
        const files = names.filter(isScreenshotName).flatMap((name) => { try { return [{ name, mtimeMs: statSync(join(this.dir, name)).mtimeMs }]; } catch { return []; } });
        for (const name of screenshotsToDelete(files, keep, now, COLLECT_GRACE_MS, this.protectedBefore())) {
            try { unlinkSync(join(this.dir, name)); } catch { /* gone already */ }
        }
    }

    /**
     * The workspace was started fresh (its file was missing) beside screenshots already on disk: they belong to a
     * workspace this one replaced, so collect() never deletes them. Remembered in the folder, since the new file
     * is saved at once and the next launch would not know.
     */
    protectExisting(now = Date.now()): void {
        try {
            if (!readdirSync(this.dir).some(isScreenshotName) || this.protectedBefore() !== null) return;
            writeFileSync(join(this.dir, PROTECT_FILE), String(now), { mode: 0o600 });
            report("screenshots", new Error("Workspace started fresh beside existing screenshots; they are kept"), { reason: "fresh workspace" });
        } catch { /* no folder: nothing to protect */ }
    }

    private protectedBefore(): number | null {
        try { const t = Number(readFileSync(join(this.dir, PROTECT_FILE), "utf8").trim()); return Number.isFinite(t) ? t : null; } catch { return null; }
    }

    /** Serve lawdie-shot://shot/<name> from the folder; anything else is not found. */
    serve(): void {
        protocol.handle(SHOT_SCHEME, (request) => {
            const file = this.file(decodeURIComponent(new URL(request.url).pathname.slice(1)));
            return file ? net.fetch(pathToFileURL(file).toString()) : new Response("Not found", { status: 404 });
        });
    }

    /** A window the OS does not offer or gives back empty (full screen, another Space, a system window) is expected and
        only logged; a timeout or a thrown error is reported. Each kind once a run. */
    private fail(kind: string, message: string): false {
        if (this.warned.has(kind)) return false;
        if (kind === "not-found" || kind === "empty") console.warn("[screenshots]", message);
        else report("screenshots", new Error(message), { reason: kind });
        this.warned.add(kind);
        return false;
    }
}
