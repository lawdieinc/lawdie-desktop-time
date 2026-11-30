import { describe, expect, it } from "vitest";
import { DAVIS_THIS_MORNING, DAVIS_TODAY, davisDay, davisEnabled, davisMatch, davisTime, davisWorkingDay, davisWorkspace } from "./davisDemo";
import { parseWorkspace, seconds, validate } from "./model";
import { approveRows } from "./keep";
import { inboxOf } from "./matters";

describe("Davis demo", () => {
    it("is off by default and needs the explicit launcher flag", () => {
        for (const env of [{}, { LAWDIE_DAVIS_DEMO: "0" }, { LAWDIE_DAVIS_DEMO: "true" }, { LAWDIE_USER_DATA: "/tmp/demo" }]) expect(davisEnabled(env)).toBe(false);
        expect(davisEnabled({ LAWDIE_DAVIS_DEMO: "1" })).toBe(true);
    });

    it("seeds deterministically through the real keep and file validation paths", () => {
        const w = davisWorkspace("2026-11-30", "/demo/billing-logo.png");
        expect(w).toEqual(davisWorkspace("2026-11-30", "/demo/billing-logo.png"));
        expect(() => validate(w)).not.toThrow();
        expect(parseWorkspace(JSON.stringify(w))).toEqual(w);
        expect(w.projects).toHaveLength(6);
        expect(w.entries).toHaveLength(10);
        expect(w.activities).toHaveLength(16);
        expect(w.profile?.name).toBe("Calder Whitlock");
        expect(w.preferences.captureEnabled).toBe(true);
        expect(w.sync?.targets[0].accountEmail).toBe("davislawgroup@lawdie.ai");
        expect(JSON.stringify(w)).not.toMatch(/davislawgroup\.org|555-|ldt_/);
        for (const e of w.entries) {
            const a = w.activities.find((a) => a.id === e.activityID)!;
            expect(davisMatch(w, a.title!)?.id).toBe(e.projectID);
            expect(e.hourlyRate).toBe(325);
            expect(e.work?.length).toBeGreaterThan(0);
            expect(a.disposition).toBe("kept");
        }
        for (const a of w.activities.filter((a) => a.matter)) expect(davisMatch(w, a.title!)?.name).toBe(a.matter);
        const unmatched = w.activities.filter((a) => !a.matter);
        expect(unmatched).toHaveLength(3);
        expect(unmatched.every((a) => a.disposition === "pending" && !davisMatch(w, a.title!))).toBe(true);
    });

    it("uses Denver dates and weekday history on either side of daylight saving", () => {
        expect(davisDay(Date.parse("2026-12-01T01:00:00Z"))).toBe("2026-11-30");
        expect(davisWorkingDay("2026-11-30", 1)).toBe("2026-11-27");
        expect(davisWorkingDay("2026-11-30", 2)).toBe("2026-11-26");
        expect(new Date(davisTime("2026-07-01", "08:00")).toISOString()).toBe("2026-07-01T14:00:00.000Z");
        expect(new Date(davisTime("2026-11-30", "08:00")).toISOString()).toBe("2026-11-30T15:00:00.000Z");
        for (const day of ["2026-11-30", "2026-07-01", "2026-03-09"]) {
            const w = davisWorkspace(day, "/demo/billing-logo.png");
            const sorted = [...w.activities].sort((a, b) => a.startedAt.localeCompare(b.startedAt));
            for (const [i, a] of sorted.entries()) {
                const on = davisDay(Date.parse(a.startedAt));
                expect(Date.parse(a.startedAt)).toBeGreaterThanOrEqual(davisTime(on, on === day ? "07:30" : "08:00"));
                if (on === day) expect(Date.parse(a.endedAt)).toBeLessThanOrEqual(davisTime(on, "09:00"));
                expect(Date.parse(a.endedAt)).toBeLessThanOrEqual(davisTime(on, "17:30"));
                expect(seconds(a)).toBeGreaterThanOrEqual(6 * 60);
                expect(seconds(a)).toBeLessThanOrEqual(90 * 60);
                if (i) expect(Date.parse(a.startedAt)).toBeGreaterThanOrEqual(Date.parse(sorted[i - 1].endedAt));
            }
            expect(w.activities.filter((a) => davisDay(Date.parse(a.startedAt)) === day)).toHaveLength(DAVIS_THIS_MORNING.length);
            expect(w.activities.filter((a) => davisDay(Date.parse(a.startedAt)) === davisWorkingDay(day, 1))).toHaveLength(DAVIS_TODAY.length);
        }
    });

    it("leaves matched work ready for the normal review and approve flow", () => {
        const w = davisWorkspace("2026-11-30", "/demo/billing-logo.png");
        const pending = w.activities.filter((a) => a.disposition === "pending" && a.matter);
        expect(pending).toHaveLength(3);
        expect(inboxOf(w.activities)).toBeTruthy();
        const report = approveRows(w, pending.map((a) => [a.id]), davisTime("2026-11-30", "23:59"));
        expect(report.skipped).toEqual([]);
        expect(pending.every((a) => a.disposition === "kept")).toBe(true);
        expect(() => validate(w)).not.toThrow();
    });
});
