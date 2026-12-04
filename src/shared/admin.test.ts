import { describe, expect, it } from "vitest";
import { ADMIN, addProject, foldInto, keptMatch, mergeIntoEntry, deleteEntry, editEntry, emptyWorkspace, keepStretch, renameMatterNamed, setMatter, syncRequest, validate, type Activity, type Workspace } from "./model";
import { applyMatters } from "./matters";
import { keepAdmin } from "./keep";
import { entriesCsv } from "./export";
import { applyRules } from "./applyRules";
import { billable } from "./invoice";

// 2026-12-04, a user: "the system can't distinguish non-billable admin from firm-billable admin". Internal time is kept
// with a row's Non-billable admin button: it stays in the log and never reaches an export, a bill or a sync.

const T0 = new Date(2026, 10, 10, 9, 0, 0).getTime();
const at = (minutes: number): string => new Date(T0 + minutes * 60_000).toISOString();
const NOW = T0 + 10 * 3_600_000;
const act = (id: string, from: number, to: number, over: Partial<Activity> = {}): Activity => ({ id, app: "Microsoft Teams", ownerID: "com.microsoft.teams2", title: "Chat with Renee", startedAt: at(from), endedAt: at(to), endedBy: "switched", disposition: "pending", ...over });
const build = (): Workspace => {
    const w = emptyWorkspace();
    w.sync = { targets: [{ product: "kiwi", serverURL: "https://kiwi.test", deviceID: "d", deviceName: "Mac", accountEmail: null, lastSyncedAt: null, lastError: null, deletedEntryIDs: [] }], autoSync: true };
    w.activities.push(act("c", 0, 30), act("m", 60, 120, { app: "Microsoft Word", ownerID: "com.microsoft.Word", title: "Lease.docx", matter: "Acme lease", matterBy: "person", description: "Revised the lease" }));
    return w;
};

describe("non-billable admin", () => {
    it("keeps a row with no matter and no description, on no matter, not billable, and the workspace stays valid", () => {
        const w = build();
        const { entry, hours } = keepAdmin(w, ["c"], NOW);
        expect(entry).toMatchObject({ admin: true, projectID: null, billable: false, hourlyRate: 0, description: "Chat with Renee" });
        expect(hours).toBe(0.5);
        expect(w.activities.find((a) => a.id === "c")?.disposition).toBe("kept");
        expect(w.projects).toHaveLength(0);
        validate(w);
    });

    it("keeps a row that was on a matter as admin, leaving the matter alone", () => {
        const w = build();
        const { entry } = keepAdmin(w, ["m"], NOW);
        expect(entry).toMatchObject({ admin: true, projectID: null, billable: false, description: "Revised the lease" });
        expect(w.projects).toHaveLength(0);
    });

    it("never reaches the CSV, a bill, a time sheet or a sync, while ordinary time does", () => {
        const w = build();
        const admin = keepAdmin(w, ["c"], NOW).entry;
        const work = keepStretch(w, ["m"], { description: "Revised the lease", projectID: null, matter: "Acme lease", billable: true }, NOW);
        expect(entriesCsv(w)).not.toContain("Chat with Renee");
        expect(entriesCsv(w, [admin.id, work.id]).trim().split("\r\n")).toHaveLength(2);
        expect(billable(w).map((e) => e.id)).toEqual([work.id]);
        expect(applyRules(w, null, "generic").lines.map((l) => l.entryId)).toEqual([work.id]);
        expect(syncRequest(w, "1.0.0").entries.map((e) => e.id)).toEqual([work.id]);
    });

    it("is what typing its name as the matter keeps, and the name is no matter's", () => {
        const w = build();
        expect(keepStretch(w, ["c"], { description: "Talked through the rota", projectID: null, matter: "non-billable ADMIN", billable: true, hourlyRate: 400 }, NOW)).toMatchObject({ admin: true, projectID: null, billable: false, hourlyRate: 0 });
        expect(w.projects).toHaveLength(0);
        expect(() => addProject(w, { name: ADMIN }, NOW)).toThrow("not a matter");
        expect(() => setMatter(w, ["m"], ADMIN)).toThrow("not a matter");
        expect(() => renameMatterNamed(w, "Acme lease", ADMIN)).toThrow("not a matter");
    });

    it("is never where the model puts time", () => {
        const w = build();
        applyMatters(w, ["c"], { assignments: [{ activity_id: "c", matter: ADMIN }] });
        expect(w.activities.find((a) => a.id === "c")?.matter).toBeNull();
    });

    it("stays unbilled when edited, becomes ordinary time once it is put on a matter, and goes back to review when deleted", () => {
        const w = build();
        const { entry } = keepAdmin(w, ["c"], NOW);
        editEntry(w, entry.id, { billable: true, hourlyRate: 500, description: "Rota with Renee" }, NOW);
        expect(w.entries[0]).toMatchObject({ admin: true, billable: false, hourlyRate: 0, description: "Rota with Renee" });
        const p = addProject(w, { name: "Firm administration", hourlyRate: 200 }, NOW);
        editEntry(w, entry.id, { projectID: p.id, billable: true, hourlyRate: 200 }, NOW);
        expect(w.entries[0].admin).toBeUndefined();
        expect(w.entries[0]).toMatchObject({ projectID: p.id, billable: true, hourlyRate: 200 });
        expect(syncRequest(w, "1.0.0").entries).toHaveLength(1);
        deleteEntry(w, entry.id);
        expect(w.activities.find((a) => a.id === "c")?.disposition).toBe("pending");
    });

    it("refuses the tutorial's sample, a row that is gone, and time that overlaps kept time", () => {
        const w = build();
        expect(() => keepAdmin(w, ["nope"], NOW)).toThrow();
        keepStretch(w, ["m"], { description: "Revised the lease", projectID: null, matter: "Acme lease", billable: true }, NOW);
        w.activities.push(act("o", 90, 100));
        expect(() => keepAdmin(w, ["o"], NOW)).toThrow("overlaps");
        expect(w.activities.find((a) => a.id === "o")?.disposition).toBe("pending");
    });

    // Found in review: "Add to entry" on an admin entry reopened it as time on its old matter, billable; and the sitting still synced.
    it("is never offered or taken as an entry to add to, and its sittings do not sync", () => {
        const w = emptyWorkspace();
        w.sync = { targets: [{ product: "kiwi", serverURL: "https://kiwi.test", deviceID: "d", deviceName: "Mac", accountEmail: null, lastSyncedAt: null, lastError: null, deletedEntryIDs: [] }], autoSync: true };
        addProject(w, { name: "Case", hourlyRate: 400 }, NOW);
        w.activities.push(act("a", 0, 30, { matter: "Case" }));
        const { entry } = keepAdmin(w, ["a"], NOW);
        w.activities.push(act("b", 60, 90));
        expect(keptMatch(w, ["b"])).toBeNull();
        expect(() => mergeIntoEntry(w, ["b"], entry.id)).toThrow(/non-billable admin/);
        expect(() => foldInto(w, entry.id, ["b"], {}, NOW)).toThrow(/non-billable admin/);
        expect(w.entries).toHaveLength(1);
        expect(w.entries[0]).toMatchObject({ admin: true, billable: false });
        const out = syncRequest(w, "test");
        expect(out.entries).toEqual([]);
        expect(out.activities.map((x) => x.id)).toEqual(["b"]);
        validate(w);
    });
});
