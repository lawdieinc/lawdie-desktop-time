import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EXTENSION_BROWSER_OWNER_ID, emptyWorkspace, validate, type Workspace } from "@shared/model";
import { ExtensionInbox } from "./extensionInbox";
import { DEFAULT_EXTENSION_IDS, NATIVE_HOST_NAME, linuxConfigRoot, nativeHostManifest, registerNativeHost } from "./nativeHost";
import type { Screenshots } from "./screenshots";
import type { Store } from "./store";

// A stand-in picture decoder: any file that is not empty is a picture 800 px wide, written back as its own bytes.
vi.mock("electron", () => ({
    app: { isPackaged: false, getAppPath: () => process.cwd(), getPath: () => join(tmpdir(), "lawdie-native-host-unused") },
    nativeImage: { createFromBuffer: (data: Buffer) => ({ isEmpty: () => data.length === 0, getSize: () => ({ width: 800, height: 600 }), resize: () => { throw new Error("not resized at this width"); }, toJPEG: () => data }) },
}));
vi.mock("./errors", () => ({ report: vi.fn() }));

// The browser extension's Native Messaging host: the manifest browsers read, and the host program itself
// (native/native-host, built into resources/bin by scripts/build-screen-text.mjs), spoken to as Chrome speaks to it.

const OTHER_ID = "abcdefghijklmnopabcdefghijklmnop";
const MANIFEST = `${NATIVE_HOST_NAME}.json`;

describe("the manifest", () => {
    it("names the host, its program and the extensions that may start it", () => {
        expect(nativeHostManifest("/Applications/Lawdie Time Capture.app/x/native-host", DEFAULT_EXTENSION_IDS)).toEqual({
            name: "co.lawdie.timecapture.native",
            description: expect.any(String),
            path: "/Applications/Lawdie Time Capture.app/x/native-host",
            type: "stdio",
            // The unpacked install and the Chrome Web Store install: the store gives the extension an id of its own.
            allowed_origins: ["chrome-extension://ghheheefppjajgfbdabfjlillnioajkg/", "chrome-extension://lhdlmlmekddnbompeifmjjlmijdlbgdk/"],
        });
    });

    it("leaves out anything that is not an extension id, and lists an id once", () => {
        const m = nativeHostManifest("/bin/host", [...DEFAULT_EXTENSION_IDS, ` ${OTHER_ID} `, OTHER_ID, "", "*", "https://evil.example/", "ABCDEFGHIJKLMNOPABCDEFGHIJKLMNOP", "abc"]);
        expect(m.allowed_origins).toEqual([...DEFAULT_EXTENSION_IDS, OTHER_ID].map((id) => `chrome-extension://${id}/`));
    });
});

