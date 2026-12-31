/* What the Lawdie browser extension hands over on this computer. The Native Messaging host (native/native-host,
   registered by nativeHost.ts) is started by the browser, not by this app, so it only leaves files in a folder:
   shot-<segment>-<epoch ms>.jpg for each picture of a page, and seg-<segment>.json once that sitting has closed.
   This reads the folder: a closed sitting becomes pending activity (ingestBrowserSegment in model.ts decides, and
   refuses one already here or one that came through Kiwi's feed), its pictures move into the screenshots folder under
   the new activity's id when "Take screenshots" is on, and everything read is deleted from the inbox, except when the
   workspace could not be saved: then the files stay and the next pass tries again. A picture is never kept for a
   sitting that was not taken in, for the part of one a call took, while screenshots are off, or while the
   extension's pages are a private app. */

import { mkdirSync, readdirSync, readFileSync, statSync, unlinkSync, watch, writeFileSync, type FSWatcher } from "node:fs";
import { join } from "node:path";
import { app, nativeImage } from "electron";
import { clipImported } from "@shared/feed";
import { EXTENSION_BROWSER_OWNER_ID, SCREENSHOTS_MAX, ingestBrowserSegment, isExcluded, uuid, type BrowserSegmentInput } from "@shared/model";
import { report } from "./errors";
import type { Screenshots } from "./screenshots";
import type { Store } from "./store";

const SEG_FILE = /^seg-([A-Za-z0-9_-]{4,64})\.json$/;
const SHOT_FILE = /^shot-([A-Za-z0-9_-]{4,64})-(\d{13})\.jpg$/;
const DEBOUNCE_MS = 250;
const POLL_MS = 5_000;
const SWEEP_MS = 60 * 60_000;
/** A picture whose sitting never arrived (the browser quit, the extension was removed) goes after a day. */
const ORPHAN_MS = 24 * 60 * 60_000;
/** The host's own limits (native/native-host), checked again: the folder is only as trusted as whoever can write to it. */
const SEGMENT_MAX_BYTES = 65_536;
const SHOT_MAX_BYTES = 4_194_304;
const SHOT_WIDTH = 1440;
const SHOT_QUALITY = 65;

export class ExtensionInbox {
    readonly dir: string;
    private watcher: FSWatcher | null = null;
    private debounce: NodeJS.Timeout | null = null;
    private poll: NodeJS.Timeout | null = null;
    private sweeper: NodeJS.Timeout | null = null;
    private busy = false;
    private again = false;
    private warned = false;

    constructor(private readonly store: Store, private readonly shots: Screenshots, dir: string = join(app.getPath("userData"), "extension-inbox")) {
        this.dir = dir;
    }

    start(): void {
        try { mkdirSync(this.dir, { recursive: true, mode: 0o700 }); } catch { /* the poll tries again */ }
        this.sweep();
        this.drain();
        // Watching is the quick path and is not available everywhere; the poll is what is relied on.
        try { this.watcher = watch(this.dir, () => this.soon()); this.watcher.on("error", () => { this.watcher?.close(); this.watcher = null; }); } catch { this.watcher = null; }
        this.poll = setInterval(() => this.drain(), POLL_MS);
        this.sweeper = setInterval(() => this.sweep(), SWEEP_MS);
    }

    stop(): void {
        this.watcher?.close();
        this.watcher = null;
        if (this.debounce) clearTimeout(this.debounce);
        if (this.poll) clearInterval(this.poll);
        if (this.sweeper) clearInterval(this.sweeper);
        this.debounce = this.poll = this.sweeper = null;
    }

    private soon(): void {
        if (this.debounce) clearTimeout(this.debounce);
        this.debounce = setTimeout(() => { this.debounce = null; this.drain(); }, DEBOUNCE_MS);
    }

    /** Every closed sitting waiting in the folder, oldest first. One pass at a time: a change during a pass runs another after it. */
    drain(): void {
        if (this.busy) { this.again = true; return; }
        // A workspace that did not load takes nothing in, and a demo is never given real time: the files wait.
        if (this.store.loadFailed || this.store.workspace.demo) return;
        this.busy = true;
        try {
            const names = this.names();
            const segments = names.filter((n) => SEG_FILE.test(n)).map((name) => ({ name, at: this.mtime(name) })).sort((a, b) => a.at - b.at || a.name.localeCompare(b.name));
            for (const s of segments) this.take(s.name, names);
        } catch (err) {
            if (!this.warned) { this.warned = true; report("extension-inbox", err); }
        } finally {
            this.busy = false;
            if (this.again) { this.again = false; this.soon(); }
        }
    }

