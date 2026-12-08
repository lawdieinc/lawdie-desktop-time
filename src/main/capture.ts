/* The observation layer: which app is in front (or which call is going on behind it), how
   long since the last input, and whether the machine is asleep or locked. get-windows
   answers the first on macOS, Windows and Linux (X11), MicrophoneProbe the call, and
   Electron's powerMonitor the rest everywhere.
   Everything it learns goes through observe() in the shared model; nothing is decided here. */

import { statSync } from "node:fs";
import { powerMonitor, systemPreferences } from "electron";
import { report } from "./errors";
import { activeCall, callApp, type CallApp } from "@shared/calls";
import { classifyMailMode, detectSaveTrigger, extractMailSubject, type OfficeDocSnapshot } from "@shared/captureSignals";
import { addScreenshot, closeActivity, isBrowser, isExcluded, isMail, observe, prune, screenRecordingAttempt, screenshotDue, setScreenshotError, stopTimer, type ActivityTrigger, type Observation } from "@shared/model";
import { MicrophoneProbe } from "./calls";
import { OfficeProbe, officeApp, type OfficeProbeResult } from "./office";
import { ScreenTextReader } from "./screenText";
import type { Screenshots, WindowBounds } from "./screenshots";
import type { Store } from "./store";

export const SAMPLE_MS = 5_000;
const SHOT_FAIL_RETRY_MS = 30_000;

type ForegroundWindow = { id: number; title: string; bounds?: WindowBounds; owner: { name: string; processId: number; bundleId?: string; path: string } };
type WindowOptions = { screenRecordingPermission?: boolean; accessibilityPermission?: boolean };
type GetWindows = { activeWindow(options?: WindowOptions): Promise<ForegroundWindow | undefined>; openWindows(options?: WindowOptions): Promise<ForegroundWindow[]> };

let getWindows: GetWindows | null = null;
async function loadGetWindows(): Promise<GetWindows> {
    // get-windows is ESM-only; the main bundle is CommonJS.
    getWindows ??= (await import("get-windows")) as GetWindows;
    return getWindows;
}

/** The screen is locked (Electron asks the OS: macOS's session, Windows' workstation lock). */
const isLocked = (): boolean => { try { return powerMonitor.getSystemIdleState(1) === "locked"; } catch { return false; } };
const ownerOf = (win: ForegroundWindow): string => (process.platform === "darwin" ? win.owner.bundleId || win.owner.path : win.owner.path);

export class Capture {
    private suspended = false;
    private timer: NodeJS.Timeout | null = null;
    private ticks = 0;
    private sampling = false;
    /** macOS refused Screen Recording (window titles need it): capture goes on without titles until it is allowed. */
    titlesRefused = false;
    /** macOS's own prompt is raised at most once a run: get-windows' check raises it every time it fails. */
    private asked = false;
    /** Last observation, for the window's "Currently in …" line and for tests. */
    lastForeground: Observation = null;
    private lastOfficeDoc: OfficeDocSnapshot | null = null;
    private lastShotFail: { id: string; at: number } | null = null;

    readonly office = new OfficeProbe();
    readonly screen = new ScreenTextReader();
    readonly mic = new MicrophoneProbe();

    constructor(private readonly store: Store, private readonly shots: Screenshots) {}

    start(): void {
        this.timer = setInterval(() => void this.tick(), SAMPLE_MS);
        const monitor = powerMonitor as unknown as { on(event: string, listener: () => void): void };
        // "user-did-resign-active": another person's session took the screen (fast user switching, macOS); it ends like a lock.
        for (const event of ["suspend", "lock-screen", "shutdown", "user-did-resign-active"]) monitor.on(event, () => this.suspend());
        // Waking is not unlocking: after a wake the lock screen is in front until the password, and that is never work.
        // sample() checks the lock itself, so a wake without a lock (no password set) still resumes at once.
        for (const event of ["resume", "unlock-screen", "user-did-become-active"]) monitor.on(event, () => { this.suspended = false; void this.sample(); });
        void this.sample();
    }

    stop(): void {
        if (this.timer) clearInterval(this.timer);
        this.timer = null;
    }

