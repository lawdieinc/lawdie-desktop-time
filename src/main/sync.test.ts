import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { safeStorage } from "electron";
import { TokenFile } from "./sync";

vi.mock("electron", () => ({ safeStorage: { isEncryptionAvailable: vi.fn(() => true), decryptString: vi.fn(), encryptString: vi.fn() } }));

let file: string;
beforeEach(() => {
    file = join(mkdtempSync(join(tmpdir(), "token-")), "kiwi-token.bin");
    writeFileSync(file, "v10ciphertext");
});

describe("TokenFile.load", () => {
    it("returns a token that decrypts to text", () => {
        vi.mocked(safeStorage.decryptString).mockReturnValue("ldt_AbC-12_xyz");
        expect(new TokenFile(file).load()).toBe("ldt_AbC-12_xyz");
    });

    // 0.18.7 on macOS, just after launch: decrypted with the wrong key, the token came back as garbage and went out as
    // an Authorization header ("Cannot convert argument to a ByteString … index 12 … 65533"); minutes later it was right.
    it("treats a garbled decryption as not read yet", () => {
        vi.mocked(safeStorage.decryptString).mockReturnValue("ldt_X�\u0003garbage");
        expect(new TokenFile(file).load()).toBeNull();
    });

    it("returns null when decryption fails or there is no file", () => {
        vi.mocked(safeStorage.decryptString).mockImplementation(() => { throw new Error("Error while decrypting"); });
        expect(new TokenFile(file).load()).toBeNull();
        expect(new TokenFile(join(tmpdir(), "missing-token.bin")).load()).toBeNull();
    });
});

// 2026-12-04: a user's Kiwi sync failed for a week. Every sync sent every sitting and entry, and one request that
// failed (too slow as kept entries piled up, or one item the server could not store) failed all of it every minute.
import { afterEach } from "vitest";
import { emptyWorkspace, keepStretch, type Activity, type Workspace } from "@shared/model";
import { SentFile, Sync } from "./sync";
import type { Store } from "./store";

