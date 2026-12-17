import { describe, expect, it } from "vitest";
import { clioCheck, clioDifferences, clioProposal, clioReady, clioUndoIDs, clioWriteRequest, readUndoAnswer, readWriteAnswer, recordClioUndo, recordClioWrite, CLIO_MAX_ENTRIES } from "./clio";
import { emptyWorkspace, parseWorkspace, syncRequest, validate, type TimeEntry, type Workspace } from "./model";
import { entriesCsv } from "./export";

const NOW = Date.parse("2026-12-09T22:00:00Z");

function workspace(): Workspace {
    const w = emptyWorkspace();
    w.projects = [
        { id: "p1", name: "Helios - Series B", matterNumber: "1187.004", client: "Helios BioCompute, Inc.", color: "gold", hourlyRate: 725, archived: false },
        { id: "p2", name: "No number yet", client: "", color: "gold", hourlyRate: 500, archived: false },
    ];
    const entry = (id: string, start: string, minutes: number, more: Partial<TimeEntry> = {}): TimeEntry => ({ id, description: `Work on ${id}.`, projectID: "p1", startedAt: new Date(`2026-12-09T${start}:00`).toISOString(), endedAt: new Date(Date.parse(`2026-12-09T${start}:00`) + minutes * 60_000).toISOString(), billable: true, hourlyRate: 725, source: "desktop", activityID: null, ...more });
    w.entries = [entry("a", "09:00", 24), entry("b", "10:00", 78, { hours: 1.5 }), entry("c", "12:00", 30)];
    validate(w);
    return w;
}
const answerFor = (request: ReturnType<typeof clioWriteRequest>, change: (r: Record<string, unknown>, n: number) => Record<string, unknown> | null = (r) => r) => ({
    ok: true,
    results: request.entries.map((e, n) => change({ key: e.key, ok: true, id: 9000 + n, stored: { id: 9000 + n, matter: e.matter, matter_description: "Series B Preferred Stock Financing", client: "Helios BioCompute, Inc.", date: e.date, hours: e.hours, rate: e.rate, total: e.hours * e.rate, note: e.note, mark: `demo:time:${e.key}` } }, n)).filter(Boolean),
});

describe("what is ready for Clio", () => {
    it("is a kept, billable entry with a narrative, hours and a matter Clio can find by number", () => {
        const w = workspace();
        expect(clioReady(w, w.entries).map((e) => e.id)).toEqual(["a", "b", "c"]);
        expect(clioProposal(w, w.entries[0])).toEqual({ matter: "1187.004", date: "2026-12-09", hours: 0.4, rate: 725, note: "Work on a." });
        // The hours are the hours billed, as typed when they were typed.
        expect(clioProposal(w, w.entries[1]).hours).toBe(1.5);
        const why = (change: Partial<TimeEntry>) => clioCheck(w, { ...w.entries[0], ...change });
        expect(why({ admin: true, projectID: null, billable: false })).toMatch(/admin/);
        expect(why({ status: "flagged" })).toMatch(/confirm/);
        expect(why({ status: "draft" })).toBeNull();
        expect(why({ billable: false })).toMatch(/not billable/);
        expect(why({ projectID: null })).toMatch(/no matter/);
        expect(why({ projectID: "p2" })).toMatch(/no matter number/);
        expect(why({ description: "  " })).toMatch(/no narrative/);
        expect(why({ clio: { id: 1, at: "x", stored: { id: 1, matter: "1187.004", date: "2026-12-09", hours: 0.4, rate: 725, note: "n" } } })).toMatch(/already in Clio/);
    });

    it("asks for nothing when one entry is not ready, is gone, or there are too many", () => {
        const w = workspace();
        expect(clioWriteRequest(w, ["a", "a", "c"], "demo-mark")).toMatchObject({ op: "write", marker: "demo-mark", entries: [{ key: "a" }, { key: "c" }] });
        expect(clioWriteRequest(w, ["a"]).marker).toBeUndefined();
        expect(() => clioWriteRequest(w, [])).toThrow(/No entries/);
        expect(() => clioWriteRequest(w, ["a", "zzz"])).toThrow(/no longer here/);
        w.entries[2].billable = false;
        expect(() => clioWriteRequest(w, ["a", "c"])).toThrow(/not written to Clio. It is not billable/);
        expect(() => clioWriteRequest(w, Array.from({ length: CLIO_MAX_ENTRIES + 1 }, (_, n) => `x${n}`))).toThrow();
    });
});