    private async tick(): Promise<void> {
        this.ticks += 1;
        await this.sample();
        if (this.ticks % 720 === 0) this.store.change((w) => prune(w, Date.now())); // hourly
    }

    async sample(): Promise<void> {
        if (this.sampling || this.store.loadFailed) return;
        this.sampling = true;
        try {
            const prefs = this.store.workspace.preferences;
            let foreground: Observation = null;
            /** The window in front, when it is what is observed (not a call behind it): the one a screenshot may be of. */
            let front: ForegroundWindow | undefined;
            const locked = isLocked();
            if (prefs.captureEnabled && !this.suspended && !locked) {
                // A call in progress gets the time wherever the focus is (src/shared/calls.ts).
                const call = activeCall(await this.mic.recording(), prefs.excludedOwnerIDs);
                try {
                    // Exclusions are checked in observe() BEFORE any title is used; the title is
                    // only asked for at all when titles are on (macOS needs Screen Recording for it).
                    const win = await this.foreground(prefs.captureTitles).catch((err) => { if (!call) throw err; });
                    if (call && (!win || callApp(ownerOf(win))?.key !== call.app.key)) {
                        foreground = await this.callWindow(call, prefs.captureTitles);
                        if (foreground) foreground.call = true;
                        this.lastOfficeDoc = null;
                    } else if (win) {
                        const ownerID = ownerOf(win);
                        front = win;
                        foreground = { app: win.owner.name || ownerID, ownerID, title: prefs.captureTitles ? (win.title ?? "").slice(0, 300) : null, isSelf: win.owner.processId === process.pid, call: !!call };
                        // Office document details are asked for only when switched on, only for
                        // the app in front, and never for an excluded app (observe() checks
                        // exclusions before using anything, but the ask itself is avoided too).
                        // Nothing inside an excluded app, a browser (the extension's) or this app is read.
                        const readable = !isExcluded(prefs, ownerID) && !isBrowser(ownerID) && !foreground.isSelf;
                        const office = readable ? officeApp(ownerID) : null;
                        let detail: OfficeProbeResult | null = null;
                        if (prefs.captureDocuments && office) {
                            detail = await this.office.probeDetail(ownerID);
                            foreground.document = detail.document;
                        }
                        if (prefs.captureScreenText && readable && !foreground.document?.excerpt) {
                            // Fall back to Accessibility text when Office AppleScript/COM returned no excerpt (e.g. New Outlook, SharePoint, or missing Automation grant).
                            foreground.screenText = await this.screen.read(ownerID, win.title ?? "", { pid: win.owner.processId, hwnd: win.id });
                        }
                        if (office && office !== "outlook") {
                            const docKey = foreground.document?.path || foreground.document?.name || foreground.title || "";
                            let mtimeMs: number | null = null;
                            const localPath = foreground.document?.path;
                            if (localPath && !/^https?:\/\//i.test(localPath)) {
                                try { mtimeMs = statSync(localPath).mtimeMs; } catch { /* remote or moved */ }
                            }
                            const nextDoc: OfficeDocSnapshot | null = docKey ? { docKey, ...(detail?.saved !== undefined ? { saved: detail.saved } : {}), ...(mtimeMs !== null ? { mtimeMs } : {}) } : null;
                            if (detectSaveTrigger(this.lastOfficeDoc, nextDoc)) {
                                const list: ActivityTrigger[] = [...(foreground.triggers ?? []), "saved"];
                                foreground.triggers = list;
                            }
                            this.lastOfficeDoc = nextDoc;
                        } else {
                            this.lastOfficeDoc = null;
                        }
                        if (readable && isMail(ownerID)) {
                            const mailMode = classifyMailMode({ ownerID, title: foreground.title, probeMode: detail?.mailMode, screenText: foreground.screenText });
                            if (mailMode) foreground.mailMode = mailMode;
                            if (mailMode === "compose" && !foreground.document) {
                                const subject = extractMailSubject(foreground.title);
                                if (subject) foreground.document = { name: subject, path: null, excerpt: null };
                            }
                        }
                    } else {
                        this.lastOfficeDoc = null;
                    }
                } catch (err) {
                    report("capture", err, { reason: "foreground unavailable" });
                }
            } else {
                this.lastOfficeDoc = null;
            }
            this.lastForeground = foreground;
            const idle = powerMonitor.getSystemIdleTime();
            const now = Date.now();
            const hadTimer = this.store.workspace.timer !== null;
            const ok = this.store.change((w) => observe(w, foreground, now, idle, this.suspended || locked));
            if (ok && hadTimer && this.store.workspace.timer === null) this.store.say("Timer stopped at your last active moment. Your time is saved; restart when you're ready.");
            // observe() has already refused a private app, a browser and this app (no segment
            // in progress, so nothing is due); a call behind the window in front is not pictured.
            const shot = ok && front ? screenshotDue(this.store.workspace, now) : null;
            const curID = this.store.workspace.currentActivity?.id ?? "";
            const throttled = !!shot && this.lastShotFail?.id === curID && now - this.lastShotFail.at < SHOT_FAIL_RETRY_MS;
            const stillInFront = async (): Promise<boolean> => (await this.foreground(false).catch(() => undefined))?.id === front?.id;
            if (front && shot && !throttled) {
                const res = await this.shots.take(front.id, shot, stillInFront, front.bounds);
                if (res.ok) {
                    this.lastShotFail = null;
                    this.store.change((w) => { addScreenshot(w, shot); });
                } else {
                    this.lastShotFail = { id: curID, at: now };
                    this.store.change((w) => { setScreenshotError(w, shot, res.reason); });
                }
            }
        } finally {
            this.sampling = false;
        }
    }

