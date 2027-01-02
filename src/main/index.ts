import { joinMatter, undoJoin } from "@shared/feed";
import { Delegations } from "./delegations";
import { Feed } from "./feed";
import { Meetings } from "./meetings";
import { flushErrorReports, report, reportFromWindow, startErrorReports } from "./errors";
import { featuresOn } from "@shared/errorReport";
import { appendFileSync, existsSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { homedir, hostname, release as osRelease } from "node:os";
import { app, autoUpdater as nativeUpdater, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeImage, net, Notification, protocol, shell, systemPreferences, Tray } from "electron";
import { electronApp, is, optimizer } from "@electron-toolkit/utils";
import { isDestination, KiwiClient, PRODUCTS, type Destination, type Product } from "@shared/kiwi";
import { draftEntry } from "@shared/drafter";
import { parseCsv, typedRows } from "@shared/importMatch";
import { addTypedRow, clearImports, decideRow, editTypedRow, expandRow, linkAll, removeTypedRow, type TypedInput } from "@shared/typed";
import { billingFileName, localDay, rulebooksOf, shortName, termsFor, type BillScope } from "@shared/invoice";
import { billDateBounds, isDay } from "@shared/dateRange";
import { footerTemplate, invoiceHtml, timeSheetHtml } from "@shared/invoiceHtml";
import { applyRules, type AppliedBill } from "@shared/applyRules";
import { timeSheetDocx } from "./docx";
import { readXlsx, ZIP_LIMITS } from "./xlsx";
import { appIcon, chooseApp, installedApps } from "./apps";
import { addProject, archiveProject, closeActivity, setNarrative, deleteEntry, dismissActivities, describeActivities, editEntry, invoiceIssued, issueInvoice, keepLines, keepSeparate, mergeIntoEntry, mergeProjects, nextInvoiceNumber, pendingDays, pendingExpiring, referencedScreenshots, renameMatterNamed, setBilling, setBillingFile, setMatter, updateProject, type BillingSetup, type EntryChange, type InvoiceTerms, type KeepInput, type KeepLine, type Preferences, type ProjectChange, type Workspace } from "@shared/model";
import { dismissDelegation, keepDelegation, type KeepDelegationInput } from "@shared/delegations";
import { addManualTime, editActivityTime, setRowHours, type ManualInput } from "@shared/manual";
import { LOGO_MIN_PX, logoCandidates, siteURL } from "@shared/logo";
import { addRulebook, removeClientRule, removeRulebook, saveClientRule, updateRulebook, type ClientRuleInput, type RulebookInput } from "@shared/clientRulebooks";
import { recordRejection, type RejectionInput } from "@shared/rejection";
import { demoNow } from "@shared/demo";
import { APPROVE_MAX_ROWS, approveRows, keepAdmin, keepOrMerge, type ApproveReport } from "@shared/keep";
import type { AppState } from "@shared/state";
import { entriesCsv } from "@shared/export";
import { PROBLEM_REPORT_KEY, PROBLEM_REPORT_URL, SNIP_MAX_BYTES, problemPayload } from "@shared/problemReport";
import { Capture } from "./capture";
import { launchedAtLogin, openAtLogin, setOpenAtLogin } from "./login";
import { Matters, SUGGEST_ON_OPEN_MS } from "./matters";
import { RulesFeed } from "./rulesFeed";
import { Store } from "./store";
import { Sync, TokenFile } from "./sync";
import { Screenshots, SHOT_SCHEME } from "./screenshots";
import { ExtensionInbox } from "./extensionInbox";
import { registerNativeHost } from "./nativeHost";
import { Updater } from "./updater";
import { acquireLock, backupDaily, removeStaleTemps, WorkspaceFile } from "./workspace";

/* Lawdie Time Capture, main process. One window, one tray item, one workspace file.
   Closing the window does not stop capture; quitting does. */

const argValue = (flag: string): string | null => {
    const index = process.argv.indexOf(flag);
    return index >= 0 && process.argv.length > index + 1 ? process.argv[index + 1] : null;
};

// A verification run captures a window that is usually behind others; without these,
// Chromium stops painting an occluded window and the capture shows a stale frame.
if (argValue("--screenshot")) {
    app.commandLine.appendSwitch("disable-backgrounding-occluded-windows");
    app.commandLine.appendSwitch("disable-renderer-backgrounding");
}

// Screenshots load in the window from this scheme; it must be registered before the app is ready.
protocol.registerSchemesAsPrivileged([{ scheme: SHOT_SCHEME, privileges: { standard: true, secure: true } }]);
// A demo or a verification run keeps its own app data, so it never locks or touches the person's real workspace.
if (process.env.LAWDIE_USER_DATA) app.setPath("userData", process.env.LAWDIE_USER_DATA);

let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let quitting = false;

function createWindow(store: Store, hidden = false): BrowserWindow {
    const window = new BrowserWindow({
        width: 1280,
        height: 860,
        minWidth: 980,
        minHeight: 640,
        title: "Lawdie Time Capture",
        backgroundColor: "#F9F6F2",
        show: false,
        autoHideMenuBar: true,
        titleBarStyle: process.platform === "darwin" ? "hiddenInset" : "default",
        // electron-vite emits the preload as .mjs for a "type": "module" package; ESM preloads need sandbox off.
        webPreferences: { preload: join(__dirname, "../preload/index.mjs"), sandbox: false, contextIsolation: true },
    });
    // Opened at login: straight to the tray; the window waits until someone asks for it.
    // A verification run (--screenshot) stays out of the person's way: shown without focus, see-through, and
    // deaf to the mouse, so it still paints for the capture but nobody can click or type into it.
    // `--visible` keeps it an ordinary window, for a screen recording on a machine nobody is using.
    const quiet = !!argValue("--screenshot") && !process.argv.includes("--visible");
    if (quiet) { window.setFocusable(false); window.setIgnoreMouseEvents(true); window.setOpacity(0); }
    if (!hidden) window.on("ready-to-show", () => (quiet ? window.showInactive() : window.show()));
    window.on("close", (event) => {
        // Capture continues in the background; the tray reopens the window.
        if (!quitting) { event.preventDefault(); window.hide(); }
    });
    window.webContents.setWindowOpenHandler(({ url }) => { void shell.openExternal(url); return { action: "deny" }; });
    if (is.dev && process.env.ELECTRON_RENDERER_URL) void window.loadURL(process.env.ELECTRON_RENDERER_URL);
    else void window.loadFile(join(__dirname, "../renderer/index.html"));
    window.webContents.on("did-finish-load", () => { applyTextSize(window, store); window.webContents.send("state", store.snapshot()); });
    return window;
}

/** Settings' text size is the window's zoom, so everything grows together, layout included. */
function applyTextSize(window: BrowserWindow, store: Store): void {
    if (!window.isDestroyed()) window.webContents.setZoomFactor(store.workspace.preferences.textSize ?? 1);
}

const PRIVACY_PANES = { screen: "Privacy_ScreenCapture", accessibility: "Privacy_Accessibility" } as const;

/** A system notification, if the OS shows them; clicking it opens the window. */
function notify(store: Store, title: string, body: string): void {
    if (!Notification.isSupported()) return;
    const n = new Notification({ title, body });
    n.on("click", () => showWindow(store));
    n.show();
}

/**
 * What a switched-on feature needs from macOS and does not have. An update can lose a grant
 * while System Settings still shows it on (2026-10-23: six days of capture without titles
 * that nobody saw), so this is checked all the time, and the window says so until it is fixed.
 */
function missingPermissions(store: Store, capture: Capture): AppState["missing"] {
    const p = store.workspace.preferences;
    if (process.platform !== "darwin" || !p.captureEnabled) return { screenRecording: false, accessibility: false };
    return {
        screenRecording: (p.captureTitles && capture.titlesRefused) || ((p.captureTitles || p.captureScreenshots === true) && systemPreferences.getMediaAccessStatus("screen") !== "granted"),
        accessibility: p.captureScreenText && !systemPreferences.isTrustedAccessibilityClient(false),
    };
}

/** Shows the window and sends it a route ("whatsnew"), once the page has loaded if the window is new. */
function showRoute(store: Store, route: string): void {
    showWindow(store);
    const contents = mainWindow!.webContents;
    if (contents.isLoading()) contents.once("did-finish-load", () => contents.send("route", route));
    else contents.send("route", route);
}

function showWindow(store: Store): void {
    if (!mainWindow || mainWindow.isDestroyed()) mainWindow = createWindow(store);
    mainWindow.show();
    mainWindow.focus();
}

function buildTray(store: Store, capture: Capture, updater: Updater): void {
    const icon = nativeImage.createFromPath(join(process.resourcesPath ?? "", "resources/brand/tray.png"));
    const fallback = icon.isEmpty() ? nativeImage.createFromPath(join(__dirname, "../../resources/brand/tray.png")) : icon;
    tray = new Tray(fallback.resize({ width: 18, height: 18 }));
    tray.setToolTip("Lawdie Time Capture");
    const refresh = (): void => {
        const on = store.workspace.preferences.captureEnabled;
        const { screenRecording, accessibility } = store.missing;
        const attention = screenRecording || accessibility;
        // Unreviewed time within a week of its cap (pendingExpiring): said here, in the sidebar and on Activity. Never in a demo.
        const expiring = store.workspace.demo ? null : pendingExpiring(store.workspace, Date.now());
        tray?.setToolTip(attention ? "Lawdie Time Capture: needs a permission in System Settings" : expiring ? "Lawdie Time Capture: unreviewed time is about to be removed" : "Lawdie Time Capture");
        const menu = Menu.buildFromTemplate([
            ...(expiring ? [{ label: "⚠ Review time before it is removed…", click: () => showRoute(store, "activity") }, { type: "separator" as const }] : []),
            ...(attention ? [{ label: screenRecording ? "⚠ Allow Screen Recording…" : "⚠ Allow Accessibility…", click: () => showWindow(store) }, { type: "separator" as const }] : []),
            ...(store.updateReady ? [{ label: `Install update ${store.updateReady} and restart`, click: () => updater.install() }, { type: "separator" as const }] : []),
            { label: on ? "Capture is on" : "Capture is paused", enabled: false },
            { label: on ? "Pause capture" : "Enable capture", click: () => { store.change((w) => { w.preferences.captureEnabled = !on; if (on) closeActivity(w, Date.now(), "paused"); }); void capture.sample(); } },
            { type: "separator" },
            { label: "Open Time Capture", click: () => showWindow(store) },
            { label: "What's new", click: () => showRoute(store, "whatsnew") },
            { label: "Report a problem…", click: () => showRoute(store, "report") },
            { label: "Quit", click: () => { quitting = true; app.quit(); } },
        ]);
        tray?.setContextMenu(menu);
    };
    refresh();
    store.subscribe(refresh);
    tray.on("click", () => showWindow(store));
}

app.whenReady().then(() => {
    electronApp.setAppUserModelId("co.lawdie.timecapture.desktop");
    if (!app.requestSingleInstanceLock()) { app.quit(); return; }

    const userData = app.getPath("userData");
    const workspacePath = argValue("--workspace") ?? join(userData, "workspace.json");
    let releaseLock: (() => void) | null = null;
    try {
        releaseLock = acquireLock(join(workspacePath, ".."));
    } catch (err) {
        dialog.showErrorBox("Lawdie Time Capture", err instanceof Error ? err.message : String(err));
        app.quit();
        return;
    }

    // Before anything is loaded or saved: leftovers of a save cut short go, and today's copy is taken (backups/, 7 days).
    removeStaleTemps(join(workspacePath, ".."));
    backupDaily(workspacePath);
    setInterval(() => backupDaily(workspacePath), 60 * 60_000);
    const store = new Store(new WorkspaceFile(workspacePath), app.getVersion());
    // Errors go to Honeybadger from a release build, unless the person switches reports off; the harness and demo runs never send.
    // LAWDIE_REPORT_ERRORS=1 lets an unpackaged build send (to prove the key and the path); LAWDIE_TEST_ERROR=1 reports one test error at launch.
    startErrorReports({ version: app.getVersion(), packaged: process.env.LAWDIE_REPORT_ERRORS === "1" || (app.isPackaged && !argValue("--screenshot") && !process.env.LAWDIE_USER_DATA), userData, enabled: () => store.workspace.preferences.crashReports !== false, features: () => featuresOn(store.workspace.preferences, (store.workspace.sync?.targets ?? []).map((t) => t.product)) });
    store.onError = report;
    if (process.env.LAWDIE_TEST_ERROR === "1") setTimeout(() => report("test", new Error("Honeybadger test from Lawdie Time Capture"), { reason: "LAWDIE_TEST_ERROR" }), 3000);
    if (store.loadFailed) report("store", new Error("The workspace could not be loaded"), { reason: "loadFailed" });
    // A crash, not a quit: "clean-exit" is normal and "killed" is the OS or the person (force quit, a SIGTERM).
    app.on("render-process-gone", (_e, _wc, details) => { if (details.reason !== "clean-exit" && details.reason !== "killed") report("renderer", new Error(`Renderer process gone: ${details.reason}`), { reason: String(details.exitCode) }); });
    app.on("child-process-gone", (_e, details) => { if (details.reason !== "clean-exit" && details.reason !== "killed") report("child", new Error(`${details.type} process gone: ${details.reason}`), { reason: String(details.exitCode) }); });
    ipcMain.on("reportError", (_e, payload: unknown) => reportFromWindow(payload));
    const shots = new Screenshots(join(workspacePath, "..", "screenshots"));
    shots.serve();
    if (store.file.startedFresh) shots.protectExisting();
    const capture = new Capture(store, shots);
    // Files nothing refers to any more (dismissed, pruned, cleared, an entry deleted): at launch, then hourly.
    const collectShots = (): void => { if (!store.loadFailed) shots.collect(referencedScreenshots(store.workspace)); };
    setTimeout(collectShots, 60_000);
    setInterval(collectShots, 60 * 60_000);
    // The browser extension's bridge: the browsers are told where the Native Messaging host is (never by a harness,
    // demo or scratch-userData run, which registerNativeHost refuses itself), and what the host leaves in the inbox
    // under userData is read in. Registering touches a few small files (and reg.exe on Windows), so it waits a moment.
    // A run on a workspace elsewhere (--workspace) with the person's own userData leaves their inbox alone: what is
    // read is deleted, and it must only ever go into their own workspace.
    const extensionInbox = new ExtensionInbox(store, shots);
    if (!argValue("--workspace") || process.env.LAWDIE_USER_DATA) extensionInbox.start();
    setTimeout(() => {
        const result = registerNativeHost();
        if (result.error) console.warn("[native-host]", result.error);
        store.setExtensionBridge(result);
    }, 2_000);
    // Office probe failures go to a log beside the workspace: the one place to look when
    // "Read Office document details" is on and nothing arrives (a denied permission, a
    // modal dialog in Office, a timeout).
    capture.office.onError = (officeApp, message) => {
        try { appendFileSync(join(userData, "office.log"), `${new Date().toISOString()} ${officeApp}: ${message}\n`); } catch { /* best effort */ }
    };
    capture.screen.onError = (message) => {
        try { appendFileSync(join(userData, "screen-text.log"), `${new Date().toISOString()} ${message}\n`); } catch { /* best effort */ }
    };
    const deviceLabel = process.platform === "darwin" ? "Mac" : "PC";
    const tokens = new TokenFile(join(userData, "kiwi-token.bin"));
    const sync = new Sync(store, tokens, deviceLabel);
    const matters = new Matters(store, tokens, shots);
    const feed = new Feed(store, tokens);
    const meetings = new Meetings(store, tokens);
    const delegations = new Delegations(store, tokens);
    const updater = new Updater(store);
    // `--rules-feed <url|file>`: client billing rules from the billing system; `--demo <seed.json>`: a demo workspace the feed's console drives.
    let rulesFeed: RulesFeed | null = null;
    try {
        rulesFeed = new RulesFeed(store, argValue("--rules-feed") ?? process.env.LAWDIE_RULES_FEED ?? null, argValue("--demo") ?? process.env.LAWDIE_DEMO_SEED ?? null, join(workspacePath, ".."));
    } catch (err) {
        dialog.showErrorBox("Lawdie Time Capture", `The demo seed could not be read. ${err instanceof Error ? err.message : String(err)}`);
    }
    // A demo runs on its seeded day's clock, so time kept on that day is never "in the future".
    const clock = (): number => demoNow(store.workspace, Date.now());

    // IPC: the window asks, the store answers. Every mutation goes through store.change.
    ipcMain.handle("importNow", () => feed.pull());
    ipcMain.handle("meetingsNow", () => meetings.pull());
    ipcMain.handle("delegationsNow", () => delegations.pull());
    ipcMain.handle("keepDelegation", (_e, id: string, input: KeepDelegationInput) => store.change((w) => { keepDelegation(w, String(id), input, clock()); }));
    ipcMain.handle("dismissDelegation", (_e, id: string) => store.change((w) => dismissDelegation(w, String(id))));
    ipcMain.handle("joinMatter", (_e, localID: string, remoteID: string) => store.change((w) => joinMatter(w, localID, remoteID)));
    ipcMain.handle("undoJoin", (_e, localID: string) => store.change((w) => undoJoin(w, localID)));
    ipcMain.handle("declineJoin", (_e, localID: string) => store.change((w) => { const j = w.feed?.joins.find((j) => j.local_id === localID && !j.status); if (j) j.status = "declined"; }));
    ipcMain.handle("state", () => store.snapshot());
    ipcMain.handle("setCapture", (_e, on: boolean) => { const ok = store.change((w) => { w.preferences.captureEnabled = on; if (!on) closeActivity(w, Date.now(), "paused"); }); void capture.sample(); return ok; });
    ipcMain.handle("setPreference", (_e, key: keyof Preferences, value: Preferences[keyof Preferences]) => {
        const ok = store.change((w) => {
            if (key === "captureTitles" && w.preferences.captureTitles !== value) closeActivity(w, Date.now(), "privacy-change");
            if (key === "captureDocuments" && w.preferences.captureDocuments !== value) { closeActivity(w, Date.now(), "privacy-change"); capture.office.reset(); }
            if (key === "captureScreenText" && w.preferences.captureScreenText !== value) { closeActivity(w, Date.now(), "privacy-change"); capture.screen.reset(); }
            (w.preferences as Record<string, unknown>)[key] = value;
            if (key === "excludedOwnerIDs" && w.currentActivity && Array.isArray(value) && value.includes(w.currentActivity.ownerID)) w.currentActivity = null;
        });
        if (ok && key === "textSize") for (const window of BrowserWindow.getAllWindows()) applyTextSize(window, store);
        if (ok && key === "importKiwiTime") { feed.cancel(); if (value === true) void feed.pull(); }
        if (ok && (key === "importMeetings" || key === "meetingTranscripts")) { meetings.cancel(); if (value === true) void meetings.pull(); }
        if (ok && key === "followDelegations") { delegations.cancel(); if (value === true) void delegations.pull(); }
        if (ok && key === "suggestMatters" && value === true) void matters.suggest();
        // macOS shows its Accessibility prompt (once) when on-screen text is switched on.
        if (ok && key === "captureScreenText" && value === true && process.platform === "darwin") systemPreferences.isTrustedAccessibilityClient(true);
        return ok;
    });
    // Kept, or merged into the entry kept the same day on that matter (`keepOrMerge`, as Approve does).
    // A row kept as non-billable admin: the billed hours it came to, or null when it was refused.
    ipcMain.handle("keepAdmin", (_e, ids: string[]) => {
        let hours: number | null = null;
        const ok = store.change((w) => { hours = keepAdmin(w, (Array.isArray(ids) ? ids : []).map(String), clock()).hours; });
        return ok ? hours : null;
    });
    ipcMain.handle("keepActivity", (_e, ids: string | string[], input: KeepInput) => store.change((w) => { keepOrMerge(w, Array.isArray(ids) ? ids : [ids], input, clock()); }));
    ipcMain.handle("keepLines", (_e, lines: KeepLine[]) => store.change((w) => { keepLines(w, Array.isArray(lines) ? lines : [], clock()); }));
    // Approve: the window sends only the rows' activity ids; what each becomes is worked out here, from the workspace as it is now.
    ipcMain.handle("approveRows", (_e, rows: unknown) => {
        const clean = (Array.isArray(rows) ? rows : []).slice(0, APPROVE_MAX_ROWS).map((r) => (Array.isArray(r) ? r : []).filter((x): x is string => typeof x === "string").slice(0, 2000)).filter((r) => r.length);
        let report: ApproveReport | null = null;
        const ok = store.change((w) => { report = approveRows(w, clean, clock()); });
        return ok ? report : null;
    });
    ipcMain.handle("editEntry", (_e, id: string, change: EntryChange) => store.change((w) => { editEntry(w, String(id), change ?? {}, clock()); }));
    // Time put in or corrected by hand (src/shared/manual.ts): it waits in review like captured time.
    ipcMain.handle("addManualTime", (_e, input: ManualInput) => store.change((w) => { addManualTime(w, { startedAt: String(input?.startedAt ?? ""), endedAt: String(input?.endedAt ?? ""), note: typeof input?.note === "string" ? input.note : "", matter: typeof input?.matter === "string" ? input.matter : null, ...(typeof input?.like === "string" ? { like: input.like } : {}) }, clock()); }));
    ipcMain.handle("editActivityTime", (_e, id: string, startedAt: string, endedAt: string) => store.change((w) => editActivityTime(w, String(id), String(startedAt), String(endedAt), clock())));
    ipcMain.handle("setRowHours", (_e, ids: string[], hours: number | null) => store.change((w) => setRowHours(w, Array.isArray(ids) ? ids.map(String) : [], hours === null ? null : Number(hours))));
    ipcMain.handle("dismissActivity", (_e, ids: string | string[]) => store.change((w) => dismissActivities(w, Array.isArray(ids) ? ids : [ids])));
    ipcMain.handle("deleteEntry", (_e, id: string) => store.change((w) => deleteEntry(w, id)));
    ipcMain.handle("describeActivities", (_e, ids: string[], text: string) => store.change((w) => describeActivities(w, Array.isArray(ids) ? ids : [], typeof text === "string" ? text : "")));
    ipcMain.handle("mergeIntoEntry", (_e, ids: string[], entryID: string) => store.change((w) => mergeIntoEntry(w, Array.isArray(ids) ? ids : [], String(entryID))));
    ipcMain.handle("keepSeparate", (_e, ids: string[], entryID: string) => store.change((w) => keepSeparate(w, Array.isArray(ids) ? ids : [], String(entryID))));
    ipcMain.handle("renameMatter", (_e, from: string, to: string) => store.change((w) => renameMatterNamed(w, String(from), String(to))));
    ipcMain.handle("setMatter", (_e, ids: string[], matter: string | null) => store.change((w) => setMatter(w, Array.isArray(ids) ? ids : [], typeof matter === "string" ? matter : null)));
    ipcMain.handle("suggestMatters", (_e, fromButton: boolean) => matters.suggest(fromButton === true ? 0 : SUGGEST_ON_OPEN_MS));
    ipcMain.handle("updateProject", (_e, id: string, change: ProjectChange) => store.change((w) => updateProject(w, String(id), {
        ...(typeof change?.name === "string" ? { name: change.name } : {}),
        ...(typeof change?.client === "string" ? { client: change.client } : {}),
        ...(typeof change?.hourlyRate === "number" ? { hourlyRate: change.hourlyRate } : {}),
        ...(typeof change?.matterNumber === "string" ? { matterNumber: change.matterNumber } : {}),
        ...(Array.isArray(change?.billTo) ? { billTo: change.billTo.map(String) } : {}),
        ...(change?.codeSet !== undefined ? { codeSet: change.codeSet } : {}),
    })));
    // A matter made on the Matters page: its id, or null when it was refused (no name, a name already taken).
    ipcMain.handle("addProject", (_e, input: { name: string; client?: string; hourlyRate?: number; matterNumber?: string }) => {
        let id: string | null = null;
        const ok = store.change((w) => { id = addProject(w, { name: String(input?.name ?? ""), client: String(input?.client ?? ""), hourlyRate: Number(input?.hourlyRate ?? 0), matterNumber: String(input?.matterNumber ?? "") }, clock()).id; });
        return ok ? id : null;
    });
    ipcMain.handle("mergeProjects", (_e, fromID: string, intoID: string) => store.change((w) => mergeProjects(w, String(fromID), String(intoID))));
    ipcMain.handle("archiveProject", (_e, id: string, archived: boolean) => store.change((w) => archiveProject(w, String(id), archived === true)));
    ipcMain.handle("clearActivity", () => { const ok = store.change((w) => { w.activities = []; w.currentActivity = null; w.preferences.captureEnabled = false; }); if (ok) store.say("Activity cleared and capture paused. Saved time entries are unchanged."); return ok; });
    ipcMain.handle("connectKiwi", (_e, destination: Destination, servers: Partial<Record<Product, string>>, token: string) => sync.connect(isDestination(destination) ? destination : "kiwi", servers ?? {}, token));
    ipcMain.handle("disconnectKiwi", () => { feed.cancel(); meetings.cancel(); delegations.cancel(); sync.disconnect(); });
    ipcMain.handle("syncNow", () => sync.syncNow());
    ipcMain.handle("installUpdate", () => updater.install());
    ipcMain.handle("setAutoSync", (_e, on: boolean) => store.change((w) => { if (w.sync) w.sync.autoSync = on; }));
    ipcMain.handle("openAtLogin", () => openAtLogin());
    ipcMain.handle("setOpenAtLogin", (_e, on: boolean) => { setOpenAtLogin(on === true); return openAtLogin(); });
    ipcMain.handle("dismissMessage", () => { store.error = null; store.notice = null; store.publish(); });
    // Kept entries as CSV, where the person chooses. Excel reads UTF-8 only with the BOM.
    ipcMain.handle("exportCsv", async (_e, ids: string[], name: string) => {
        const parent = BrowserWindow.getFocusedWindow() ?? mainWindow;
        const options = { title: "Export kept time", defaultPath: join(app.getPath("documents"), String(name || "Lawdie time.csv")), filters: [{ name: "CSV", extensions: ["csv"] }] };
        const { canceled, filePath } = parent ? await dialog.showSaveDialog(parent, options) : await dialog.showSaveDialog(options);
        if (canceled || !filePath) return false;
        try {
            await writeFile(filePath, "\uFEFF" + entriesCsv(store.workspace, Array.isArray(ids) ? ids.map(String) : []), "utf8");
            store.say(`Exported to ${filePath}.`);
            return true;
        } catch (err) {
            store.error = `Could not export: ${err instanceof Error ? err.message : String(err)}`;
            store.publish();
            return false;
        }
    });
    ipcMain.handle("openScreenshot", (_e, name: string) => { const file = shots.file(String(name)); if (file) void shell.openPath(file); });
    ipcMain.handle("showDataFolder", () => shell.showItemInFolder(workspacePath));
    // Report a problem (src/shared/problemReport.ts): a picture of part of the window, taken while the window has its
    // text and pictures hidden (Report.tsx), and the report sent to the problem-reports Lambda. Resolves to a problem, or null.
    ipcMain.handle("captureSnip", async (e, rect: unknown) => {
        const r = rect as { x?: unknown; y?: unknown; width?: unknown; height?: unknown } | null;
        if (!r || ![r.x, r.y, r.width, r.height].every((n) => typeof n === "number" && Number.isFinite(n))) return null;
        // The window's CSS pixels are zoomed by Settings' text size; capturePage takes the window's own.
        const zoom = e.sender.getZoomFactor();
        const shot = await e.sender.capturePage({ x: Math.round((r.x as number) * zoom), y: Math.round((r.y as number) * zoom), width: Math.max(1, Math.round((r.width as number) * zoom)), height: Math.max(1, Math.round((r.height as number) * zoom)) });
        const { width, height } = shot.getSize();
        let fit = Math.min(1, 1600 / width, 1600 / height);
        for (let i = 0; i < 6; i++, fit *= 0.7) {
            const png = (fit < 1 ? shot.resize({ width: Math.round(width * fit), height: Math.round(height * fit) }) : shot).toPNG();
            if (png.length <= SNIP_MAX_BYTES) return "data:image/png;base64," + png.toString("base64");
        }
        return null;
    });
    ipcMain.handle("sendProblemReport", async (_e, input: unknown): Promise<string | null> => {
        const payload = problemPayload(input, { version: app.getVersion(), platform: process.platform, os: osRelease(), account: store.workspace.sync?.targets.find((t) => t.accountEmail)?.accountEmail ?? null });
        if (!payload) return "The report could not be sent: describe the problem in a few words (at most 4,000 characters).";
        try {
            const res = await net.fetch(PROBLEM_REPORT_URL, { method: "POST", headers: { "content-type": "application/json", "x-lawdie-key": PROBLEM_REPORT_KEY }, body: JSON.stringify(payload), signal: AbortSignal.timeout(20_000) });
            if (res.ok) return null;
            report("problemReport", new Error(`Problem report refused: HTTP ${res.status}`));
            return "The report could not be sent. Please try again in a moment.";
        } catch {
            return "The report could not be sent: check your internet connection and try again.";
        }
    });
    ipcMain.handle("openExternal", (_e, url: string) => { if (/^https?:\/\//.test(url)) void shell.openExternal(url); });
    // Copy: an entry's narrative or a matter's number, to paste into the firm's time system. Text only, capped.
    ipcMain.handle("copyText", (_e, text: unknown) => { if (typeof text === "string" && text.length <= 20_000) clipboard.writeText(text); });
    // A narrative's source: an Outlook web link opens in the browser, a document from disk. Looked up here by id, so the window names no paths.
    const localPath = (p: string): string => p.replace(/^~(?=\/)/, homedir());
    ipcMain.handle("openSource", async (_e, id: string, what?: "link" | "path" | "screenshot") => {
        const ev = store.workspace.evidence?.[String(id)];
        const want = what ?? (ev?.link ? "link" : "path");
        if (want === "link" && ev?.link && /^https?:\/\//.test(ev.link)) { await shell.openExternal(ev.link); return null; }
        const file = want === "screenshot" ? ev?.screenshot : want === "path" ? ev?.path : undefined;
        if (file) { const failed = await shell.openPath(localPath(file)); return failed ? `Could not open ${ev?.file ?? "the file"}: ${failed}` : null; }
        return "There is nothing to open for this source yet.";
    });
    // A source's screenshot for the in-app viewer, as a data URL (the page's CSP allows data: images only). Null when it cannot be read.
    ipcMain.handle("screenshotData", (_e, id: string) => {
        const shot = store.workspace.evidence?.[String(id)]?.screenshot;
        if (!shot || !/\.png$/i.test(shot)) return null;
        try { return `data:image/png;base64,${readFileSync(localPath(shot)).toString("base64")}`; } catch { return null; }
    });
    // Draft an entry's narrative again with the drafter chosen in Settings. Model needs Kiwi; without it, the stored parts stand.
    ipcMain.handle("draftNarrative", async (_e, id: string) => {
        const w = store.workspace;
        const entry = w.entries.find((x) => x.id === String(id));
        if (!entry) return { drafter: "rules", message: "That entry no longer exists." };
        try {
            const kiwi = w.sync?.targets.find((t) => t.product === "kiwi");
            const token = kiwi ? tokens.load() : null;
            const client = kiwi && token ? new KiwiClient(kiwi.serverURL, token, fetch, 120_000, PRODUCTS.kiwi.label) : null;
            const d = await draftEntry(w, entry, client ? (body) => client.drafts(body) : null);
            if (d.parts.length) store.change((x) => { setNarrative(x, entry.id, d.parts, d.drafter, clock()); });
            return { drafter: d.drafter, message: null };
        } catch (err) {
            report("drafter", err);
            return { drafter: entry.drafter ?? "model", message: `The narrative was not changed. ${err instanceof Error ? err.message : "The model could not draft this entry."}`.trim() };
        }
    });
    // Import entries typed into the firm's time system (.csv or .xlsx). They show as typed until "Link sources and draft narratives".
    const importFile = (file: string): boolean => {
        try {
            // Sized before it is read: the file is whatever the person was sent.
            if (statSync(file).size > ZIP_LIMITS.file) throw new Error("This file is too large to read.");
            const table = /\.xlsx$/i.test(file) ? readXlsx(readFileSync(file)) : parseCsv(readFileSync(file, "utf8"));
            const year = new Date(clock()).getFullYear();
            const rows = typedRows(table, year, localDay(new Date(clock()).toISOString()));
            if (!rows.length) { store.error = "That file has no time entries in it."; store.publish(); return false; }
            const stamp = Date.now().toString(36);
            // A new import replaces the last one (its decisions undone); entries added on the Time page stay.
            const ok = store.change((w) => {
                clearImports(w);
                w.imported = [...(w.imported ?? []), ...rows.map((r, n) => ({ ...r, id: `import-${stamp}-${n}`, entryID: null, decision: null, linked: false, origin: "import" as const, source: /\.xlsx$/i.test(file) ? "excel" as const : "itimekeep" as const }))];
            });
            if (ok) store.say(`Imported ${rows.length} ${rows.length === 1 ? "entry" : "entries"} from ${basename(file)}.`);
            return ok;
        } catch (err) {
            store.error = `That file could not be read. ${err instanceof Error ? err.message : ""}`.trim();
            store.publish();
            return false;
        }
    };
    ipcMain.handle("importEntries", async () => {
        const res = await dialog.showOpenDialog({ title: "Import time entries", properties: ["openFile"], filters: [{ name: "Time entries", extensions: ["csv", "xlsx"] }] });
        return res.canceled || !res.filePaths[0] ? false : importFile(res.filePaths[0]);
    });
    // Typed entries (src/shared/typed.ts): imported rows and entries added on the Time page. "Expand narrative" and
    // "Link sources and draft narratives" match them to captured work; the window shows the links being made.
    ipcMain.handle("linkImport", () => store.change((w) => { linkAll(w); }));
    ipcMain.handle("expandTyped", (_e, id: string) => store.change((w) => { expandRow(w, String(id)); }));
    ipcMain.handle("importDecision", (_e, id: string, decision: "use" | "keep" | null) => store.change((w) => {
        decideRow(w, String(id), decision === "use" || decision === "keep" ? decision : null);
    }));
    ipcMain.handle("clearImport", () => store.change((w) => { clearImports(w); }));
    ipcMain.handle("addTyped", (_e, input: TypedInput) => store.change((w) => {
        addTypedRow(w, { date: String(input?.date ?? ""), note: String(input?.note ?? ""), hours: input?.hours ?? null, projectID: input?.projectID ?? null }, `typed-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`);
    }));
    ipcMain.handle("editTyped", (_e, id: string, change: { description?: string; hours?: string }) => store.change((w) => {
        editTypedRow(w, String(id), { description: change?.description, hours: change?.hours });
    }));
    ipcMain.handle("removeTyped", (_e, id: string) => store.change((w) => { removeTypedRow(w, String(id)); }));
    // One of a client's rules on or off (the rules page); the older single-client rules follow when they name the same rule.
    ipcMain.handle("setClientRule", (_e, bookKey: string, id: string, enabled: boolean) => store.change((w) => {
        const rule = rulebooksOf(w).find((b) => b.key === String(bookKey))?.rules.find((r) => r.id === String(id));
        if (rule) rule.enabled = enabled === true;
        const legacy = w.clientRules?.rules.find((r) => r.id === String(id));
        if (legacy && (bookKey === "client" || w.clientRulebooks?.[0]?.key === bookKey)) legacy.enabled = enabled === true;
    }));
    // Apply a client's rulebook to the day, or none (generic billing).
    // Rulebooks and rules made in the app (src/shared/clientRulebooks.ts).
    ipcMain.handle("addRulebook", (_e, input: RulebookInput) => { let key = ""; const ok = store.change((w) => { key = addRulebook(w, input); }); return ok ? key : null; });
    ipcMain.handle("updateRulebook", (_e, key: string, input: Partial<RulebookInput>) => store.change((w) => updateRulebook(w, String(key), input)));
    ipcMain.handle("removeRulebook", (_e, key: string) => store.change((w) => removeRulebook(w, String(key))));
    ipcMain.handle("saveClientRule", (_e, key: string, input: ClientRuleInput) => { let id = ""; const ok = store.change((w) => { id = saveClientRule(w, String(key), input); }); return ok ? id : null; });
    ipcMain.handle("removeClientRule", (_e, key: string, id: string) => store.change((w) => removeClientRule(w, String(key), String(id))));
    ipcMain.handle("setBillingClient", (_e, key: string | null) => store.change((w) => {
        w.billingClient = key && rulebooksOf(w).some((b) => b.key === key) ? key : null;
    }));

    /** The matter folder for billing files, or the folder the person picks when it is missing. Null when they cancel. */
    const billingFolder = async (terms: InvoiceTerms, what: string): Promise<string | null> => {
        const folder = terms.folder ? localPath(terms.folder) : "";
        if (folder && existsSync(folder)) return folder;
        const res = await dialog.showOpenDialog({ title: `Where should the ${what} go?`, properties: ["openDirectory", "createDirectory"] });
        return res.canceled || !res.filePaths[0] ? null : res.filePaths[0];
    };
    const saved = (folder: string, name: string, data: Buffer): void => {
        const out = join(folder, name);
        writeFileSync(out, data);
        if (!argValue("--screenshot")) void shell.openPath(out);
        store.say(`Saved ${name} in ${basename(folder)}.`);
    };
    const logoFile = (terms: InvoiceTerms): Buffer | null => { try { return terms.logo ? readFileSync(localPath(terms.logo)) : null; } catch { return null; } };
    // A time sheet or invoice: generic (standard rates, no client rules) or with the client's rules that are on.
    // HTML from src/shared/invoice.ts, printed to PDF in a hidden window, saved in the billing folder, opened.
    /** What a billing file covers. A day (the Time page's, else the demo day, else today), or a matter over a period
     *  from the Invoice sheet; the bill comes from the one function the Time page renders from too. */
    const scopeOf = (w: Workspace, raw: unknown): BillScope => {
        const s = (raw && typeof raw === "object" ? raw : {}) as BillScope;
        if (s.projectID || s.from || s.to) return { projectID: typeof s.projectID === "string" ? s.projectID : null, from: isDay(s.from) ? s.from : null, to: isDay(s.to) ? s.to : null };
        return { day: isDay(s.day) ? s.day : w.demo?.day ?? localDay(new Date(clock()).toISOString()) };
    };
    const billOf = (w: Workspace, mode: string | null | undefined, scope: BillScope): AppliedBill => applyRules(w, scope.day ?? null, mode ?? "generic", scope.day ? null : scope);
    /** The terms a file prints: the seed's for a demo day; else the firm's from Settings with the scope's matter. */
    const termsOfScope = (w: Workspace, scope: BillScope, number = "", through: string | null = null): InvoiceTerms | string => {
        if (w.invoice && !w.billing) return w.invoice;
        if (!w.billing) return "Set up billing first: Settings → Billing, the firm's name and address.";
        const project = scope.projectID ? w.projects.find((p) => p.id === scope.projectID) ?? null : null;
        if (!project && !scope.day) return "Choose the matter the invoice is for.";
        return termsFor(w, project, through ?? scope.to ?? scope.day ?? null, number);
    };
    const modeTag = (bill: AppliedBill): string => (bill.book ? ` (${shortName(bill.book)} rules)` : " (generic)");
    const periodTag = (scope: BillScope, bounds?: { from: string; to: string }): string => {
        if (scope.day) return scope.day;
        if (scope.from || scope.to) return [scope.from, scope.to].filter(Boolean).join(" to ");
        return bounds?.from && bounds?.to ? (bounds.from === bounds.to ? bounds.from : `${bounds.from} to ${bounds.to}`) : "all time";
    };
    const emptyBillMessage = (scope: BillScope): string =>
        !scope.from && !scope.to && !scope.day ? "Nothing to bill: no kept entries on this matter." : "Nothing to bill: no kept entries with a matter in that period.";
    ipcMain.handle("makePdf", async (_e, kind: "timesheet" | "invoice", mode: string = "generic", rawScope?: unknown) => {
        const w = store.workspace;
        const scope = scopeOf(w, rawScope);
        const bill = billOf(w, mode, scope);
        const bounds = billDateBounds(bill.lines, scope);
        const terms = termsOfScope(w, scope, kind === "invoice" ? nextInvoiceNumber(w) : "", bounds.to || null);
        if (typeof terms === "string") return terms;
        if (!bill.lines.length) return emptyBillMessage(scope);
        const png = logoFile(terms);
        const logo = png ? `data:image/png;base64,${png.toString("base64")}` : null;
        const html = kind === "invoice" ? invoiceHtml(w, terms, logo, new Date(clock()), bill) : timeSheetHtml(w, terms, logo, bill);
        const tag = modeTag(bill);
        const name = billingFileName(kind === "invoice" ? `Invoice ${terms.number} ${terms.matter}${tag}` : `Time detail ${terms.timekeeper.name || w.profile?.name || "time"} ${terms.matter || periodTag(scope, bounds)}${tag}`, "pdf");
        const folder = await billingFolder(terms, "PDF");
        if (!folder) return null;
        const win = new BrowserWindow({ show: false, webPreferences: { javascript: false } });
        try {
            await win.loadURL(`data:text/html;charset=utf-8;base64,${Buffer.from(html).toString("base64")}`);
            const pdf = await win.webContents.printToPDF({ pageSize: "Letter", printBackground: true, preferCSSPageSize: true, displayHeaderFooter: true, headerTemplate: "<span></span>", footerTemplate: footerTemplate(terms) });
            saved(folder, name, pdf);
            // The number is used up only once the invoice exists, and the invoice is remembered (a rejection names it); the folder choice is kept for next time.
            if (kind === "invoice" && w.billing) store.change((x) => {
                invoiceIssued(x);
                issueInvoice(x, { number: terms.number, projectID: scope.projectID ?? null, client: terms.client, matter: terms.matter, from: bounds.from, to: bounds.to, mode: bill.mode, issuedAt: new Date(clock()).toISOString(), total: bill.totals.fees, entryIDs: bill.lines.map((l) => l.entryId) });
                if (!x.billing?.folder) setBillingFile(x, "folder", folder);
            });
            return null;
        } catch (err) {
            return `The PDF could not be made. ${err instanceof Error ? err.message : ""}`.trim();
        } finally {
            win.destroy();
        }
    });
    // The time sheet with the client's rules as Word tracked changes and comments (src/main/docx.ts).
    ipcMain.handle("makeDocx", async (_e, mode: string = "generic", rawScope?: unknown) => {
        const w = store.workspace;
        const scope = scopeOf(w, rawScope);
        const bill = billOf(w, mode, scope);
        const bounds = billDateBounds(bill.lines, scope);
        const terms = termsOfScope(w, scope, "", bounds.to || null);
        if (typeof terms === "string") return terms;
        if (!bill.lines.length) return emptyBillMessage(scope);
        const folder = await billingFolder(terms, "time sheet");
        if (!folder) return null;
        try {
            saved(folder, billingFileName(`Time detail ${terms.timekeeper.name || w.profile?.name || "time"} ${terms.matter || periodTag(scope, bounds)}${modeTag(bill)}`, "docx"), await timeSheetDocx(w, terms, logoFile(terms), new Date(), bill));
            if (w.billing && !w.billing.folder) store.change((x) => setBillingFile(x, "folder", folder));
            return null;
        } catch (err) {
            return `The time sheet could not be made. ${err instanceof Error ? err.message : ""}`.trim();
        }
    });
    // A client sent an invoice back: its entries go back to the person, the approved rules join the client's rulebook.
    ipcMain.handle("recordRejection", (_e, input: RejectionInput, approved: ClientRuleInput[]) => {
        let result: { flagged: number; ruleIDs: string[] } | null = null;
        const ok = store.change((w) => { result = recordRejection(w, { ...input, note: String(input?.note ?? ""), by: String(input?.by ?? ""), number: String(input?.number ?? ""), at: new Date(clock()).toISOString() }, Array.isArray(approved) ? approved : []); });
        return ok ? result : null;
    });
    // Settings → Billing: the firm's details, where files go, and the logo (from the firm's website or a file).
    ipcMain.handle("setBilling", (_e, input: BillingSetup) => store.change((w) => setBilling(w, input)));
    ipcMain.handle("chooseBillingFolder", async () => {
        const res = await dialog.showOpenDialog({ title: "Where should invoices and time sheets go?", properties: ["openDirectory", "createDirectory"] });
        if (res.canceled || !res.filePaths[0]) return null;
        store.change((w) => setBillingFile(w, "folder", res.filePaths[0]));
        return null;
    });
    const logoPath = join(workspacePath, "..", "billing-logo.png");
    /** The logo as the window can show it. */
    ipcMain.handle("billingLogo", () => { const b = logoFile({ logo: store.workspace.billing?.logo } as InvoiceTerms); return b ? `data:image/png;base64,${b.toString("base64")}` : null; });
    const keepLogo = (image: Electron.NativeImage): string | null => {
        const { width } = image.getSize();
        if (image.isEmpty() || width < LOGO_MIN_PX) return "That picture is too small for a letterhead.";
        writeFileSync(logoPath, image.toPNG());
        store.change((w) => setBillingFile(w, "logo", logoPath));
        return null;
    };
    /** The firm's logo from its website: the page's own icons and share image, best first (src/shared/logo.ts). */
    ipcMain.handle("fetchLogo", async (_e, typed: string) => {
        if (!store.workspace.billing) return "Save the firm's name first.";
        const site = siteURL(String(typed ?? ""));
        if (!site) return "Enter the firm's website, such as lawdie.co.";
        const get = async (url: string): Promise<Response> => { const c = new AbortController(); const t = setTimeout(() => c.abort(), 8_000); try { return await net.fetch(url, { signal: c.signal, redirect: "follow" }); } finally { clearTimeout(t); } };
        let html = "", base = site;
        try { const page = await get(site); base = page.url || site; html = page.ok ? (await page.text()).slice(0, 500_000) : ""; } catch { /* the well-known paths are still tried */ }
        for (const url of logoCandidates(html, base)) {
            try {
                const res = await get(url);
                if (!res.ok || !/image\//.test(res.headers.get("content-type") ?? "image/")) continue;
                const image = nativeImage.createFromBuffer(Buffer.from(await res.arrayBuffer()));
                if (image.isEmpty() || image.getSize().width < LOGO_MIN_PX) continue;
                return keepLogo(image);
            } catch { /* next candidate */ }
        }
        return "No logo was found on that site. Choose a file instead.";
    });
    // Settings → Capture → Apps that stay private: the apps to pick from, their icons, and a chosen app file.
    ipcMain.handle("installedApps", () => installedApps());
    ipcMain.handle("appIcon", (_e, path: unknown) => (typeof path === "string" && path.length <= 1024 ? appIcon(path) : null));
    ipcMain.handle("chooseApp", () => chooseApp(mainWindow && !mainWindow.isDestroyed() ? mainWindow : null));
    ipcMain.handle("chooseLogo", async () => {
        const res = await dialog.showOpenDialog({ title: "Choose the firm's logo", properties: ["openFile"], filters: [{ name: "Pictures", extensions: ["png", "jpg", "jpeg"] }] });
        if (res.canceled || !res.filePaths[0]) return null;
        try { return keepLogo(nativeImage.createFromPath(res.filePaths[0])); } catch (err) { return `That picture could not be read. ${err instanceof Error ? err.message : ""}`.trim(); }
    });
    ipcMain.handle("removeLogo", () => { store.change((w) => setBillingFile(w, "logo", null)); try { unlinkSync(logoPath); } catch { /* already gone */ } return null; });
    ipcMain.handle("deviceName", () => hostname());
    ipcMain.handle("officeStatus", () => ({ supported: capture.office.supported, errors: Object.fromEntries(capture.office.lastError) }));
    ipcMain.handle("screenTextStatus", () => ({
        supported: capture.screen.supported,
        trusted: process.platform === "darwin" ? systemPreferences.isTrustedAccessibilityClient(false) : true,
        error: capture.screen.lastError,
    }));
    ipcMain.handle("openAccessibilitySettings", () => { if (process.platform === "darwin") void shell.openExternal(`x-apple.systempreferences:com.apple.preference.security?${PRIVACY_PANES.accessibility}`); });
    ipcMain.handle("openPrivacySettings", (_e, pane: keyof typeof PRIVACY_PANES) => { if (process.platform === "darwin" && pane in PRIVACY_PANES) void shell.openExternal(`x-apple.systempreferences:com.apple.preference.security?${PRIVACY_PANES[pane]}`); });
    // macOS applies a new grant to a fresh process only.
    ipcMain.handle("relaunch", () => { quitting = true; app.relaunch(); app.quit(); });

    store.subscribe((state) => { for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.webContents.send("state", state); });

    app.on("browser-window-created", (_e, window) => optimizer.watchWindowShortcuts(window));
    // Opened at login: capture resumes as it was left; a pause survives a restart.
    const atLogin = launchedAtLogin() && openAtLogin();
    mainWindow = createWindow(store, atLogin);
    if (argValue("--route")) mainWindow.webContents.once("did-finish-load", () => mainWindow?.webContents.send("route", argValue("--route")));
    // `--screenshot <file.png>` writes the window as rendered, for verification without a person at the screen.
    const shot = argValue("--screenshot");
    if (shot) {
        mainWindow.webContents.on("console-message", (event) => console.log(`[renderer:${event.level}] ${event.message}`));
        // `--click <css selector>` presses one control first, so a folded part of a screen can be captured open.
        const click = argValue("--click");
        // `--steps "btn:Keep time||type:input[autofocus]=Review draft||click:.fix"` walks a flow first, one step a second:
        // btn: presses the first visible button whose text starts with it, click: a CSS selector, hover: points at one, type: sets an input's value,
        // context: right-clicks one, key: sends a key (key:input=Enter), wait: lets a second pass, tips: logs each visible control that has no tooltip.
        const steps = (argValue("--steps") ?? "").split("||").filter(Boolean);
        const run = (step: string): string => `(() => {
            const s = ${JSON.stringify(step)}; const [kind, ...rest] = s.split(":"); const arg = rest.join(":");
            const visible = (e) => e.offsetParent !== null;
            if (kind === "scroll") { const el = [...document.querySelectorAll(arg)].filter(visible)[0]; console.log("--steps", s, el ? "ok" : "matched nothing"); el?.scrollIntoView({ block: "start" }); return; }
            if (kind === "hover") { const el = [...document.querySelectorAll(arg)].filter(visible)[0]; console.log("--steps", s, el ? "ok" : "matched nothing"); el?.dispatchEvent(new MouseEvent("mouseover", { bubbles: true, relatedTarget: document.body })); return; }
            if (kind === "context") { const el = [...document.querySelectorAll(arg)].filter(visible)[0]; console.log("--steps", s, el ? "ok" : "matched nothing"); if (!el) return;
                const r = el.getBoundingClientRect(); el.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2, clientX: r.left + r.width / 2, clientY: r.bottom - 2 })); return; }
            if (kind === "wait") return;
            if (kind === "key") { const [sel, ...k] = arg.split("="); const el = [...document.querySelectorAll(sel)].filter(visible)[0]; console.log("--steps", s, el ? "ok" : "matched nothing");
                el?.dispatchEvent(new KeyboardEvent("keydown", { key: k.join("="), bubbles: true, cancelable: true })); return; }
            if (kind === "tips") { const bad = [...document.querySelectorAll("button, a[href], select, input:not([type=hidden]), textarea, summary, [role=button], [role=tab], [role=link]")].filter(visible)
                .filter((e) => !(e.getAttribute("title") || e.getAttribute("data-tip") || e.closest("label[title]") || "").toString().trim()).map((e) => e.outerHTML.slice(0, 140));
                console.log("--steps tips", bad.length ? bad.length + " without a tooltip: " + JSON.stringify(bad) : "every visible control has a tooltip"); return; }
            if (kind === "btn") { const el = [...document.querySelectorAll("button")].filter(visible).find((b) => b.textContent.trim().startsWith(arg)); console.log("--steps", s, el ? "ok" : "matched nothing"); el?.click(); return; }
            if (kind === "type") { const [sel, ...t] = arg.split("="); const el = [...document.querySelectorAll(sel)].filter(visible)[0]; console.log("--steps", s, el ? "ok" : "matched nothing"); if (!el) return;
                Object.getOwnPropertyDescriptor(el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype, "value").set.call(el, t.join("=")); el.dispatchEvent(new Event("input", { bubbles: true })); return; }
            const el = [...document.querySelectorAll(arg)].filter(visible)[0]; console.log("--steps", s, el ? "ok" : "matched nothing"); el?.click();
        })()`;
        mainWindow.webContents.once("did-finish-load", () => {
            // The person's pointer can still pass over the see-through window: the page drops real mouse events, so only
            // the scripted steps (untrusted events) hover, click and open things in the capture.
            void mainWindow?.webContents.executeJavaScript(`for (const t of ["mouseover", "mouseout", "mousemove", "mouseenter", "mouseleave", "mousedown", "mouseup", "click", "contextmenu", "wheel"])
                window.addEventListener(t, (e) => { if (e.isTrusted) e.stopImmediatePropagation(); }, true);`);
            if (click) setTimeout(() => void mainWindow?.webContents.executeJavaScript(`(() => { const el = document.querySelector(${JSON.stringify(click)}); console.log("--click", el ? el.textContent.slice(0, 60) : "matched nothing"); el?.click(); })()`), 2500);
            steps.forEach((step, n) => setTimeout(() => void mainWindow?.webContents.executeJavaScript(run(step)), 3000 + n * 1200));
            setTimeout(() => void mainWindow?.webContents.capturePage().then((image) => writeFileSync(shot, image.toPNG())), 4000 + steps.length * 1200);
        });
    }
    buildTray(store, capture, updater);
    // Installing on macOS closes every window BEFORE before-quit; a window that hides on
    // close would cancel that quit and leave the old version running, hidden. This comes first.
    nativeUpdater.on("before-quit-for-update", () => { quitting = true; });
    updater.onReady = (version) => notify(store, "Update ready", `Lawdie Time Capture ${version} is ready. Open the app and press Install now; it restarts in a few seconds.`);
    // A permission newly missing: said in the window (which opens, once a run), the tray and a notification.
    let raised = false;
    const checkPermissions = (): void => {
        const before = store.missing;
        store.setMissing(missingPermissions(store, capture));
        const now = store.missing;
        const lost = (now.screenRecording && !before.screenRecording) || (now.accessibility && !before.accessibility);
        if (!lost || raised || argValue("--screenshot")) return;
        raised = true;
        notify(store, "Lawdie Time Capture needs a permission", now.screenRecording ? "macOS is not allowing Screen Recording, so window titles are not being captured. Open the app to fix it." : "macOS is not allowing Accessibility, so on-screen text is not being read. Open the app to fix it.");
        showWindow(store);
    };
    // Unreviewed time newly within a week of being removed: a notification, once a run. The window, sidebar and tray say it all along.
    let warned = false;
    const checkExpiring = (): void => {
        if (warned || argValue("--screenshot") || store.workspace.demo) return;
        const expiring = pendingExpiring(store.workspace, Date.now());
        if (!expiring) return;
        warned = true;
        notify(store, "Unreviewed time is about to be removed", `Some time you have not kept or dismissed is nearly ${pendingDays(store.workspace.preferences)} days old. The first of it is removed on ${new Date(expiring.removeAt).toLocaleDateString([], { weekday: "long", month: "long", day: "numeric" })}. Open Activity to review it.`);
    };
    setTimeout(checkExpiring, 30_000);
    setInterval(checkExpiring, 60 * 60_000);
    // After capture's first lookups, which are what raise macOS's own prompt.
    setTimeout(checkPermissions, 20_000);
    setInterval(checkPermissions, 15_000);
    store.subscribe(() => { if (store.missing.screenRecording || store.missing.accessibility) checkPermissions(); });
    // On-screen text left on from before, without the permission yet: macOS asks now rather than reads failing quietly.
    if (process.platform === "darwin" && store.workspace.preferences.captureScreenText && !systemPreferences.isTrustedAccessibilityClient(false)) systemPreferences.isTrustedAccessibilityClient(true);
    capture.start();
    sync.start();
    matters.start();
    feed.start();
    meetings.start();
    delegations.start();
    updater.start();
    rulesFeed?.start();
    // `--import <file.csv|.xlsx>` imports time entries at launch, as the Time page's Import entries does (verification, demos).
    const importArg = argValue("--import");
    if (importArg) importFile(importArg);

    // `--kiwi-token <ldt_…> [--kiwi-destination kiwi|crm|both] [--kiwi-server <url>]
    // [--crm-server <url>]` pairs on launch without a person typing the token: provisioning
    // by an admin, and verification. The token is used once and then lives only in the
    // encrypted token file, like one pasted into Settings. The destination defaults to
    // Kiwi, as Settings does; a server left out is that product's default.
    const provisionToken = argValue("--kiwi-token");
    if (provisionToken && !store.workspace.sync) {
        const rawDestination = argValue("--kiwi-destination");
        const destination: Destination = isDestination(rawDestination) ? rawDestination : "kiwi";
        const servers: Partial<Record<Product, string>> = {};
        const kiwiServer = argValue("--kiwi-server"); if (kiwiServer) servers.kiwi = kiwiServer;
        const crmServer = argValue("--crm-server"); if (crmServer) servers.crm = crmServer;
        void sync.connect(destination, servers, provisionToken);
    }

    app.on("second-instance", () => showWindow(store));
    app.on("activate", () => showWindow(store));
    app.on("before-quit", () => { quitting = true; sync.stop(); feed.stop(); meetings.stop(); delegations.stop(); matters.stop(); rulesFeed?.stop(); updater.stop(); extensionInbox.stop(); capture.shutdown(); releaseLock?.(); void flushErrorReports(); });
    // A signal (a kill, the harness's timeout) quits like a person would, so the cleanup above runs; it also keeps the
    // Honeybadger SDK's own signal listener from exiting the process on its own, which it does only when no one else listens.
    for (const signal of ["SIGTERM", "SIGINT"] as const) process.on(signal, () => app.quit());
});

// Closing the last window keeps the process (and capture) alive on every platform; Quit is explicit.
app.on("window-all-closed", () => { /* keep running */ });
