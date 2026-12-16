/* Tells Chromium browsers where the Lawdie browser extension's Native Messaging host is. The host is a small program
   of ours (native/native-host, built into resources/bin and unpacked from the asar) that the browser starts when the
   extension connects; it puts page screenshots and closed browser sittings in a folder that extensionInbox.ts reads.
   Registering is a manifest file per browser (macOS, Linux) or a registry value naming the manifest (Windows), all in
   the person's own profile: nothing here needs an administrator. Done at every launch, so a moved or updated app is
   found again. Only the extension ids listed may connect. */

import { execFileSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { app } from "electron";

export const NATIVE_HOST_NAME = "co.lawdie.timecapture.native";
/** The Lawdie Chrome extension: the unpacked install (the id its manifest `key` fixes), then the Chrome Web Store's
    own id for it. LAWDIE_EXTENSION_IDS (comma-separated) adds others, for another build of it. */
export const DEFAULT_EXTENSION_IDS = ["ghheheefppjajgfbdabfjlillnioajkg", "lhdlmlmekddnbompeifmjjlmijdlbgdk"];
const EXTENSION_ID = /^[a-p]{32}$/;

export type NativeHostManifest = { name: string; description: string; path: string; type: "stdio"; allowed_origins: string[] };
export type NativeHostResult = { registered: boolean; browsers: string[]; error: string | null };
export type NativeHostOptions = { binaryPath?: string; homeDir?: string; appDataDir?: string; skipReg?: boolean; xdgConfigHome?: string; extraExtensionIDs?: string[]; force?: boolean };

/** The manifest a browser reads: where the host is and which extensions may start it. Anything that is not an extension id is left out. */
export function nativeHostManifest(binaryPath: string, extensionIDs: readonly string[]): NativeHostManifest {
    const ids = [...new Set(extensionIDs.map((id) => id.trim()).filter((id) => EXTENSION_ID.test(id)))];
    return {
        name: NATIVE_HOST_NAME,
        description: "Lawdie Time Capture: receives browser time and page screenshots from the Lawdie extension",
        path: binaryPath,
        type: "stdio",
        allowed_origins: ids.map((id) => `chrome-extension://${id}/`),
    };
}

/**
 * Each browser's folder under the profile root (its manifest goes in NativeMessagingHosts inside it), and the folder
 * that says the browser is there: null for Chrome, whose folder is always made.
 */
const MAC_BROWSERS: [name: string, folder: string, present: string | null][] = [
    ["Chrome", "Google/Chrome", null], ["Chrome Beta", "Google/Chrome Beta", "Google/Chrome Beta"], ["Chromium", "Chromium", "Chromium"], ["Arc", "Arc/User Data", "Arc"],
    ["Brave", "BraveSoftware/Brave-Browser", "BraveSoftware"], ["Edge", "Microsoft Edge", "Microsoft Edge"], ["Vivaldi", "Vivaldi", "Vivaldi"],
];
const LINUX_BROWSERS: [name: string, folder: string, present: string | null][] = [
    ["Chrome", "google-chrome", null], ["Chromium", "chromium", "chromium"], ["Brave", "BraveSoftware/Brave-Browser", "BraveSoftware"], ["Edge", "microsoft-edge", "microsoft-edge"],
];
const WINDOWS_BROWSERS: [name: string, key: string][] = [
    ["Chrome", "Google\\Chrome"], ["Edge", "Microsoft\\Edge"], ["Brave", "BraveSoftware\\Brave-Browser"],
];

/** Where Linux browsers keep their profiles: $XDG_CONFIG_HOME when it is set, else ~/.config (native-host.py finds the inbox the same way). */
export const linuxConfigRoot = (home: string, xdgConfigHome: string | undefined = process.env.XDG_CONFIG_HOME): string => xdgConfigHome?.trim() || join(home, ".config");

/** A verification or demo run (the harness, a scratch userData) must never point the person's browsers at itself. */
const scratchRun = (): boolean => !!process.env.LAWDIE_USER_DATA || process.argv.some((a) => a === "--demo" || a === "--screenshot");

function hostBinary(): string {
    const bin = process.platform === "win32" ? "native-host.exe" : "native-host";
    return app.isPackaged ? join(process.resourcesPath, "app.asar.unpacked", "resources", "bin", bin) : join(app.getAppPath(), "resources", "bin", bin);
}

/** Written only when it differs, so a launch that changes nothing touches nothing. */
function writeIfChanged(file: string, text: string): void {
    try { if (readFileSync(file, "utf8") === text) return; } catch { /* not there yet */ }
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text, { mode: 0o644 });
}