describe("a write", () => {
    it("marks each entry Clio confirmed with its record and remembers the run, proposed beside stored", () => {
        const w = workspace();
        const request = clioWriteRequest(w, ["a", "b", "c"]);
        const lines = readWriteAnswer(request, answerFor(request));
        expect(recordClioWrite(w, lines, NOW)).toEqual({ written: 3, failed: 0 });
        expect(w.entries.map((e) => e.clio?.id)).toEqual([9000, 9001, 9002]);
        expect(w.clio).toMatchObject({ kind: "write", lines: [{ entryID: "a", proposed: { matter: "1187.004", hours: 0.4 }, stored: { id: 9000, client: "Helios BioCompute, Inc.", mark: "demo:time:a" } }, {}, {}] });
        expect(lines.every((l) => clioDifferences(l).length === 0)).toBe(true);
        expect(clioUndoIDs(w)).toEqual([9000, 9001, 9002]);
        // Written once: nothing here is ready again.
        expect(clioReady(w, w.entries)).toEqual([]);
        expect(() => validate(w)).not.toThrow();
        expect(parseWorkspace(JSON.stringify(w))).toEqual(w);
    });

    it("never counts an entry the answer does not confirm with an id and stored values", () => {
        const w = workspace();
        const request = clioWriteRequest(w, ["a", "b", "c"]);
        const lines = readWriteAnswer(request, answerFor(request, (r, n) => (n === 0 ? r : n === 1 ? { key: r.key, ok: false, problem: "Clio has no matter numbered 1187.004." } : null)));
        expect(lines.map((l) => [l.stored?.id ?? null, l.problem])).toEqual([[9000, undefined], [null, "Clio has no matter numbered 1187.004."], [null, "Clio did not confirm this entry."]]);
        expect(recordClioWrite(w, lines, NOW)).toEqual({ written: 1, failed: 2 });
        expect(w.entries.map((e) => !!e.clio)).toEqual([true, false, false]);
        expect(clioUndoIDs(w)).toEqual([9000]);
        for (const junk of [null, "nope", {}, { results: "x" }, { results: [{ key: "a", ok: true }] }, { results: [{ key: "a", ok: true, id: "12", stored: {} }] }]) expect(readWriteAnswer(request, junk).every((l) => l.stored === null && !!l.problem)).toBe(true);
        expect(readWriteAnswer(request, { ok: false, problem: "Clio is busy. Wait a minute and try again." })[0].problem).toMatch(/busy/);
    });

    it("says where Clio holds something other than what was proposed", () => {
        const w = workspace();
        const request = clioWriteRequest(w, ["a"]);
        const [line] = readWriteAnswer(request, answerFor(request, (r) => ({ ...r, stored: { ...(r.stored as object), hours: 0.5, note: "Changed." } })));
        expect(clioDifferences(line)).toEqual(["hours 0.4 → 0.5", "the narrative"]);
    });

    it("stays on this computer: not in a sync, not in the CSV", () => {
        const w = workspace();
        const request = clioWriteRequest(w, ["a"]);
        recordClioWrite(w, readWriteAnswer(request, answerFor(request)), NOW);
        expect(JSON.stringify(syncRequest(w, "device", "kiwi"))).not.toMatch(/clio|9000/i);
        expect(entriesCsv(w)).not.toMatch(/9000/);
    });
});

