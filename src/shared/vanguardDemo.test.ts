import { describe, expect, it } from "vitest";
import world from "../../resources/demo/vanguard/world.json";
import { VANGUARD_DAY, VANGUARD_TODAY, vanguardDay, vanguardEnabled, vanguardMatch, vanguardTime, vanguardWorkingDay, vanguardWorkspace } from "./vanguardDemo";
import { parseWorkspace, seconds, validate } from "./model";
import { approveRows } from "./keep";
import { inboxOf } from "./matters";

describe("Vanguard demo", () => {
    it("is off by default and needs the explicit launcher flag", () => {
        for (const env of [{}, { LAWDIE_VANGUARD_DEMO: "0" }, { LAWDIE_VANGUARD_DEMO: "true" }, { LAWDIE_USER_DATA: "/tmp/demo" }, { LAWDIE_DAVIS_DEMO: "1" }]) expect(vanguardEnabled(env)).toBe(false);
        expect(vanguardEnabled({ LAWDIE_VANGUARD_DEMO: "1" })).toBe(true);
    });

    it("seeds deterministically through the real keep and file validation paths", () => {
        expect(VANGUARD_DAY).toBe("2026-12-04");
        const w = vanguardWorkspace(VANGUARD_DAY, "/demo/billing-logo.png");
        expect(w).toEqual(vanguardWorkspace(VANGUARD_DAY, "/demo/billing-logo.png"));
        expect(() => validate(w)).not.toThrow();
        expect(parseWorkspace(JSON.stringify(w))).toEqual(w);
        expect(w.projects).toHaveLength(9);
        expect(w.entries).toHaveLength(7);
        expect(w.activities).toHaveLength(14);
        expect(w.profile?.name).toBe("Daniel Okafor");
        expect(w.billing?.firm.name).toBe("Vanguard Visa Law PC");
        expect(w.projects.filter((p) => p.archived).map((p) => p.matterNumber)).toEqual(["2025-O1-0041"]);
        expect(w.sync?.targets[0].product).toBe("crm");
        expect(w.preferences.captureEnabled).toBe(true);
        expect(w.sync?.targets[0].accountEmail).toBe(world.login);
        expect(JSON.stringify(w)).not.toMatch(/MSO|Filevine|medical records|555-|ldt_/i);
        for (const e of w.entries) {
            const a = w.activities.find((a) => a.id === e.activityID)!;
            expect(vanguardMatch(w, a.title!)?.id).toBe(e.projectID);
            expect(e.work?.length).toBeGreaterThan(0);
            expect(a.disposition).toBe("kept");
        }
        for (const a of w.activities.filter((a) => a.matter)) expect(vanguardMatch(w, a.title!)?.name).toBe(a.matter);
        const unmatched = w.activities.filter((a) => !a.matter);
        expect(unmatched).toHaveLength(2);
        expect(unmatched.every((a) => a.disposition === "pending" && !vanguardMatch(w, a.title!))).toBe(true);
    });

    it("uses the brief’s internal attorney rate", () => {
        const w = vanguardWorkspace(VANGUARD_DAY, "/demo/billing-logo.png");
        expect(w.profile?.rate).toBe(420);
        expect(w.projects.every((p) => p.hourlyRate === 420)).toBe(true);
        expect(w.entries.every((e) => e.hourlyRate === 420 && e.hours! > 0 && e.description.length > 0)).toBe(true);
    });

    it("is one attorney's day of seven to eight hours with the hero matter in front", () => {
        const w = vanguardWorkspace(VANGUARD_DAY, "/demo/billing-logo.png");
        const today = w.activities.filter((a) => vanguardDay(Date.parse(a.startedAt)) === VANGUARD_DAY);
        expect(today).toHaveLength(VANGUARD_TODAY.length);
        const hours = (rows: typeof today) => rows.reduce((sum, a) => sum + seconds(a), 0) / 3600;
        expect(hours(today)).toBeGreaterThanOrEqual(7);
        expect(hours(today)).toBeLessThanOrEqual(8);
        const hero = w.projects.find((p) => p.matterNumber === world.hero)!;
        const byMatter = new Map<string, number>();
        for (const a of today) if (a.projectID) byMatter.set(a.projectID, (byMatter.get(a.projectID) ?? 0) + seconds(a));
        expect([...byMatter].sort((a, b) => b[1] - a[1])[0][0]).toBe(hero.id);
        expect(new Set(today.map((a) => a.projectID).filter(Boolean)).size).toBe(4);
        expect(today.filter((a) => a.app === "Google Chrome")).toHaveLength(2);
    });

    it("uses Los Angeles dates and weekday history on either side of daylight saving", () => {
        expect(vanguardDay(Date.parse("2026-12-05T03:00:00Z"))).toBe("2026-12-04");
        expect(vanguardWorkingDay("2026-12-04", 1)).toBe("2026-12-03");
        expect(vanguardWorkingDay("2026-12-07", 1)).toBe("2026-12-04");
        expect(new Date(vanguardTime("2026-07-01", "08:00")).toISOString()).toBe("2026-07-01T15:00:00.000Z");
        expect(new Date(vanguardTime("2026-12-04", "08:00")).toISOString()).toBe("2026-12-04T16:00:00.000Z");
        for (const day of [VANGUARD_DAY, "2026-07-01", "2026-03-09"]) {
            const w = vanguardWorkspace(day, "/demo/billing-logo.png");
            const sorted = [...w.activities].sort((a, b) => a.startedAt.localeCompare(b.startedAt));
            for (const [i, a] of sorted.entries()) {
                const on = vanguardDay(Date.parse(a.startedAt));
                expect(Date.parse(a.startedAt)).toBeGreaterThanOrEqual(vanguardTime(on, "08:00"));
                expect(Date.parse(a.endedAt)).toBeLessThanOrEqual(vanguardTime(on, "17:30"));
                expect(seconds(a)).toBeGreaterThanOrEqual(6 * 60);
                expect(seconds(a)).toBeLessThanOrEqual(90 * 60);
                if (i) expect(Date.parse(a.startedAt)).toBeGreaterThanOrEqual(Date.parse(sorted[i - 1].endedAt));
            }
            expect(w.activities.filter((a) => vanguardDay(Date.parse(a.startedAt)) === day)).toHaveLength(VANGUARD_TODAY.length);
            for (const back of [1, 2, 3, 4, 5]) expect(w.activities.filter((a) => vanguardDay(Date.parse(a.startedAt)) === vanguardWorkingDay(day, back))).toHaveLength(1);
        }
    });

    it("leaves matched work ready for the normal review and approve flow", () => {
        const w = vanguardWorkspace(VANGUARD_DAY, "/demo/billing-logo.png");
        const pending = w.activities.filter((a) => a.disposition === "pending" && a.matter);
        expect(pending).toHaveLength(5);
        expect(inboxOf(w.activities)).toBeTruthy();
        // A review row is a matter's day: the sittings of one matter are approved together.
        const rows = [...new Set(pending.map((a) => a.projectID))].map((id) => pending.filter((a) => a.projectID === id).map((a) => a.id));
        expect(rows).toHaveLength(2);
        const report = approveRows(w, rows, vanguardTime(VANGUARD_DAY, "23:59"));
        expect(report.skipped).toEqual([]);
        expect(pending.every((a) => a.disposition === "kept")).toBe(true);
        expect(() => validate(w)).not.toThrow();
    });
});
