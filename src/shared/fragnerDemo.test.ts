import { describe, expect, it } from "vitest";
import world from "../../resources/demo/fragner/world.json";
import { FRAGNER_TODAY, fragnerDay, fragnerEnabled, fragnerMatch, fragnerSeedDay, fragnerTime, fragnerWorkingDay, fragnerWorkspace } from "./fragnerDemo";
import { parseWorkspace, seconds, validate } from "./model";
import { approveRows } from "./keep";
import { inboxOf } from "./matters";

const DAY = "2026-12-08";

describe("Fragner demo", () => {
    it("is off by default and needs the explicit launcher flag", () => {
        for (const env of [{}, { LAWDIE_FRAGNER_DEMO: "0" }, { LAWDIE_FRAGNER_DEMO: "true" }, { LAWDIE_USER_DATA: "/tmp/demo" }, { LAWDIE_VANGUARD_DEMO: "1" }]) expect(fragnerEnabled(env)).toBe(false);
        expect(fragnerEnabled({ LAWDIE_FRAGNER_DEMO: "1" })).toBe(true);
    });

    it("seeds deterministically through the real keep and file validation paths", () => {
        const w = fragnerWorkspace(DAY, "/demo/billing-logo.png");
        expect(w).toEqual(fragnerWorkspace(DAY, "/demo/billing-logo.png"));
        expect(() => validate(w)).not.toThrow();
        expect(parseWorkspace(JSON.stringify(w))).toEqual(w);
        expect(w.projects).toHaveLength(8);
        expect(w.entries).toHaveLength(8);
        expect(w.activities).toHaveLength(21);
        expect(w.profile?.name).toBe("Jonathan Mercer");
        expect(w.billing?.firm.name).toBe("Fragner Seifert Pace & Mintz, LLP");
        expect(w.projects.filter((p) => p.archived).map((p) => p.matterNumber)).toEqual(["2610.005"]);
        expect(w.sync?.targets[0].product).toBe("kiwi");
        expect(w.preferences.captureEnabled).toBe(true);
        expect(w.sync?.targets[0].accountEmail).toBe(world.login);
        expect(JSON.stringify(w)).not.toMatch(/Vanguard|Okafor|USCIS|EB-1|555-|ldt_/i);
        for (const e of w.entries) {
            const a = w.activities.find((a) => a.id === e.activityID)!;
            expect(fragnerMatch(w, a.title!)?.id).toBe(e.projectID);
            expect(e.work?.length).toBeGreaterThan(0);
            expect(a.disposition).toBe("kept");
        }
        for (const a of w.activities.filter((a) => a.matter)) expect(fragnerMatch(w, a.title!)?.name).toBe(a.matter);
        const unmatched = w.activities.filter((a) => !a.matter);
        expect(unmatched).toHaveLength(2);
        expect(unmatched.every((a) => a.disposition === "pending" && !fragnerMatch(w, a.title!))).toBe(true);
    });

    it("bills the partner at one rate on every matter", () => {
        const w = fragnerWorkspace(DAY, "/demo/billing-logo.png");
        expect(w.profile?.rate).toBe(650);
        expect(w.projects.every((p) => p.hourlyRate === 650)).toBe(true);
        expect(w.entries.every((e) => e.hourlyRate === 650 && e.hours! > 0 && e.description.length > 0)).toBe(true);
    });

    it("is one attorney's day of seven to eight hours mostly e-mail, with the hero matter in front", () => {
        const w = fragnerWorkspace(DAY, "/demo/billing-logo.png");
        const today = w.activities.filter((a) => fragnerDay(Date.parse(a.startedAt)) === DAY);
        expect(today).toHaveLength(FRAGNER_TODAY.length);
        const hours = (rows: typeof today) => rows.reduce((sum, a) => sum + seconds(a), 0) / 3600;
        expect(hours(today)).toBeGreaterThanOrEqual(7);
        expect(hours(today)).toBeLessThanOrEqual(8);
        const hero = w.projects.find((p) => p.matterNumber === world.hero)!;
        const byMatter = new Map<string, number>();
        for (const a of today) if (a.projectID) byMatter.set(a.projectID, (byMatter.get(a.projectID) ?? 0) + seconds(a));
        expect([...byMatter].sort((a, b) => b[1] - a[1])[0][0]).toBe(hero.id);
        expect(new Set(today.map((a) => a.projectID).filter(Boolean)).size).toBe(5);
        const mail = today.filter((a) => a.app === "Microsoft Outlook");
        expect(hours(mail) / hours(today)).toBeGreaterThan(0.6);
        expect(mail.length / today.length).toBeGreaterThanOrEqual(0.75);
        expect(FRAGNER_TODAY.map((s) => s.title + s.note).join(" ")).not.toMatch(/\b(January|February|March|April|May|June|July|August|September|October|November|December) \d/);
    });

    it("uses Los Angeles dates and weekday history on either side of daylight saving", () => {
        expect(fragnerDay(Date.parse("2026-12-05T03:00:00Z"))).toBe("2026-12-04");
        expect(fragnerWorkingDay("2026-12-04", 1)).toBe("2026-12-03");
        expect(fragnerWorkingDay("2026-12-07", 1)).toBe("2026-12-04");
        // The seeded day is the launch day in Los Angeles; a weekend falls back to the Friday before.
        expect(fragnerSeedDay(Date.parse("2026-12-09T02:00:00Z"))).toBe("2026-12-08");
        expect(fragnerSeedDay(Date.parse("2026-12-12T20:00:00Z"))).toBe("2026-12-11");
        expect(fragnerSeedDay(Date.parse("2026-12-13T20:00:00Z"))).toBe("2026-12-11");
        expect(fragnerSeedDay(Date.parse("2026-12-14T20:00:00Z"))).toBe("2026-12-14");
        expect(new Date(fragnerTime("2026-07-01", "08:00")).toISOString()).toBe("2026-07-01T15:00:00.000Z");
        expect(new Date(fragnerTime("2026-12-04", "08:00")).toISOString()).toBe("2026-12-04T16:00:00.000Z");
        for (const day of [DAY, "2026-07-01", "2026-03-09"]) {
            const w = fragnerWorkspace(day, "/demo/billing-logo.png");
            const sorted = [...w.activities].sort((a, b) => a.startedAt.localeCompare(b.startedAt));
            for (const [i, a] of sorted.entries()) {
                const on = fragnerDay(Date.parse(a.startedAt));
                expect(Date.parse(a.startedAt)).toBeGreaterThanOrEqual(fragnerTime(on, "08:00"));
                expect(Date.parse(a.endedAt)).toBeLessThanOrEqual(fragnerTime(on, "17:30"));
                expect(seconds(a)).toBeGreaterThanOrEqual(6 * 60);
                expect(seconds(a)).toBeLessThanOrEqual(90 * 60);
                if (i) expect(Date.parse(a.startedAt)).toBeGreaterThanOrEqual(Date.parse(sorted[i - 1].endedAt));
            }
            expect(w.activities.filter((a) => fragnerDay(Date.parse(a.startedAt)) === day)).toHaveLength(FRAGNER_TODAY.length);
            for (const back of [1, 2, 3, 4, 5]) expect(w.activities.filter((a) => fragnerDay(Date.parse(a.startedAt)) === fragnerWorkingDay(day, back))).toHaveLength(1);
        }
    });

    it("leaves matched work ready for the normal review and approve flow", () => {
        const w = fragnerWorkspace(DAY, "/demo/billing-logo.png");
        const pending = w.activities.filter((a) => a.disposition === "pending" && a.matter);
        expect(pending).toHaveLength(11);
        expect(inboxOf(w.activities)).toBeTruthy();
        // A review row is a matter's day: the sittings of one matter are approved together.
        const rows = [...new Set(pending.map((a) => a.projectID))].map((id) => pending.filter((a) => a.projectID === id).map((a) => a.id));
        expect(rows).toHaveLength(4);
        const report = approveRows(w, rows, fragnerTime(DAY, "23:59"));
        expect(report.skipped).toEqual([]);
        expect(pending.every((a) => a.disposition === "kept")).toBe(true);
        expect(() => validate(w)).not.toThrow();
    });
});