describe("registering with the browsers", () => {
    let home: string, appData: string, binary: string;
    beforeEach(() => {
        home = mkdtempSync(join(tmpdir(), "native-host-home-"));
        appData = mkdtempSync(join(tmpdir(), "native-host-data-"));
        binary = join(appData, "native-host-bin");
        writeFileSync(binary, "");
        vi.stubEnv("LAWDIE_USER_DATA", "");
        vi.stubEnv("LAWDIE_EXTENSION_IDS", "");
        vi.stubEnv("XDG_CONFIG_HOME", "");
    });
    afterEach(() => vi.unstubAllEnvs());

    const root = (): string => (process.platform === "darwin" ? join(home, "Library", "Application Support") : join(home, ".config"));
    const read = (file: string) => JSON.parse(readFileSync(file, "utf8")) as ReturnType<typeof nativeHostManifest>;
    const posix = process.platform === "darwin" || process.platform === "linux";

    it.runIf(posix)("writes Chrome's manifest always, and another browser's only where that browser is", () => {
        const brave = join(root(), "BraveSoftware");
        mkdirSync(brave, { recursive: true });
        const result = registerNativeHost({ binaryPath: binary, homeDir: home, appDataDir: appData, skipReg: true, force: true });
        expect(result).toEqual({ registered: true, browsers: ["Chrome", "Brave"], error: null });
        const chrome = join(root(), process.platform === "darwin" ? "Google/Chrome" : "google-chrome", "NativeMessagingHosts", MANIFEST);
        expect(read(chrome)).toEqual(nativeHostManifest(binary, DEFAULT_EXTENSION_IDS));
        expect(read(join(brave, "Brave-Browser", "NativeMessagingHosts", MANIFEST)).path).toBe(binary);
        expect(existsSync(join(root(), process.platform === "darwin" ? "Microsoft Edge" : "microsoft-edge"))).toBe(false);
        expect(existsSync(join(root(), process.platform === "darwin" ? "Chromium" : "chromium"))).toBe(false);
    });

    it.runIf(process.platform === "darwin")("finds every Chromium browser on a Mac that has them", () => {
        for (const dir of ["Google/Chrome Beta", "Chromium", "Arc", "BraveSoftware", "Microsoft Edge", "Vivaldi"]) mkdirSync(join(root(), dir), { recursive: true });
        const result = registerNativeHost({ binaryPath: binary, homeDir: home, appDataDir: appData, force: true });
        expect(result.browsers).toEqual(["Chrome", "Chrome Beta", "Chromium", "Arc", "Brave", "Edge", "Vivaldi"]);
        for (const dir of ["Google/Chrome", "Google/Chrome Beta", "Chromium", "Arc/User Data", "BraveSoftware/Brave-Browser", "Microsoft Edge", "Vivaldi"]) {
            expect(read(join(root(), dir, "NativeMessagingHosts", MANIFEST)).name, dir).toBe(NATIVE_HOST_NAME);
        }
    });

    it("finds the Linux profile root under XDG_CONFIG_HOME when that is set, else ~/.config", () => {
        expect(linuxConfigRoot("/home/ada", undefined)).toBe(join("/home/ada", ".config"));
        expect(linuxConfigRoot("/home/ada", "")).toBe(join("/home/ada", ".config"));
        expect(linuxConfigRoot("/home/ada", "   ")).toBe(join("/home/ada", ".config"));
        expect(linuxConfigRoot("/home/ada", " /data/cfg ")).toBe("/data/cfg");
        vi.stubEnv("XDG_CONFIG_HOME", "/from/env");
        expect(linuxConfigRoot("/home/ada")).toBe("/from/env");
    });

    it.runIf(process.platform === "linux")("writes the manifests under XDG_CONFIG_HOME on Linux, from the caller or the environment", () => {
        const xdg = mkdtempSync(join(tmpdir(), "native-host-xdg-"));
        expect(registerNativeHost({ binaryPath: binary, homeDir: home, appDataDir: appData, xdgConfigHome: xdg, force: true })).toEqual({ registered: true, browsers: ["Chrome"], error: null });
        expect(read(join(xdg, "google-chrome", "NativeMessagingHosts", MANIFEST)).path).toBe(binary);
        expect(readdirSync(home)).toEqual([]);

        const fromEnv = mkdtempSync(join(tmpdir(), "native-host-xdg-env-"));
        mkdirSync(join(fromEnv, "chromium"));
        vi.stubEnv("XDG_CONFIG_HOME", fromEnv);
        expect(registerNativeHost({ binaryPath: binary, homeDir: home, appDataDir: appData, force: true }).browsers).toEqual(["Chrome", "Chromium"]);
        expect(existsSync(join(fromEnv, "chromium", "NativeMessagingHosts", MANIFEST))).toBe(true);
        expect(readdirSync(home)).toEqual([]);
    });

    it.runIf(process.platform === "win32")("writes the manifest under the app's data on Windows, the registry left alone when asked", () => {
        const result = registerNativeHost({ binaryPath: binary, homeDir: home, appDataDir: appData, skipReg: true, force: true });
        expect(result).toEqual({ registered: true, browsers: ["Chrome", "Edge", "Brave"], error: null });
        expect(read(join(appData, MANIFEST)).path).toBe(binary);
    });

    it("lets extra extension ids in, from the caller and from LAWDIE_EXTENSION_IDS", () => {
        vi.stubEnv("LAWDIE_EXTENSION_IDS", `${OTHER_ID}, not-an-id`);
        const extra = "ponmlkjihgfedcbaponmlkjihgfedcba";
        registerNativeHost({ binaryPath: binary, homeDir: home, appDataDir: appData, skipReg: true, force: true, extraExtensionIDs: [extra] });
        const file = process.platform === "win32" ? join(appData, MANIFEST) : join(root(), process.platform === "darwin" ? "Google/Chrome" : "google-chrome", "NativeMessagingHosts", MANIFEST);
        expect(read(file).allowed_origins).toEqual([...DEFAULT_EXTENSION_IDS, OTHER_ID, extra].map((id) => `chrome-extension://${id}/`));
    });

    it("says so when the host program is not in the build, and writes nothing", () => {
        const result = registerNativeHost({ binaryPath: join(appData, "missing"), homeDir: home, appDataDir: appData, skipReg: true, force: true });
        expect(result.registered).toBe(false);
        expect(result.error).toMatch(/missing/);
        expect(readdirSync(home)).toEqual([]);
    });

    it("never points the person's browsers at a scratch run, unless forced", () => {
        vi.stubEnv("LAWDIE_USER_DATA", appData);
        expect(registerNativeHost({ binaryPath: binary, homeDir: home, appDataDir: appData, skipReg: true })).toEqual({ registered: false, browsers: [], error: null });
        expect(readdirSync(home)).toEqual([]);
        expect(existsSync(join(appData, MANIFEST))).toBe(false);
        expect(registerNativeHost({ binaryPath: binary, homeDir: home, appDataDir: appData, skipReg: true, force: true }).registered).toBe(true);
    });
});