describe("Sync.syncNow", () => {
    const T0 = Date.now() - 40 * 86_400_000;
    const at = (minutes: number): string => new Date(T0 + minutes * 60_000).toISOString();
    let w: Workspace;
    let sent: SentFile;
    let bodies: { activities: { id: string }[]; entries: { id: string; description: string }[]; deleted_entry_ids: string[] }[];
    /** What the stand-in Kiwi answers a sync with: a status, or "timeout". */
    let answer: (body: (typeof bodies)[number]) => number | "timeout";
    let helloStatus = 200;

    const build = (entries: number): void => {
        w = emptyWorkspace();
        w.sync = { targets: [{ product: "kiwi", serverURL: "https://kiwi.test", deviceID: "d1", deviceName: "Mac", accountEmail: null, lastSyncedAt: null, lastError: null, deletedEntryIDs: [] }], autoSync: true };
        for (let n = 0; n < entries; n++) {
            const a: Activity = { id: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`, app: "Word", ownerID: "com.microsoft.Word", title: `Doc ${n}`, startedAt: at(n * 10), endedAt: at(n * 10 + 5), endedBy: "switched", disposition: "pending" };
            w.activities.push(a);
            keepStretch(w, [a.id], { description: `Entry ${n}`, projectID: null, matter: "Acme", billable: true }, Date.now());
        }
    };
    const sync = (): Sync => {
        const store = { get workspace() { return w; }, syncing: false, loadFailed: false, appVersion: "1.0.0", setSyncing() {}, change(fn: (x: Workspace) => void) { fn(w); return true; } } as unknown as Store;
        return new Sync(store, { path: file, load: () => "ldt_token" } as unknown as TokenFile, "Mac", sent);
    };

    beforeEach(() => {
        bodies = [];
        answer = () => 200;
        helloStatus = 200;
        sent = new SentFile(join(mkdtempSync(join(tmpdir(), "sent-")), "sync-sent.json"));
        vi.stubGlobal("fetch", vi.fn(async (url: string, init: { body?: string }) => {
            if (String(url).endsWith("/hello")) return new Response(JSON.stringify({ ok: true, device: { id: "d1", name: "Mac" }, user: { email: null } }), { status: helloStatus });
            const body = JSON.parse(init.body!) as (typeof bodies)[number];
            bodies.push(body);
            const status = answer(body);
            if (status === "timeout") throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
            return new Response(JSON.stringify({ ok: status === 200 }), { status });
        }));
    });
    afterEach(() => vi.unstubAllGlobals());

    it("sends everything once in small requests, then only what changes", async () => {
        build(120);
        const s = sync();
        await s.syncNow();
        expect(bodies.map((b) => [b.activities.length, b.entries.length])).toEqual([[120, 0], [0, 50], [0, 50], [0, 20]]);
        expect(w.sync!.targets[0]).toMatchObject({ lastError: null });
        expect(w.sync!.targets[0].lastSyncedAt).not.toBeNull();
        bodies = [];
        await s.syncNow();
        expect(bodies.map((b) => [b.activities.length, b.entries.length])).toEqual([[0, 0]]);
        w.entries[5].description = "Entry 5, corrected";
        bodies = [];
        await s.syncNow();
        expect(bodies.map((b) => b.entries.map((e) => e.description))).toEqual([["Entry 5, corrected"]]);
        // The ledger is on disk: a restart does not send everything again.
        bodies = [];
        sent = new SentFile(sent.path);
        await sync().syncNow();
        expect(bodies.map((b) => [b.activities.length, b.entries.length])).toEqual([[0, 0]]);
    });

    it("gets through a server too slow for a full request by halving it", async () => {
        build(60);
        answer = (b) => (b.entries.length > 20 ? "timeout" : 200);
        await sync().syncNow();
        expect(w.sync!.targets[0].lastError).toBeNull();
        const landed = bodies.filter((b) => b.entries.length <= 20).flatMap((b) => b.entries.map((e) => e.id));
        expect(new Set(landed).size).toBe(60);
    });

    it("sets aside the one entry the server cannot store, names it, and syncs the rest", async () => {
        build(60);
        answer = (b) => (b.entries.some((e) => e.description === "Entry 17") ? 500 : 200);
        const s = sync();
        await s.syncNow();
        const ok = bodies.filter((b) => !b.entries.some((e) => e.description === "Entry 17")).flatMap((b) => b.entries.map((e) => e.id));
        expect(new Set(ok).size).toBe(59);
        expect(w.sync!.targets[0].lastError).toMatch(/^Everything synced except the entry “Entry 17” of .*unexpected status \(500\)/);
        expect(w.sync!.targets[0].lastSyncedAt).not.toBeNull();
        // Not asked again every minute.
        bodies = [];
        await s.syncNow();
        expect(bodies.flatMap((b) => b.entries)).toEqual([]);
    });

    it("sets nothing aside when the server is down, and sends it all once it is back", async () => {
        build(10);
        answer = () => 502;
        helloStatus = 502;
        const s = sync();
        await s.syncNow();
        expect(w.sync!.targets[0].lastError).toMatch(/unexpected status \(502\)/);
        expect(w.sync!.targets[0].lastSyncedAt).toBeNull();
        answer = () => 200;
        helloStatus = 200;
        bodies = [];
        await s.syncNow();
        expect(w.sync!.targets[0].lastError).toBeNull();
        expect(bodies.flatMap((b) => b.entries).length).toBe(10);
        expect(bodies.flatMap((b) => b.activities).length).toBe(10);
    });

    // Found in review: each run tried 50, then 25, ran out of time and began again at 50, for ever, and said "synced".
    it("remembers within a run of the app what size a slow server took, and never says synced while nothing went", async () => {
        build(60);
        const real = Date.now;
        let skew = 0;
        vi.spyOn(Date, "now").mockImplementation(() => real() + skew);
        answer = (b) => { if (b.entries.length > 20) { skew += 30_000; return "timeout"; } return 200; };
        const s = sync();
        await s.syncNow(); // the sittings land; 50 entries and then 25 time out, and the run is over
        expect(w.sync!.targets[0].lastSyncedAt).toBeNull();
        await s.syncNow();
        await s.syncNow();
        await s.syncNow();
        vi.mocked(Date.now).mockRestore();
        const landed = bodies.filter((b) => b.entries.length && b.entries.length <= 20).flatMap((b) => b.entries.map((e) => e.id));
        expect(new Set(landed).size).toBe(60);
        expect(w.sync!.targets[0].lastSyncedAt).not.toBeNull();
    });

    it("keeps saying what is set aside until it goes, and sends an entry again once its sitting has landed", async () => {
        build(3);
        const bad = w.activities[1].id;
        answer = (b) => (b.activities.some((a) => a.id === bad) ? 500 : 200);
        const s = sync();
        await s.syncNow();
        expect(w.sync!.targets[0].lastError).toMatch(/Everything synced except the activity “Doc 1”/);
        await s.syncNow();
        expect(w.sync!.targets[0].lastError).toMatch(/Everything synced except the activity “Doc 1”/); // not cleared by the next, quiet sync
        answer = () => 200;
        w.activities[1].title = "Doc 1, renamed"; // changed, so it is offered again at once
        bodies = [];
        await s.syncNow();
        expect(bodies.flatMap((b) => b.activities.map((a) => a.id))).toEqual([bad]);
        expect(w.sync!.targets[0].lastError).toBeNull();
        bodies = [];
        await s.syncNow();
        expect(bodies.flatMap((b) => b.entries.map((e) => e.description))).toEqual(["Entry 1"]); // so the server can file it on the sitting's matter
    });

    it("stops at once on a token the server does not accept, or when the computer is offline", async () => {
        build(60);
        answer = () => 401;
        await sync().syncNow();
        expect(bodies).toHaveLength(1);
        expect(w.sync!.targets[0].lastError).toMatch(/did not accept this token/);
        bodies = [];
        vi.stubGlobal("fetch", vi.fn(async () => { bodies.push({ activities: [], entries: [], deleted_entry_ids: [] }); throw new TypeError("fetch failed"); }));
        await sync().syncNow();
        expect(bodies).toHaveLength(1);
        expect(w.sync!.targets[0].lastError).toMatch(/Could not reach Kiwi: fetch failed/);
    });

    it("keeps a deletion in the outbox until the server has taken it", async () => {
        build(2);
        w.sync!.targets[0].deletedEntryIDs = ["11111111-1111-4111-8111-111111111111"];
        answer = () => 401;
        const s = sync();
        await s.syncNow();
        expect(w.sync!.targets[0].deletedEntryIDs).toHaveLength(1);
        answer = () => 200;
        await s.syncNow();
        expect(bodies.filter((b) => b.deleted_entry_ids.length).at(-1)?.deleted_entry_ids).toEqual(["11111111-1111-4111-8111-111111111111"]);
        expect(w.sync!.targets[0].deletedEntryIDs).toEqual([]);
    });
});
