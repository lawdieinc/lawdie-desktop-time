import { describe, expect, it } from "vitest";
import { dismissActivities, emptyWorkspace, validate, type Activity } from "./model";
import { inboxOf } from "./matters";
import { addManualTime, editActivityTime } from "./manual";
import { keepBounds } from "./format";

// Bug hunt 2026-12-29: UI bug hunt (main screens). Each test asserts the behaviour the window relies on.

const T0 = new Date(2026, 10, 10, 9, 0, 0).getTime();
const at = (minutes: number): string => new Date(T0 + minutes * 60_000).toISOString();
const act = (id: string, from: number, to: number, over: Partial<Activity> = {}): Activity => ({ id, app: "Microsoft Word", ownerID: "com.microsoft.Word", title: "Lease.docx", startedAt: at(from), endedAt: at(to), endedBy: "switched", disposition: "pending", matter: "Acme lease", matterBy: "person", ...over });

describe("a matter row's id (MatterGroup.id: 'Stable while pending: the day and the matter')", () => {
    // App.tsx keys the row's unfolded state (`open[row.id]`), its tick and the search target on this id.
    it("stays the same when the row's first item is dismissed from inside the row", () => {
        const w = emptyWorkspace();
        w.activities.push(act("a1", 0, 20, { title: "Lease.docx" }), act("a2", 30, 50, { title: "Memo.docx" }), act("a3", 60, 80, { title: "Brief.docx" }));
        validate(w);
        const before = inboxOf(w.activities).groups[0].id;
        dismissActivities(w, ["a1"]); // the item's Dismiss inside the unfolded row
        const after = inboxOf(w.activities).groups[0].id;
        expect(after).toBe(before);
    });

    it("stays the same when + Add sitting adds time earlier than the row's first sitting", () => {
        const w = emptyWorkspace();
        w.activities.push(act("a1", 60, 80), act("a2", 90, 100));
        validate(w);
        const before = inboxOf(w.activities).groups[0].id;
        addManualTime(w, { startedAt: at(0), endedAt: at(30), note: "Call with client", like: "a1" }, T0 + 8 * 3_600_000);
        const after = inboxOf(w.activities).groups[0].id;
        expect(after).toBe(before);
    });
});

describe("a sitting's times changed in place (TimeEdit in Manual.tsx: keepBounds → editActivityTime)", () => {
    it("does not turn a 30-minute sitting into a 23-hour one when the start typed is after its end", () => {
        // Yesterday 9:00–9:30; the person types 9:40 as the start (a typo, or meaning to move it later) and keeps 9:30 as the end.
        const day = new Date(2026, 10, 10, 9, 0, 0).getTime();
        const w = emptyWorkspace();
        w.activities.push({ id: "s1", app: "Microsoft Word", ownerID: "com.microsoft.Word", title: "Lease.docx", startedAt: new Date(day).toISOString(), endedAt: new Date(day + 30 * 60_000).toISOString(), endedBy: "switched", disposition: "pending" });
        validate(w);
        const a = w.activities[0];
        const b = keepBounds(a, "09:40", "09:30");
        const now = day + 30 * 3_600_000; // the next day, 3 PM
        let refused = false;
        try { editActivityTime(w, a.id, new Date(b.start).toISOString(), new Date(b.end).toISOString(), now); } catch { refused = true; }
        const hours = (Date.parse(w.activities[0].endedAt) - Date.parse(w.activities[0].startedAt)) / 3_600_000;
        expect(refused || hours < 1).toBe(true);
    });
});