// The inbox the host fills, as the app reads it (src/main/extensionInbox.ts), with a store that saves or does not.
describe("reading the extension's inbox", () => {
    const T = 1_780_000_000_000;
    const iso = (s: number) => new Date(T + s * 1000).toISOString();
    const SEG = "seg_AbC-123";
    let inbox: string, shotsDir: string, w: Workspace, saves: boolean, received: string[], box: ExtensionInbox;

    beforeEach(() => {
        const root = mkdtempSync(join(tmpdir(), "extension-inbox-"));
        inbox = join(root, "extension-inbox");
        shotsDir = join(root, "screenshots");
        mkdirSync(inbox);
        w = emptyWorkspace();
        Object.assign(w.preferences, { captureEnabled: true, captureTitles: true, captureScreenshots: true });
        saves = true;
        received = [];
        const store = {
            loadFailed: false,
            get workspace() { return w; },
            // As Store.change: the change is made on a copy, and false means it was refused or could not be saved.
            change(mutation: (next: Workspace) => void): boolean {
                const next = structuredClone(w);
                mutation(next);
                validate(next);
                if (!saves) return false;
                w = next;
                return true;
            },
            setExtensionBridgeLastReceived: (at: string) => { received.push(at); },
        };
        const shots = { dir: shotsDir, file: (name: string) => join(shotsDir, name) };
        box = new ExtensionInbox(store as unknown as Store, shots as unknown as Screenshots, inbox);
    });

    const put = (shotsAt: number[] = [], over: Record<string, unknown> = {}) => {
        writeFileSync(join(inbox, `seg-${SEG}.json`), JSON.stringify({ id: SEG, startedAt: iso(0), endedAt: iso(600), title: "Whitfield lease", url: "https://docs.example.com/a?x=1", ...over }));
        for (const s of shotsAt) writeFileSync(join(inbox, `shot-${SEG}-${T + s * 1000}.jpg`), "picture");
    };
    const waiting = (): string[] => readdirSync(inbox).sort();
    const pictures = (): string[] => { try { return readdirSync(shotsDir).sort(); } catch { return []; } };

    it("takes a sitting in with its pictures and empties the inbox", () => {
        put([5, 125]);
        box.drain();
        expect(w.activities).toHaveLength(1);
        const a = w.activities[0];
        expect(a).toMatchObject({ ownerID: EXTENSION_BROWSER_OWNER_ID, extSegmentID: SEG, url: "https://docs.example.com/a", screenshots: [`${a.id}-${T + 5000}.jpg`, `${a.id}-${T + 125_000}.jpg`] });
        expect(pictures()).toEqual(a.screenshots);
        expect(waiting()).toEqual([]);
        expect(received).toHaveLength(1);
    });

    it("keeps the files when the workspace could not be saved, and takes them in at the next pass", () => {
        put([5]);
        saves = false;
        box.drain();
        expect(w.activities).toEqual([]);
        expect(w.extReceipts).toBeUndefined();
        expect(waiting()).toEqual([`seg-${SEG}.json`, `shot-${SEG}-${T + 5000}.jpg`]);
        expect(pictures()).toEqual([]);
        expect(received).toEqual([]);

        saves = true;
        box.drain();
        expect(w.activities).toHaveLength(1);
        expect(pictures()).toEqual(w.activities[0].screenshots);
        expect(waiting()).toEqual([]);
        expect(received).toHaveLength(1);
    });

    it("clears a sitting that is refused for good, so it is not read again", () => {
        put([5], { url: "chrome://settings" });
        box.drain();
        expect(w.activities).toEqual([]);
        expect(waiting()).toEqual([]);
        expect(pictures()).toEqual([]);
    });

    it("writes no picture and takes nothing while the extension's pages are a private app", () => {
        w.preferences.excludedOwnerIDs = [EXTENSION_BROWSER_OWNER_ID];
        put([5]);
        box.drain();
        expect(w.activities).toEqual([]);
        expect(pictures()).toEqual([]);
        expect(existsSync(shotsDir)).toBe(false);
        expect(waiting()).toEqual([]);
    });

    it("deletes the pictures taken during a call that took that part of the sitting", () => {
        w.activities.push({ id: "zoom", app: "Zoom", ownerID: "us.zoom.xos", title: null, startedAt: iso(200), endedAt: iso(400), endedBy: "switched", disposition: "pending" });
        put([5, 300, 500]);
        box.drain();
        const a = w.activities.find((x) => x.extSegmentID === SEG)!;
        expect(a.sittings).toEqual([{ startedAt: iso(0), endedAt: iso(200) }, { startedAt: iso(400), endedAt: iso(600) }]);
        expect(a.screenshots).toEqual([`${a.id}-${T + 5000}.jpg`, `${a.id}-${T + 500_000}.jpg`]);
        expect(pictures()).toEqual(a.screenshots);
        expect(waiting()).toEqual([]);
    });

    it("keeps no picture of a sitting wholly under a call, and does not read it again", () => {
        w.activities.push({ id: "zoom", app: "Zoom", ownerID: "us.zoom.xos", title: null, startedAt: iso(-60), endedAt: iso(660), endedBy: "switched", disposition: "pending" });
        put([5]);
        box.drain();
        expect(w.activities.map((x) => x.id)).toEqual(["zoom"]);
        expect(w.extReceipts).toEqual({ [SEG]: iso(600) });
        expect(pictures()).toEqual([]);
        expect(waiting()).toEqual([]);
    });
});

