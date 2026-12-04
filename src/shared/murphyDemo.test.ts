import { describe, expect, it } from "vitest";
import world from "../../resources/demo/murphy/world.json";
import { MURPHY_DAY, MURPHY_TODAY, murphyDay, murphyEnabled, murphyMatch, murphyTime, murphyWorkingDay, murphyWorkspace } from "./murphyDemo";
import { parseWorkspace, seconds, validate } from "./model";
import { approveRows } from "./keep";
import { inboxOf } from "./matters";

describe("Murphy demo", () => {
    it("is off by default and needs the explicit launcher flag", () => {
        for (const env of [{}, { LAWDIE_MURPHY_DEMO: "0" }, { LAWDIE_MURPHY_DEMO: "true" }, { LAWDIE_USER_DATA: "/tmp/demo" }, { LAWDIE_DAVIS_DEMO: "1" }]) expect(murphyEnabled(env)).toBe(false);
        expect(murphyEnabled({ LAWDIE_MURPHY_DEMO: "1" })).toBe(true);
    });

    it("seeds deterministically through the real keep and file validation paths", () => {
        expect(MURPHY_DAY).toBe("2026-12-04");
        const w = murphyWorkspace(MURPHY_DAY, "/demo/billing-logo.png");
        expect(w).toEqual(murphyWorkspace(MURPHY_DAY, "/demo/billing-logo.png"));
        expect(() => validate(w)).not.toThrow();
        expect(parseWorkspace(JSON.stringify(w))).toEqual(w);
        expect(w.projects).toHaveLength(11);
        expect(w.entries).toHaveLength(13);
        expect(w.activities).toHaveLength(17);
        expect(w.profile?.name).toBe("Daniel R. Ashworth");
        expect(w.billing?.firm.name).toBe("Murphy, Falcon & Murphy");
        expect(w.preferences.captureEnabled).toBe(true);
        expect(w.sync?.targets[0].accountEmail).toBe(world.login);
        expect(JSON.stringify(w)).not.toMatch(/MSO|Filevine|medical records|555-|ldt_|\$/i);
        for (const e of w.entries) {
            const a = w.activities.find((a) => a.id === e.activityID)!;
            expect(murphyMatch(w, a.title!)?.id).toBe(e.projectID);
            expect(e.work?.length).toBeGreaterThan(0);
            expect(a.disposition).toBe("kept");
        }
        for (const a of w.activities.filter((a) => a.matter)) expect(murphyMatch(w, a.title!)?.name).toBe(a.matter);
        const unmatched = w.activities.filter((a) => !a.matter);
        expect(unmatched).toHaveLength(1);
        expect(unmatched.every((a) => a.disposition === "pending" && !murphyMatch(w, a.title!))).toBe(true);
    });

    it("bills the hospital system's defense work by the hour and shows contingency work as hours only", () => {
        const w = murphyWorkspace(MURPHY_DAY, "/demo/billing-logo.png");
        expect(w.profile?.rate).toBeUndefined();
        const defense = new Set(w.projects.filter((p) => p.client === world.defense.client).map((p) => p.id));
        expect(defense.size).toBe(3);
        for (const p of w.projects) {
            expect(p.hourlyRate).toBe(defense.has(p.id) ? world.defense.rate : 0);
            expect(p.matterNumber!.startsWith("MFM-")).toBe(!defense.has(p.id));
        }
        // No name on the defense side is one the firm's plaintiff files use: it cannot be on both sides.
        expect(world.matters.some((m) => m.name.includes("Magothy") || m.client.includes("Magothy"))).toBe(false);
        for (const e of w.entries) {
            expect(e.billable).toBe(defense.has(e.projectID!));
            expect(e.hourlyRate).toBe(defense.has(e.projectID!) ? world.defense.rate : 0);
            expect(e.hours! > 0 && e.description.length > 0).toBe(true);
        }
        const today = w.entries.filter((e) => murphyDay(Date.parse(e.startedAt)) === MURPHY_DAY);
        const fees = today.reduce((sum, e) => sum + (e.billable ? e.hours! * e.hourlyRate : 0), 0);
        expect(Math.round(today.filter((e) => e.billable).reduce((sum, e) => sum + e.hours!, 0) * 10) / 10).toBe(3.6);
        expect(Math.round(fees)).toBe(1386);
    });

    it("is one attorney's day of seven and a half to eight hours, about 60% of it hourly defense work", () => {
        const w = murphyWorkspace(MURPHY_DAY, "/demo/billing-logo.png");
        const today = w.activities.filter((a) => murphyDay(Date.parse(a.startedAt)) === MURPHY_DAY);
        expect(today).toHaveLength(MURPHY_TODAY.length);
        const hours = (rows: typeof today) => rows.reduce((sum, a) => sum + seconds(a), 0) / 3600;
        expect(hours(today)).toBeGreaterThanOrEqual(7.5);
        expect(hours(today)).toBeLessThanOrEqual(8);
        const rate = (a: (typeof today)[number]) => w.projects.find((p) => p.id === a.projectID)?.hourlyRate ?? 0;
        const share = hours(today.filter((a) => rate(a) > 0)) / hours(today.filter((a) => a.projectID));
        expect(share).toBeGreaterThan(0.55);
        expect(share).toBeLessThan(0.65);
        const hero = w.projects.find((p) => p.matterNumber === world.hero)!;
        const plaintiff = new Map<string, number>();
        for (const a of today) if (a.projectID && rate(a) === 0) plaintiff.set(a.projectID, (plaintiff.get(a.projectID) ?? 0) + seconds(a));
        expect([...plaintiff].sort((a, b) => b[1] - a[1])[0][0]).toBe(hero.id);
        expect(new Set(today.map((a) => a.projectID).filter(Boolean)).size).toBe(5);
        expect(today.filter((a) => a.title!.includes("NetDocuments"))).toHaveLength(1);
    });

    it("uses Baltimore dates and weekday history on either side of daylight saving", () => {
        expect(murphyDay(Date.parse("2026-12-05T03:00:00Z"))).toBe("2026-12-04");
        expect(murphyWorkingDay("2026-12-04", 1)).toBe("2026-12-03");
        expect(murphyWorkingDay("2026-12-07", 1)).toBe("2026-12-04");
        expect(new Date(murphyTime("2026-07-01", "08:00")).toISOString()).toBe("2026-07-01T12:00:00.000Z");
        expect(new Date(murphyTime("2026-12-04", "08:00")).toISOString()).toBe("2026-12-04T13:00:00.000Z");
        for (const day of [MURPHY_DAY, "2026-07-01", "2026-03-09"]) {
            const w = murphyWorkspace(day, "/demo/billing-logo.png");
            const sorted = [...w.activities].sort((a, b) => a.startedAt.localeCompare(b.startedAt));
            for (const [i, a] of sorted.entries()) {
                const on = murphyDay(Date.parse(a.startedAt));
                expect(Date.parse(a.startedAt)).toBeGreaterThanOrEqual(murphyTime(on, "08:00"));
                expect(Date.parse(a.endedAt)).toBeLessThanOrEqual(murphyTime(on, "17:30"));
                expect(seconds(a)).toBeGreaterThanOrEqual(6 * 60);
                expect(seconds(a)).toBeLessThanOrEqual(90 * 60);
                if (i) expect(Date.parse(a.startedAt)).toBeGreaterThanOrEqual(Date.parse(sorted[i - 1].endedAt));
            }
            expect(w.activities.filter((a) => murphyDay(Date.parse(a.startedAt)) === day)).toHaveLength(MURPHY_TODAY.length);
            for (const back of [1, 2]) expect(w.activities.filter((a) => murphyDay(Date.parse(a.startedAt)) === murphyWorkingDay(day, back))).toHaveLength(2);
        }
    });

    it("leaves matched work ready for the normal review and approve flow", () => {
        const w = murphyWorkspace(MURPHY_DAY, "/demo/billing-logo.png");
        const pending = w.activities.filter((a) => a.disposition === "pending" && a.matter);
        expect(pending).toHaveLength(3);
        expect(inboxOf(w.activities)).toBeTruthy();
        // A review row is a matter's day: the sittings of one matter are approved together.
        const rows = [...new Set(pending.map((a) => a.projectID))].map((id) => pending.filter((a) => a.projectID === id).map((a) => a.id));
        expect(rows).toHaveLength(3);
        const report = approveRows(w, rows, murphyTime(MURPHY_DAY, "23:59"));
        expect(report.skipped).toEqual([]);
        expect(pending.every((a) => a.disposition === "kept")).toBe(true);
        // Approving the rest of the day never bills contingency time: it joins the matter's entry, which is not billable.
        expect(w.entries.every((e) => e.billable === e.hourlyRate > 0)).toBe(true);
        const fees = w.entries.filter((e) => murphyDay(Date.parse(e.startedAt)) === MURPHY_DAY).reduce((sum, e) => sum + (e.billable ? e.hours! * e.hourlyRate : 0), 0);
        expect(Math.round(fees)).toBe(1848);
        expect(() => validate(w)).not.toThrow();
    });
});
