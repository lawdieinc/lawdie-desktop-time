import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { VANGUARD_DAY, vanguardWorkspace } from "@shared/vanguardDemo";
import { vanguardServices } from "./vanguard";
import { Store } from "./store";
import { WorkspaceFile } from "./workspace";

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

it("runs every demo service without network or a token, including manual actions and background ticks", async () => {
    vi.useFakeTimers();
    const fetch = vi.fn(() => { throw new Error("A demo attempted a network call"); });
    vi.stubGlobal("fetch", fetch);
    const dir = mkdtempSync(join(tmpdir(), "vanguard-test-"));
    try {
        const store = new Store(new WorkspaceFile(join(dir, "workspace.json")), "0.18.11");
        expect(store.change((w) => Object.assign(w, vanguardWorkspace(VANGUARD_DAY, "/demo/billing-logo.png")))).toBe(true);
        const demo = vanguardServices(store);
        demo.sync.start(); demo.feed.start(); demo.matters.start(); demo.meetings.start();
        await demo.sync.connect("both", {}, "ldt_ignored");
        await demo.sync.syncNow(); await demo.feed.pull(); await demo.matters.suggest(0); await demo.meetings.pull();
        const synced = new Date().toISOString();
        await vi.advanceTimersByTimeAsync(60 * 60_000);
        demo.sync.disconnect(); demo.feed.cancel(); demo.meetings.cancel();
        demo.sync.stop(); demo.feed.stop(); demo.meetings.stop(); demo.matters.stop();
        expect(fetch).not.toHaveBeenCalled();
        expect(demo.tokens.load()).toBeNull();
        expect(readdirSync(dir)).toEqual(["workspace.json"]);
        expect(store.workspace.sync?.targets[0].lastError).toBeNull();
        expect(store.workspace.sync?.targets[0].lastSyncedAt).toBe(synced);
    } finally { rmSync(dir, { recursive: true, force: true }); }
});
