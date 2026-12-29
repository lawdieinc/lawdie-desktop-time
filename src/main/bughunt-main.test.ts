import { describe, expect, it } from "vitest";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dismissActivities, emptyWorkspace, parseWorkspace, referencedScreenshots, screenshotsToDelete, validate, type Activity } from "@shared/model";
import { backupDaily, WorkspaceFile } from "./workspace";
import { Store } from "./store";

// Bug hunt, main process (2026-12-29). Each test asserts the correct behaviour and fails today.

describe("hunt: daily backups", () => {
    it("a workspace that cannot be read never pushes the last good copies out of backups/", () => {
        const dir = mkdtempSync(join(tmpdir(), "hunt-backup-"));
        const file = join(dir, "workspace.json");
        writeFileSync(file, JSON.stringify(validate(emptyWorkspace())));
        backupDaily(file, new Date(2026, 11, 1, 12)); // a good copy
        writeFileSync(file, "{\"schemaVersion\": 3, \"torn"); // the file goes bad; the app shows "Could not open your workspace" and keeps running
        for (let d = 2; d <= 9; d++) backupDaily(file, new Date(2026, 11, d, 12)); // launch + the hourly timer, a week on
        const readable = readdirSync(join(dir, "backups")).filter((n) => {
            try { parseWorkspace(readFileSync(join(dir, "backups", n), "utf8")); return true; } catch { return false; }
        });
        expect(readable.length).toBeGreaterThan(0);
    });
});

describe("hunt: a save that fails", () => {
    it("leaves no full copy of the workspace behind in its folder", () => {
        const dir = mkdtempSync(join(tmpdir(), "hunt-save-"));
        const path = join(dir, "workspace.json");
        // The rename onto the file fails (on Windows: the file held open by antivirus/backup software, EPERM);
        // here the target is a non-empty directory, which fails the same renameSync.
        mkdirSync(path); writeFileSync(join(path, "x"), "x");
        expect(() => new WorkspaceFile(path).save(validate(emptyWorkspace()))).toThrow();
        expect(readdirSync(dir).filter((n) => n.endsWith(".tmp"))).toEqual([]);
    });
});

describe("hunt: launch when the first save fails", () => {
    it("a workspace that loaded fine is not reported as unreadable, and capture is not refused for the whole run", () => {
        if (process.platform === "win32" || process.getuid?.() === 0) return;
        const dir = mkdtempSync(join(tmpdir(), "hunt-store-"));
        const path = join(dir, "workspace.json");
        writeFileSync(path, JSON.stringify(validate(emptyWorkspace())));
        chmodSync(dir, 0o500); // the folder cannot take a new file for a moment (a full disk does the same)
        let store: Store;
        try { store = new Store(new WorkspaceFile(path), "0.0.0"); } finally { chmodSync(dir, 0o700); }
        expect(store.loadFailed).toBe(false);
        // the disk has room again: the next change must save
        expect(store.change((w) => { w.preferences.captureEnabled = true; })).toBe(true);
    });
});
