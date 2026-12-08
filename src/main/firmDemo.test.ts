import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { firmSeedDay, firmWorkspace } from "@shared/firmDemo";
import { loadFirmWorld, offlineServices } from "./firmDemo";
import { Store } from "./store";
import { WorkspaceFile } from "./workspace";

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

const DEMOS = join(__dirname, "../../resources/demo");

it("reads a demo's facts from its folder and refuses a folder that carries another demo's file", () => {
    const world = loadFirmWorld(join(DEMOS, "yourfirm"));
    expect(world.firm).toBe("Your Firm LLP");
    const dir = mkdtempSync(join(tmpdir(), "firm-demo-test-"));
    try {
        mkdirSync(join(dir, "other"));
        writeFileSync(join(dir, "other", "world.json"), JSON.stringify(world));
        expect(() => loadFirmWorld(join(dir, "other"))).toThrow(/names itself yourfirm/);
    } finally { rmSync(dir, { recursive: true, force: true }); }
});

it("runs every demo service without network or a token, including manual actions and background ticks", async () => {
    vi.useFakeTimers();
    const fetch = vi.fn(() => { throw new Error("A demo attempted a network call"); });
    vi.stubGlobal("fetch", fetch);
    const dir = mkdtempSync(join(tmpdir(), "firm-demo-test-"));
    try {
        const world = loadFirmWorld(join(DEMOS, "yourfirm"));
        const store = new Store(new WorkspaceFile(join(dir, "workspace.json")), "0.18.14");
        expect(store.change((w) => Object.assign(w, firmWorkspace(world, firmSeedDay(world, Date.now()), "/demo/billing-logo.png")))).toBe(true);
        const demo = offlineServices(store);
        demo.sync.start(); demo.feed.start(); demo.matters.start(); demo.meetings.start(); demo.delegations.start();
        await demo.sync.connect("both", {}, "ldt_ignored");
        await demo.sync.syncNow(); await demo.feed.pull(); await demo.matters.suggest(0); await demo.meetings.pull(); await demo.delegations.pull();
        const synced = new Date().toISOString();
        await vi.advanceTimersByTimeAsync(60 * 60_000);
        demo.sync.disconnect(); demo.feed.cancel(); demo.meetings.cancel(); demo.delegations.cancel();
        demo.sync.stop(); demo.feed.stop(); demo.meetings.stop(); demo.delegations.stop(); demo.matters.stop();
        expect(fetch).not.toHaveBeenCalled();
        expect(demo.tokens.load()).toBeNull();
        expect(readdirSync(dir)).toEqual(["workspace.json"]);
        expect(store.workspace.sync?.targets[0].lastError).toBeNull();
        expect(store.workspace.sync?.targets[0].lastSyncedAt).toBe(synced);
    } finally { rmSync(dir, { recursive: true, force: true }); }
});