describe("an undo", () => {
    const written = (): Workspace => {
        const w = workspace();
        const request = clioWriteRequest(w, ["a", "b"]);
        recordClioWrite(w, readWriteAnswer(request, answerFor(request)), NOW);
        return w;
    };

    it("puts the entries back as they were and says each was removed", () => {
        const before = workspace();
        const w = written();
        const { gone, left } = readUndoAnswer(clioUndoIDs(w), { ok: true, results: [{ id: 9000, gone: true, removed: true }, { id: 9001, gone: true, removed: true }] });
        expect(recordClioUndo(w, gone, left, NOW + 60_000)).toEqual({ removed: 2, left: 0 });
        expect(w.entries).toEqual(before.entries);
        expect(w.clio).toMatchObject({ kind: "undo", lines: [{ removed: true, stored: { id: 9000 } }, { removed: true, stored: { id: 9001 } }] });
        expect(clioUndoIDs(w)).toEqual([]);
        // The entries can be written again, as new Clio records.
        expect(clioReady(w, w.entries).map((e) => e.id)).toEqual(["a", "b", "c"]);
        expect(() => validate(w)).not.toThrow();
    });

    it("names only the records the last write made, and keeps what Clio did not confirm gone", () => {
        const w = written();
        // An entry written by an earlier run is not this Undo's to remove.
        w.entries[2].clio = { id: 5555, at: "2026-12-08T00:00:00.000Z", stored: { id: 5555, matter: "1187.004", date: "2026-12-08", hours: 0.5, rate: 725, note: "Earlier." } };
        expect(clioUndoIDs(w)).toEqual([9000, 9001]);
        const { gone, left } = readUndoAnswer([9000, 9001], { ok: false, results: [{ id: 9000, gone: true }, { id: 9001, gone: false, problem: "Time Capture did not write this entry, so it was left alone." }, { id: 5555, gone: true }] });
        expect(gone).toEqual([9000]);
        expect(recordClioUndo(w, gone, left, NOW)).toEqual({ removed: 1, left: 1 });
        expect(w.entries.map((e) => e.clio?.id)).toEqual([undefined, 9001, 5555]);
        expect(w.clio?.lines[1]).toMatchObject({ problem: "Time Capture did not write this entry, so it was left alone." });
        expect(clioUndoIDs(w)).toEqual([9001]);
        // Nothing confirmed: nothing changes.
        const again = written();
        const none = readUndoAnswer(clioUndoIDs(again), { problem: "Clio is busy. Wait a minute and try again." });
        expect(recordClioUndo(again, none.gone, none.left, NOW)).toEqual({ removed: 0, left: 2 });
        expect(again.clio?.kind).toBe("write");
        expect(again.entries.filter((e) => e.clio)).toHaveLength(2);
    });

    it("still removes the Clio record of an entry deleted here since, and never touches a record written again", () => {
        const w = written();
        w.entries = w.entries.filter((e) => e.id !== "a");
        w.entries[0].clio = { ...w.entries[0].clio!, id: 7777 };
        expect(clioUndoIDs(w)).toEqual([9000, 9001]);
        recordClioUndo(w, [9000, 9001], new Map(), NOW);
        expect(w.entries[0].clio?.id).toBe(7777);
        expect(() => recordClioUndo(emptyWorkspace(), [], new Map(), NOW)).toThrow(/no Clio write/);
    });
});

describe("Approve to CMS: the same rules with the CMS as the destination", () => {
    it("keeps its own mark and its own run, so an entry can be in Clio, in the CMS or in both", () => {
        const w = workspace();
        const toClio = clioWriteRequest(w, ["a"]);
        recordClioWrite(w, readWriteAnswer(toClio, answerFor(toClio)), NOW);
        expect(clioCheck(w, w.entries[0])).toMatch(/already in Clio/);
        expect(clioCheck(w, w.entries[0], "cms")).toBeNull();
        expect(clioReady(w, w.entries, "cms").map((e) => e.id)).toEqual(["a", "b", "c"]);

        const request = clioWriteRequest(w, ["a", "b"], "crandon-law-demo", "cms", "Daniel Whitcombe");
        expect(request).toMatchObject({ op: "write", marker: "crandon-law-demo", user: "Daniel Whitcombe" });
        expect(recordClioWrite(w, readWriteAnswer(request, answerFor(request, (r, n) => ({ ...r, id: 1001 + n })), "cms"), NOW, "cms")).toEqual({ written: 2, failed: 0 });
        expect(w.entries.map((e) => e.cms?.id)).toEqual([1001, 1002, undefined]);
        expect(w.entries[0].clio?.id).toBe(9000);
        expect(clioCheck(w, w.entries[0], "cms")).toMatch(/already in the CMS/);
        expect(clioUndoIDs(w, "cms")).toEqual([1001, 1002]);
        expect(clioUndoIDs(w)).toEqual([9000]);
        validate(w);
        expect(parseWorkspace(JSON.stringify(w)).entries[0].cms?.id).toBe(1001);
        expect(JSON.stringify(syncRequest(w, "device"))).not.toContain("1001");

        const { gone, left } = readUndoAnswer([1001, 1002], { results: [{ id: 1001, gone: true }] }, "cms");
        expect(left.get(1002)).toBe("The CMS did not confirm that it is gone.");
        expect(recordClioUndo(w, gone, left, NOW, "cms")).toEqual({ removed: 1, left: 1 });
        expect(w.entries.map((e) => e.cms?.id)).toEqual([undefined, 1002, undefined]);
        expect(w.entries[0].clio?.id).toBe(9000);
        expect(w.cms?.kind).toBe("undo");
    });

    it("says what is wrong in the CMS's name, and refuses a workspace whose CMS mark is not a record", () => {
        const w = workspace();
        const request = clioWriteRequest(w, ["a"], undefined, "cms");
        expect(readWriteAnswer(request, {}, "cms")[0].problem).toBe("The CMS did not confirm this entry.");
        expect(() => clioWriteRequest(w, [], undefined, "cms")).toThrow(/ready for the CMS/);
        expect(() => recordClioUndo(emptyWorkspace(), [], new Map(), NOW, "cms")).toThrow(/no CMS approval/);
        (w.entries[0] as unknown as { cms: unknown }).cms = { id: "x" };
        expect(() => validate(w)).toThrow();
    });
});