// The program as built (resources/bin is not in git: `npm run build` makes it). On Linux the build is a copy of the
// script, so the script itself stands in where nothing has been built yet (the test job runs before any build).
const built = resolve("resources/bin", process.platform === "win32" ? "native-host.exe" : "native-host");
const HOST: [command: string, ...args: string[]] | null = existsSync(built) ? [built] : process.platform === "linux" ? ["python3", resolve("native/native-host/native-host.py")] : null;

describe.skipIf(!HOST)("the host program", () => {
    let inbox: string;
    beforeEach(() => { inbox = join(mkdtempSync(join(tmpdir(), "native-host-inbox-")), "extension-inbox"); });

    const frame = (message: unknown): Buffer => {
        const body = Buffer.from(typeof message === "string" ? message : JSON.stringify(message), "utf8");
        const head = Buffer.alloc(4);
        head.writeUInt32LE(body.length);
        return Buffer.concat([head, body]);
    };
    /** Everything on stdout must be replies, each a length and its JSON: anything else fails here. */
    const replies = (out: Buffer): Record<string, unknown>[] => {
        const list: Record<string, unknown>[] = [];
        for (let at = 0; at < out.length;) {
            const length = out.readUInt32LE(at);
            list.push(JSON.parse(out.subarray(at + 4, at + 4 + length).toString("utf8")) as Record<string, unknown>);
            at += 4 + length;
        }
        return list;
    };
    const run = (input: Buffer) => {
        const r = spawnSync(HOST![0], HOST!.slice(1), { input, env: { ...process.env, LAWDIE_EXTENSION_INBOX: inbox }, timeout: 20_000, maxBuffer: 16 * 1024 * 1024 });
        return { status: r.status, replies: replies(r.stdout) };
    };
    const say = (...messages: unknown[]) => { const r = run(Buffer.concat(messages.map(frame))); expect(r.status).toBe(0); return r.replies; };
    const files = (): string[] => { try { return readdirSync(inbox).sort(); } catch { return []; } };

    const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]), Buffer.from("JFIF picture bytes"), Buffer.from([0xff, 0xd9])]);
    const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
    const T = 1_780_000_000_000;
    const shot = (segId: unknown, takenAt: unknown = T, bytes: Buffer = JPEG) => ({ type: "shot", segId, takenAt, jpegBase64: bytes.toString("base64") });
    const segment = (id: unknown, more: Record<string, unknown> = {}) => ({ type: "segment", segment: { id, startedAt: "2026-05-28T20:26:40.000Z", endedAt: "2026-05-28T20:36:40.000Z", title: "Whitfield lease – “draft” ✓", url: "https://docs.example.com/a", ...more } });

    it("answers a ping, and ends quietly when the browser closes the pipe", () => {
        expect(say({ type: "ping" })).toEqual([{ ok: true, v: 1 }]);
        expect(run(Buffer.alloc(0))).toEqual({ status: 0, replies: [] });
        expect(files()).toEqual([]);
    });

    it("answers every message in turn", () => {
        expect(say({ type: "ping" }, { type: "nope" }, "not json", [1, 2], { type: "ping" })).toEqual([
            { ok: true, v: 1 }, { ok: false, error: expect.any(String) }, { ok: false, error: expect.any(String) }, { ok: false, error: expect.any(String) }, { ok: true, v: 1 },
        ]);
    });

    it("stops at a message it cannot frame", () => {
        expect(run(Buffer.from([0, 0, 0, 0])).status).not.toBe(0);
        expect(run(Buffer.from([5, 0])).status).not.toBe(0);
        expect(run(Buffer.concat([frame({ type: "ping" }).subarray(0, 8)])).status).not.toBe(0);
        const tooLong = Buffer.alloc(4);
        tooLong.writeUInt32LE(8_388_609);
        expect(run(Buffer.concat([tooLong, Buffer.from("{}")])).status).not.toBe(0);
    });

    it("writes a JPEG to the inbox under its sitting and time", () => {
        expect(say(shot("seg_AbC-123"))).toEqual([{ ok: true }]);
        expect(files()).toEqual([`shot-seg_AbC-123-${T}.jpg`]);
        const file = join(inbox, `shot-seg_AbC-123-${T}.jpg`);
        expect(readFileSync(file).equals(JPEG)).toBe(true);
        if (process.platform !== "win32") {
            expect(statSync(file).mode & 0o777).toBe(0o600);
            expect(statSync(inbox).mode & 0o777).toBe(0o700);
        }
    });

    it("refuses a picture that is not a JPEG, or has no proper time", () => {
        const bad = say(shot("seg_AbC-123", T, PNG), shot("seg_AbC-123", T, Buffer.alloc(0)), { type: "shot", segId: "seg_AbC-123", takenAt: T, jpegBase64: "@@not base64@@" },
            shot("seg_AbC-123", 0), shot("seg_AbC-123", -T), shot("seg_AbC-123", 1_780_000_000), shot("seg_AbC-123", T + 0.5), shot("seg_AbC-123", String(T)), shot("seg_AbC-123", true), { type: "shot", segId: "seg_AbC-123", takenAt: T });
        expect(bad).toHaveLength(10);
        for (const r of bad) expect(r).toEqual({ ok: false, error: expect.any(String) });
        expect(files()).toEqual([]);
    });

    it("refuses a picture over four megabytes", () => {
        const big = Buffer.alloc(4_194_305, 1);
        JPEG.copy(big);
        expect(say(shot("seg_AbC-123", T, big))).toEqual([{ ok: false, error: expect.any(String) }]);
        expect(files()).toEqual([]);
    });

    it("refuses an id that could be a path", () => {
        const parent = join(inbox, "..");
        const before = readdirSync(parent);
        const ids = ["../../escape", "..", "a/b/c/d", "a\\b\\c\\d", "abc", "x".repeat(65), "seg 1234", "seg.1234", "", null, 12345];
        const bad = say(...ids.map((id) => shot(id)), ...ids.map((id) => segment(id)), ...ids.map((id) => ({ type: "purge", segIds: [id] })));
        expect(bad).toHaveLength(ids.length * 3);
        for (const r of bad) expect(r).toEqual({ ok: false, error: expect.any(String) });
        expect(files()).toEqual([]);
        expect(readdirSync(parent).filter((n) => n !== "extension-inbox")).toEqual(before);
    });

    it("writes a closed sitting as its own file, whole", () => {
        const message = segment("seg_AbC-123");
        expect(say(message)).toEqual([{ ok: true }]);
        expect(files()).toEqual(["seg-seg_AbC-123.json"]);
        expect(JSON.parse(readFileSync(join(inbox, "seg-seg_AbC-123.json"), "utf8"))).toEqual(message.segment);
        if (process.platform !== "win32") expect(statSync(join(inbox, "seg-seg_AbC-123.json")).mode & 0o777).toBe(0o600);
    });

    it("refuses a sitting with no id, or too long to be one", () => {
        expect(say({ type: "segment" }, { type: "segment", segment: "seg_AbC-123" }, { type: "segment", segment: { title: "no id" } }, segment("seg_AbC-123", { title: "x".repeat(70_000) }))).toEqual(
            Array.from({ length: 4 }, () => ({ ok: false, error: expect.any(String) })));
        expect(files()).toEqual([]);
    });

    it("purges the sittings named, and only those", () => {
        say(segment("aaaa"), shot("aaaa", T), shot("aaaa", T + 1), segment("aaaa-bbbb"), shot("aaaa-bbbb", T), segment("cccc"), shot("cccc", T));
        writeFileSync(join(inbox, "notes.txt"), "not ours");
        expect(files()).toHaveLength(8);
        expect(say({ type: "purge", segIds: ["aaaa", "dddd"] })).toEqual([{ ok: true }]);
        expect(files()).toEqual(["notes.txt", "seg-aaaa-bbbb.json", "seg-cccc.json", `shot-aaaa-bbbb-${T}.jpg`, `shot-cccc-${T}.jpg`]);
        // Neither everything nor a list: refused, and nothing goes.
        expect(say({ type: "purge" }, { type: "purge", all: "yes" }, { type: "purge", segIds: Array.from({ length: 501 }, () => "cccc") })).toEqual(
            Array.from({ length: 3 }, () => ({ ok: false, error: expect.any(String) })));
        expect(files()).toHaveLength(5);
    });

    it("purges everything of its own when told to, and nothing else", () => {
        say(segment("aaaa"), shot("aaaa", T), segment("cccc"), shot("cccc", T));
        writeFileSync(join(inbox, "notes.txt"), "not ours");
        expect(say({ type: "purge", all: true })).toEqual([{ ok: true }]);
        expect(files()).toEqual(["notes.txt"]);
        expect(say({ type: "purge", all: true })).toEqual([{ ok: true }]);
    });
});