    private take(segName: string, names: readonly string[]): void {
        const segID = SEG_FILE.exec(segName)![1];
        const shotFiles = names.flatMap((name) => { const m = SHOT_FILE.exec(name); return m && m[1] === segID ? [{ name, takenAt: Number(m[2]) }] : []; }).sort((a, b) => a.takenAt - b.takenAt);
        const payload = this.readSegment(segName, segID);
        const activityID = uuid();
        const written: string[] = [];
        let kept: readonly string[] = [];
        let saveFailed = false;
        try {
            if (payload) {
                const prefs = this.store.workspace.preferences;
                // No picture is even written for a sitting that will be refused: capture off, screenshots off, or the extension's pages a private app.
                if (prefs.captureEnabled && prefs.captureScreenshots === true && !isExcluded(prefs, EXTENSION_BROWSER_OWNER_ID)) this.moveShots(shotFiles, activityID, written);
                const changed = this.store.change((w) => {
                    kept = [];
                    const a = ingestBrowserSegment(w, payload, written, activityID);
                    if (a) { clipImported(w, Date.now()); kept = a.screenshots ?? []; } // after clipping, which drops the pictures of time a row lost
                });
                // Refused or not saved: nothing was taken in, and the files wait in the inbox for the next pass.
                if (!changed) { kept = []; saveFailed = true; }
            }
        } finally {
            // Only the pictures the sitting kept stay: none for one not taken in (capture off, seen before, wholly under
            // a call, a failed save), and none taken during a call that took that part of it.
            const keep = new Set(kept);
            for (const name of written) if (!keep.has(name)) this.remove(this.shots.file(name));
            if (!saveFailed) {
                this.remove(join(this.dir, segName));
                for (const s of shotFiles) this.remove(join(this.dir, s.name));
            }
        }
        if (!saveFailed) this.store.setExtensionBridgeLastReceived(new Date().toISOString());
    }

    private readSegment(segName: string, segID: string): BrowserSegmentInput | null {
        try {
            const file = join(this.dir, segName);
            if (statSync(file).size > SEGMENT_MAX_BYTES) return null;
            const raw = JSON.parse(readFileSync(file, "utf8")) as BrowserSegmentInput | null;
            // The file is named by the id inside it; anything else is not the host's work.
            return raw && typeof raw === "object" && !Array.isArray(raw) && raw.id === segID ? raw : null;
        } catch {
            return null;
        }
    }

    /**
     * The sitting's pictures, into the screenshots folder under the activity's id: each must decode, is made at most
     * SHOT_WIDTH wide and written again as a JPEG (so what is kept is a picture this app encoded, whatever the file
     * was). A screenshot's name ends in its time, so two taken in the same millisecond are a millisecond apart here.
     */
    private moveShots(files: readonly { name: string; takenAt: number }[], activityID: string, written: string[]): void {
        let last = 0;
        for (const f of files) {
            if (written.length >= SCREENSHOTS_MAX) break;
            try {
                const from = join(this.dir, f.name);
                if (statSync(from).size > SHOT_MAX_BYTES) continue;
                const image = nativeImage.createFromBuffer(readFileSync(from));
                if (image.isEmpty()) continue;
                const { width } = image.getSize();
                const sized = width > SHOT_WIDTH ? image.resize({ width: SHOT_WIDTH, quality: "good" }) : image;
                const takenAt = Math.max(f.takenAt, last + 1);
                const name = `${activityID}-${takenAt}.jpg`;
                const to = this.shots.file(name);
                if (!to) continue;
                mkdirSync(this.shots.dir, { recursive: true, mode: 0o700 });
                writeFileSync(to, sized.toJPEG(SHOT_QUALITY), { mode: 0o600 });
                written.push(name);
                last = takenAt;
            } catch { /* one unreadable picture does not cost the sitting or the others */ }
        }
    }

    /** Pictures whose sitting never came, and the host's leftovers of a write cut short, once they are a day old. */
    sweep(now = Date.now()): void {
        const names = this.names();
        const waiting = new Set(names.flatMap((n) => { const m = SEG_FILE.exec(n); return m ? [m[1]] : []; }));
        for (const name of names) {
            const shot = SHOT_FILE.exec(name);
            if (!(shot && !waiting.has(shot[1])) && !name.startsWith(".tmp-")) continue;
            const at = this.mtime(name);
            if (at > 0 && now - at > ORPHAN_MS) this.remove(join(this.dir, name));
        }
    }

    private names(): string[] {
        try { return readdirSync(this.dir); } catch { return []; }
    }

    private mtime(name: string): number {
        try { return statSync(join(this.dir, name)).mtimeMs; } catch { return 0; }
    }

    private remove(file: string | null): void {
        if (!file) return;
        try { unlinkSync(file); } catch { /* gone already */ }
    }
}
