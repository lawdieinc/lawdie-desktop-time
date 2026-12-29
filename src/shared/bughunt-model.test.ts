import { describe, expect, it } from "vitest";
import { editEntry, emptyWorkspace, foldInto, keepStretch, mergeIntoEntry, observe, seconds, startTimer, validate, type Activity, type Workspace } from "./model";
import { approveCheck, inboxRowOf, keepOrMerge } from "./keep";
import { addManualTime, editActivityTime, setRowHours } from "./manual";
import { issueInvoice, keptMatch, recover, sameDayEntry, setMatter } from "./model";
import type { KeepInput } from "./model";
import { entriesCsv } from "./export";

// Bug hunt 2026-12-29: each test asserts the correct behavior.

const T0 = new Date(2026, 10, 10, 9, 0, 0).getTime();
const at = (minutes: number): string => new Date(T0 + minutes * 60_000).toISOString();
const NOW = T0 + 10 * 3_600_000;
const act = (id: string, from: number, to: number, over: Partial<Activity> = {}): Activity => ({ id, app: "Microsoft Word", ownerID: "com.microsoft.Word", title: "Lease.docx", startedAt: at(from), endedAt: at(to), endedBy: "switched", disposition: "pending", ...over });
const ws = (...acts: Activity[]): Workspace => { const w = emptyWorkspace(); w.activities.push(...acts); return validate(w); };

describe("hunt: editActivityTime on a sitting that has sittings", () => {
    it("the edited times are the time the sitting counts and keeps", () => {
        // Add to entry reopens a kept sitting with `sittings` (mergeIntoEntry); the row's TimeEdit then changes its times.
        const w = ws(act("a", 0, 30, { matter: "Acme", matterBy: "person" }), act("b", 40, 50, { matter: "Acme", matterBy: "person" }));
        keepStretch(w, ["a"], { description: "Lease", projectID: null, matter: "Acme", billable: true }, NOW);
        mergeIntoEntry(w, ["b"], w.entries[0].id);
        const a = w.activities.find((x) => x.id === "a")!;
        expect(a.disposition).toBe("pending");
        // The person says the sitting was really 9:00 to 9:10.
        editActivityTime(w, "a", at(0), at(10), NOW);
        expect(seconds(a)).toBe(600);
        const e = keepStretch(w, ["a"], { description: "Lease", projectID: null, matter: "Acme", billable: true }, NOW);
        expect(seconds(e)).toBe(600);
    });
});

describe("hunt: the clock set back while a timer runs", () => {
    it("a sample with the clock behind the timer's start still leaves a valid workspace", () => {
        const w = ws();
        w.preferences.captureEnabled = true;
        startTimer(w, { description: "Call with client", projectID: null, billable: true }, T0);
        // The next sample, five seconds later by the old clock, comes after the clock went back a minute (NTP, a manual change).
        observe(w, { app: "Microsoft Word", ownerID: "com.microsoft.Word", title: null }, T0 - 55_000, 0);
        expect(() => validate(w)).not.toThrow();
    });
});

describe("hunt: a sitting added by hand over captured time", () => {
    it("is counted once in the hours Approve keeps, as at keep", () => {
        const w = ws(act("a", 0, 30, { matter: "Acme", matterBy: "person", description: "Revised the lease" }));
        // "+ Add sitting" on the row for the same half hour (the person was also on the phone about it).
        addManualTime(w, { startedAt: at(0), endedAt: at(30), note: "Call about the lease", like: "a" }, NOW);
        const row = inboxRowOf(w, w.activities.map((a) => a.id))!;
        expect(row).not.toBeNull();
        const v = approveCheck(w, row.stretch, row.sittings, row.matter, NOW);
        expect(v.ok).toBe(true);
        const e = keepStretch(w, row.stretch.activityIDs, (v as { input: KeepInput }).input, NOW);
        expect(seconds(e)).toBe(1800);
        // Half an hour of work: 0.5 hr, not the two sittings' 0.5 + 0.5.
        expect(e.hours).toBe(0.5);
    });
});

describe("hunt: new time on a matter whose entry that day is already on an invoice", () => {
    it("is not offered Add to entry, which would delete the invoiced entry", () => {
        const w = ws(
            act("a", 0, 30, { matter: "Acme", matterBy: "person" }),
            act("b", 300, 330, { matter: "Acme", matterBy: "person", description: "Revised the lease again" }),
        );
        const morning = keepStretch(w, ["a"], { description: "Revised the lease", projectID: null, matter: "Acme", billable: true }, NOW);
        // The day's invoice went out at noon (the Time page's bill for the day).
        issueInvoice(w, { number: "001", projectID: morning.projectID, client: "", matter: "Acme", from: "2026-11-10", to: "2026-11-10", mode: "generic", issuedAt: at(180), total: 225, entryIDs: [morning.id] });
        // sameDayEntry rightly refuses it; the row's question must not offer it either.
        expect(sameDayEntry(w, ["b"], "Acme")).toBeNull();
        expect(keptMatch(w, ["b"])).toBeNull();
        const row = inboxRowOf(w, ["b"])!;
        expect(approveCheck(w, row.stretch, row.sittings, row.matter, NOW)).toMatchObject({ ok: true });
    });
});

describe("hunt: CSV export hours", () => {
    it("prints the hours the entry is billed at, not the raw captured time", () => {
        const w = ws(act("a", 0, 4, { matter: "Acme", matterBy: "person" }));
        // The Keep sheet's Hours box: 1.5 typed on a 4-minute sitting (2026-11-18, "put in what I want to bill").
        keepStretch(w, ["a"], { description: "Lease", projectID: null, matter: "Acme", billable: true, hours: 1.5 }, NOW);
        const line = entriesCsv(w).trimEnd().split("\r\n")[1];
        expect(line.split(",")[2]).toBe("1.50");
    });
});

describe("a timer recovered at launch", () => {
    it("never ends after now: a heartbeat ahead of the clock (the clock was set back) is not time worked", () => {
        const w = emptyWorkspace();
        const now = Date.parse("2026-12-29T15:00:00.000Z");
        w.timer = { description: "Drafting", projectID: null, startedAt: new Date(now - 3_600_000).toISOString(), lastHeartbeat: new Date(now + 600_000).toISOString(), billable: true, hourlyRate: 0 };
        recover(w, now);
        expect(w.entries.map((e) => e.endedAt)).toEqual([new Date(now).toISOString()]);
    });
});
