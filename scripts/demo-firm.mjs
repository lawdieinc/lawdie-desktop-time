#!/usr/bin/env node
// Launches a firm demo: node scripts/demo-firm.mjs <key>, for the facts in resources/demo/<key>/world.json.
// Its data is a fixed, disposable directory under this checkout; no user-supplied reset path.
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const root = fileURLToPath(new URL("../", import.meta.url));
const [key, ...rest] = process.argv.slice(2);
if (!key || !/^[a-z0-9][a-z0-9-]*$/.test(key) || !existsSync(join(root, "resources/demo", key, "world.json"))) throw new Error("Name a firm demo: a folder of resources/demo with a world.json.");
const world = JSON.parse(readFileSync(join(root, "resources/demo", key, "world.json"), "utf8"));
const data = join(root, `.demo-${key}`);
const npm = process.platform === "win32" ? "npm.cmd" : "npm";
const run = (args, env = process.env) => {
    const result = spawnSync(npm, args, { cwd: root, env, stdio: "inherit", shell: process.platform === "win32" });
    if (result.error) throw result.error;
    if (result.status !== 0) process.exit(result.status ?? 1);
};
const lock = join(data, "workspace.lock");
if (existsSync(lock)) {
    const pid = Number(readFileSync(lock, "utf8").trim().split(/\s+/)[0]);
    if (Number.isInteger(pid) && pid > 0) {
        let alive = true;
        try { process.kill(pid, 0); } catch (e) { if (e.code === "ESRCH") alive = false; }
        if (alive) throw new Error(`Quit the ${world.firm} demo from its tray menu before resetting it.`);
    }
}
if (!existsSync(join(root, "node_modules/electron-vite/bin/electron-vite.js"))) run(["ci"]);
const electronDir = join(root, "node_modules/electron");
if (!existsSync(join(electronDir, "path.txt")) || !existsSync(join(electronDir, "dist", readFileSync(join(electronDir, "path.txt"), "utf8").trim()))) run(["rebuild", "electron", "get-windows"]);
rmSync(data, { recursive: true, force: true });
mkdirSync(data, { recursive: true, mode: 0o700 });
// The window shows the firm's own clock: the seeded day is in the firm's zone.
const env = { ...process.env, TZ: world.zone, LAWDIE_FIRM_DEMO: key, LAWDIE_USER_DATA: data };
for (const name of ["LAWDIE_DEMO_SEED", "LAWDIE_RULES_FEED", "LAWDIE_REPORT_ERRORS", "LAWDIE_TEST_ERROR", "LAWDIE_UPDATE_FEED", "ELECTRON_RENDERER_URL", "ELECTRON_RUN_AS_NODE"]) delete env[name];
// Build source bundles only; capture is disabled, so the native capture helpers are not needed.
// Electron loads local files and needs no development web server.
run(["exec", "--", "electron-vite", "build"], env);
const electron = join(electronDir, "dist", readFileSync(join(electronDir, "path.txt"), "utf8").trim());
const launched = spawnSync(electron, [root, "--route", "activity", ...rest], { cwd: root, env, stdio: "inherit" });
if (launched.error) throw launched.error;
if (launched.signal) console.error(`Electron stopped with ${launched.signal}; the demo did not finish normally.`);
process.exit(launched.status ?? 1);
