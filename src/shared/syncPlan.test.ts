import { describe, expect, it } from "vitest";
import type { SyncRequest } from "./model";
import { REFUSED_RETRY_MS, SYNC_ACTIVITIES_PER_REQUEST, SYNC_ENTRIES_PER_REQUEST, emptyLedger, halves, readLedger, recordSent, refuse, syncPlan } from "./syncPlan";

// 2026-12-04: a user's Kiwi sync failed for a week. Every sync sent every sitting and every entry ever kept, and one
// request that failed (too slow, or one item the server could not store) failed the whole sync every minute.

const OLD = Date.parse("2026-10-01T12:00:00Z");
const NOW = Date.parse("2026-12-04T12:00:00Z");
const iso = (t: number): string => new Date(t).toISOString();
const activity = (n: number, at = OLD): SyncRequest["activities"][number] => ({ id: `a${n}`, app: "Word", bundle_id: "com.microsoft.Word", title: `Doc ${n}`, document_name: null, document_path: null, excerpt: null, started_at: iso(at + n * 1000), ended_at: iso(at + n * 1000 + 600_000), seconds: 600, ended_by: "switched", disposition: "pending" });
const entry = (n: number, at = OLD): SyncRequest["entries"][number] => ({ id: `e${n}`, description: `Entry ${n}`, project_name: "Acme", client_name: null, started_at: iso(at + n * 1000), ended_at: iso(at + n * 1000 + 600_000), seconds: 600, billable: true, hourly_rate: 400, source: "desktop", activity_id: `a${n}` });
const request = (activities: number, entries: number, deleted: string[] = []): SyncRequest => ({ app_version: "1.0.0", time_zone: "UTC", import_workspace_id: "ws", activities: Array.from({ length: activities }, (_, n) => activity(n)), entries: Array.from({ length: entries }, (_, n) => entry(n)), deleted_entry_ids: deleted });

describe("what a sync sends", () => {
    it("is everything the first time, in small requests: sittings before entries, deletions with the first", () => {
        const plan = syncPlan(request(450, 120, ["d1"]), emptyLedger(), NOW);
        expect(plan.map((r) => [r.activities.length, r.entries.length])).toEqual([[200, 0], [200, 0], [50, 0], [0, 50], [0, 50], [0, 20]]);
        expect(plan.map((r) => r.deleted_entry_ids)).toEqual([["d1"], [], [], [], [], []]);
        expect(plan.every((r) => r.import_workspace_id === "ws" && r.app_version === "1.0.0")).toBe(true);
        expect(Math.max(...plan.map((r) => r.activities.length))).toBeLessThanOrEqual(SYNC_ACTIVITIES_PER_REQUEST);
        expect(Math.max(...plan.map((r) => r.entries.length))).toBeLessThanOrEqual(SYNC_ENTRIES_PER_REQUEST);
    });

    it("is only what changed once the rest has landed, and one empty request when nothing did", () => {
        const ledger = emptyLedger();
        const first = request(450, 120);
        for (const body of syncPlan(first, ledger, NOW)) recordSent(ledger, body, NOW);
        expect(syncPlan(first, ledger, NOW + 60_000)).toEqual([{ app_version: "1.0.0", time_zone: "UTC", import_workspace_id: "ws", activities: [], entries: [], deleted_entry_ids: [] }]);
        const next = request(450, 120);
        next.activities[3].disposition = "kept";
        next.entries[7].description = "Entry 7, corrected";
        next.entries.push(entry(500));
        const plan = syncPlan(next, ledger, NOW + 60_000);
        expect(plan.map((r) => [r.activities.map((a) => a.id), r.entries.map((e) => e.id)])).toEqual([[["a3"], []], [[], ["e7", "e500"]]]);
    });

    it("sends something from the last week again once a day, so the server can match it to a matter opened since", () => {
        const ledger = emptyLedger();
        const recent: SyncRequest = { ...request(0, 0), activities: [activity(1, NOW - 3_600_000)], entries: [entry(1, OLD)] };
        for (const body of syncPlan(recent, ledger, NOW)) recordSent(ledger, body, NOW);
        expect(syncPlan(recent, ledger, NOW + 3_600_000)[0].activities).toEqual([]);
        const tomorrow = syncPlan(recent, ledger, NOW + 86_400_000);
        expect(tomorrow.map((r) => [r.activities.length, r.entries.length])).toEqual([[1, 0]]);
    });

    it("forgets what is gone from the workspace", () => {
        const ledger = emptyLedger();
        for (const body of syncPlan(request(3, 3), ledger, NOW)) recordSent(ledger, body, NOW);
        syncPlan(request(1, 1), ledger, NOW);
        expect(Object.keys(ledger.sent).sort()).toEqual(["a:a0", "e:e0"]);
    });
});

describe("a request the destination will not take", () => {
    it("is halved until one item is alone, deletions staying with the first half", () => {
        const [body] = syncPlan(request(0, 5, ["d1"]), emptyLedger(), NOW);
        const [x, y] = halves(body)!;
        expect([x.entries.map((e) => e.id), y.entries.map((e) => e.id)]).toEqual([["e0", "e1", "e2"], ["e3", "e4"]]);
        expect([x.deleted_entry_ids, y.deleted_entry_ids]).toEqual([["d1"], []]);
        expect(halves({ ...body, entries: [entry(1)] })).toBeNull();
        const mixed = halves({ ...body, activities: [activity(1)], entries: [entry(1)] })!;
        expect(mixed.map((r) => [r.activities.length, r.entries.length])).toEqual([[1, 0], [0, 1]]);
    });

    it("has its one item set aside and named, offered again when it changes or after a few hours", () => {
        const ledger = emptyLedger();
        const req = request(0, 3);
        const alone = { ...req, entries: [req.entries[1]] };
        expect(refuse(ledger, alone, "Kiwi answered with an unexpected status (500).", NOW)).toMatch(/^the entry “Entry 1” of /);
        expect(refuse(ledger, req, "x", NOW)).toBeNull();
        expect(syncPlan(req, ledger, NOW + 60_000)[0].entries.map((e) => e.id)).toEqual(["e0", "e2"]);
        expect(syncPlan(req, ledger, NOW + REFUSED_RETRY_MS)[0].entries.map((e) => e.id)).toEqual(["e0", "e1", "e2"]);
        const changed = request(0, 3);
        changed.entries[1].description = "Entry 1, fixed";
        expect(syncPlan(changed, ledger, NOW + 60_000)[0].entries.map((e) => e.id)).toEqual(["e0", "e1", "e2"]);
        recordSent(ledger, { ...changed, entries: [changed.entries[1]] }, NOW);
        expect(ledger.refused).toEqual({});
    });

    it("reads a damaged ledger as empty", () => {
        expect(readLedger("nonsense")).toEqual(emptyLedger());
        expect(readLedger({ sent: { "a:1": 5 }, refused: {} })).toEqual(emptyLedger());
        expect(readLedger({ sent: { "a:1": "ff" }, refused: { "e:2": { fp: "aa", at: 5, why: "x" }, "e:3": null } })).toEqual({ sent: { "a:1": "ff" }, refused: { "e:2": { fp: "aa", at: 5, why: "x" } } });
    });
});