    /**
     * The window in front. With titles on, macOS needs Screen Recording, and without it the
     * lookup fails outright; that must cost the titles, never the capture. An update can
     * lose the permission (an ad hoc signature is a new app to macOS, though System Settings
     * still shows the old grant switched on), so this is not rare.
     */
    private async foreground(titles: boolean): Promise<ForegroundWindow | undefined> {
        const ask = (options: WindowOptions) => loadGetWindows().then((gw) => gw.activeWindow(options));
        if (!titles || process.platform !== "darwin") return ask({ screenRecordingPermission: titles, accessibilityPermission: false });
        // macOS answers for a run: a grant takes effect when the app is reopened.
        if (screenRecordingAttempt(systemPreferences.getMediaAccessStatus("screen"), this.asked)) {
            this.asked = true;
            try {
                const win = await ask({ screenRecordingPermission: true, accessibilityPermission: false });
                this.titlesRefused = false;
                return win;
            } catch (err) {
                report("capture", err, { reason: "titles unavailable" });
            }
        }
        const win = await ask({ screenRecordingPermission: false, accessibilityPermission: false });
        // The window says so for as long as it lasts (`missing`, index.ts), not in a notice that can be dismissed or replaced.
        this.titlesRefused = true;
        return win ? { ...win, title: "" } : win;
    }

    /**
     * The call going on behind the window in front: that app's frontmost window (a meeting's
     * title says who or what it is), or just the app when its windows cannot be listed.
     */
    private async callWindow(call: { app: CallApp; ownerID: string }, titles: boolean): Promise<Observation> {
        try {
            const windows = await (await loadGetWindows()).openWindows({ screenRecordingPermission: titles && !this.titlesRefused, accessibilityPermission: false });
            const win = windows.find((w) => callApp(ownerOf(w))?.key === call.app.key);
            if (win) return { app: win.owner.name || call.app.name, ownerID: ownerOf(win), title: titles && win.title ? win.title.slice(0, 300) : null };
        } catch (err) {
            report("capture", err, { reason: "call window unavailable" });
        }
        return { app: call.app.name, ownerID: call.ownerID, title: null };
    }

    suspend(): void {
        this.suspended = true;
        const now = Date.now();
        this.store.change((w) => { closeActivity(w, now, "suspended"); stopTimer(w, now, "timer-suspended"); });
    }

    /** On quit: close what is open at this instant, so nothing is recovered later as a crash. */
    shutdown(): void {
        this.stop();
        const now = Date.now();
        this.store.change((w) => { closeActivity(w, now, "quit"); stopTimer(w, now); });
    }
}