export function registerNativeHost(opts: NativeHostOptions = {}): NativeHostResult {
    if (!opts.force && scratchRun()) return { registered: false, browsers: [], error: null };
    const browsers: string[] = [];
    try {
        let binary = opts.binaryPath ?? hostBinary();
        if (!existsSync(binary)) return { registered: false, browsers, error: "The browser extension helper is missing from this build." };
        const appData = (): string => opts.appDataDir ?? app.getPath("userData");
        // An AppImage is mounted somewhere new at every run: the browser needs a path that is still there afterwards.
        if (process.platform === "linux" && process.env.APPIMAGE && !opts.binaryPath) {
            const stable = join(appData(), "native-host");
            mkdirSync(appData(), { recursive: true });
            copyFileSync(binary, stable);
            chmodSync(stable, 0o755);
            binary = stable;
        }
        const ids = [...DEFAULT_EXTENSION_IDS, ...(process.env.LAWDIE_EXTENSION_IDS ?? "").split(","), ...(opts.extraExtensionIDs ?? [])];
        const text = JSON.stringify(nativeHostManifest(binary, ids), null, 2) + "\n";
        const fileName = `${NATIVE_HOST_NAME}.json`;
        const errors: string[] = [];
        if (process.platform === "win32") {
            const manifest = join(appData(), fileName);
            writeIfChanged(manifest, text);
            for (const [name, key] of WINDOWS_BROWSERS) {
                try {
                    if (!opts.skipReg) execFileSync("reg.exe", ["add", `HKCU\\Software\\${key}\\NativeMessagingHosts\\${NATIVE_HOST_NAME}`, "/ve", "/t", "REG_SZ", "/d", manifest, "/f"], { stdio: "ignore", windowsHide: true, timeout: 10_000 });
                    browsers.push(name);
                } catch (err) { errors.push(`${name}: ${err instanceof Error ? err.message : String(err)}`); }
            }
        } else if (process.platform === "darwin" || process.platform === "linux") {
            const home = opts.homeDir ?? homedir();
            const root = process.platform === "darwin" ? join(home, "Library", "Application Support") : linuxConfigRoot(home, opts.xdgConfigHome ?? process.env.XDG_CONFIG_HOME);
            for (const [name, folder, present] of process.platform === "darwin" ? MAC_BROWSERS : LINUX_BROWSERS) {
                // A browser that is not installed gets nothing; Chrome's folder is made, so installing Chrome later just works.
                if (present && !existsSync(join(root, ...present.split("/")))) continue;
                try {
                    writeIfChanged(join(root, ...folder.split("/"), "NativeMessagingHosts", fileName), text);
                    browsers.push(name);
                } catch (err) { errors.push(`${name}: ${err instanceof Error ? err.message : String(err)}`); }
            }
        } else {
            return { registered: false, browsers, error: "The browser extension is not supported on this platform." };
        }
        return { registered: browsers.length > 0, browsers, error: errors.length ? errors.join("; ").slice(0, 300) : null };
    } catch (err) {
        return { registered: browsers.length > 0, browsers, error: (err instanceof Error ? err.message : String(err)).slice(0, 300) };
    }
}
