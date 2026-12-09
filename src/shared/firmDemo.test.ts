import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import yourfirm from "../../resources/demo/yourfirm/world.json";
import crandon from "../../resources/demo/crandon/world.json";
import { FIRM_DEMO_APPS, firmDataDir, firmDay, firmDemoKey, firmMatch, firmSeedDay, firmSittingMatter, firmTime, firmWorkingDay, firmWorkspace, isFirmDemo, parseFirmWorld, type FirmWorld } from "./firmDemo";
import { clioCheck, clioReady, clioWriteRequest } from "./clio";
import { entryHours } from "./billingMode";
import { emptyWorkspace, parseWorkspace, seconds, validate, type Activity, type Workspace } from "./model";
import { approveRows } from "./keep";
import { inboxOf } from "./matters";
import { applyRules } from "./applyRules";
import { rulebooksOf } from "./invoice";

const DAY = "2026-12-09";
const LOGO = "/demo/billing-logo.png";
const DEMOS = join(__dirname, "../../resources/demo");
/** Every firm demo in the repo: a folder of resources/demo with a world.json. */
const WORLDS: FirmWorld[] = readdirSync(DEMOS, { withFileTypes: true })
    .filter((d) => d.isDirectory() && readdirSync(join(DEMOS, d.name)).includes("world.json"))
    .map((d) => parseFirmWorld(readFileSync(join(DEMOS, d.name, "world.json"), "utf8")));
const hours = (rows: Activity[]) => rows.reduce((sum, a) => sum + seconds(a), 0) / 3600;
const on = (world: FirmWorld, w: Workspace, day: string) => w.activities.filter((a) => firmDay(world, Date.parse(a.startedAt)) === day);

describe("firm demos", () => {
    it("are off by default and need the launcher's key", () => {
        for (const env of [{}, { LAWDIE_FIRM_DEMO: "" }, { LAWDIE_FIRM_DEMO: "../etc" }, { LAWDIE_FIRM_DEMO: "Your Firm" }, { LAWDIE_USER_DATA: "/tmp/demo" }, { LAWDIE_DEMO_SEED: "x.json" }]) expect(firmDemoKey(env)).toBeNull();
        expect(firmDemoKey({ LAWDIE_FIRM_DEMO: "yourfirm" })).toBe("yourfirm");
        expect(firmDataDir("yourfirm")).toBe(".demo-yourfirm");
        expect(isFirmDemo(emptyWorkspace())).toBe(false);
        expect(isFirmDemo({ ...emptyWorkspace(), demo: { seed: "manatt", epoch: 1, stage: "day", day: DAY } })).toBe(false);
    });

    it("refuse a world file that could not seed a day", () => {
        const bad = (change: (w: FirmWorld) => void) => { const w = structuredClone(yourfirm) as FirmWorld; change(w); return () => parseFirmWorld(JSON.stringify(w)); };
        expect(bad(() => {})).not.toThrow();
        expect(bad((w) => { w.key = "Your Firm"; })).toThrow(/no key/);
        expect(bad((w) => { w.zone = "Mars/Olympus"; })).toThrow(/unknown zone/);
        expect(bad((w) => { w.hero = "0000.000"; })).toThrow(/hero/);
        expect(bad((w) => { w.matters[1].number = w.matters[0].number; })).toThrow(/share a number/);
        expect(bad((w) => { w.history[0].matter = "nobody"; })).toThrow(/unknown matter/);
        expect(bad((w) => { (w.today[0] as { app: string }).app = "fax"; })).toThrow(/unknown app/);
        const badDeal = (change: (w: FirmWorld) => void) => { const w = structuredClone(crandon) as FirmWorld; change(w); return () => parseFirmWorld(JSON.stringify(w)); };
        expect(badDeal(() => {})).not.toThrow();
        expect(badDeal((w) => { w.today[1].matter = "nobody"; })).toThrow(/unknown matter/);
        expect(badDeal((w) => { w.today[1].entry = "nothing"; })).toThrow(/unknown entry/);
        expect(badDeal((w) => { w.entries!.push({ key: "orphan", narrative: "No sitting." }); })).toThrow(/has no sitting/);
        expect(badDeal((w) => { w.entries![1].key = w.entries![0].key; })).toThrow(/share a key/);
        expect(badDeal((w) => { delete w.today.find((s) => s.app === "browser")!.url; })).toThrow(/no address/);
        expect(badDeal((w) => { w.marker = "Not A Mark"; })).toThrow(/marker/);
        // An entry's sittings are one matter's.
        const split = structuredClone(crandon) as FirmWorld;
        split.today.find((s) => s.entry === "spa")!.matter = "vektor-apa";
        expect(() => firmWorkspace(split, DAY, LOGO)).toThrow(/more than one matter/);
        const w = structuredClone(yourfirm) as FirmWorld;
        w.today.push({ start: "17:00", end: "17:10", app: "word", title: "Untitled.docx", note: "A file on no matter.", document: true });
        expect(() => firmWorkspace(w, DAY, LOGO)).toThrow(/on no matter/);
    });

    it("has a demo to check", () => { expect(WORLDS.map((w) => w.key)).toContain("yourfirm"); });

    describe.each(WORLDS.map((world) => [world.key, world] as const))("%s", (_key, world) => {
        it("seeds deterministically through the real keep and file validation paths", () => {
            const w = firmWorkspace(world, DAY, LOGO);
            expect(w).toEqual(firmWorkspace(world, DAY, LOGO));
            expect(() => validate(w)).not.toThrow();
            expect(parseWorkspace(JSON.stringify(w))).toEqual(w);
            expect(isFirmDemo(w)).toBe(true);
            expect(w.projects.map((p) => p.matterNumber)).toEqual(world.matters.map((m) => m.number));
            expect(w.activities).toHaveLength(world.history.length + world.today.length);
            expect(w.entries).toHaveLength(world.history.length + world.today.filter((s) => s.keep && !s.entry).length + (world.entries?.length ?? 0));
            // A sitting's matter is the one it names, else the one whose number its title carries.
            const matterOf = (a: Activity) => { const s = world.today.find((x) => x.title === a.title); return s ? firmSittingMatter(world, w, s) : firmMatch(w, a.title!); };
            expect(w.profile?.name).toBe(world.timekeeper.name);
            expect(w.billing).toMatchObject({ firm: { name: world.firm, address: world.address }, logo: LOGO });
            expect(w.sync?.targets[0]).toMatchObject({ product: "kiwi", accountEmail: world.login });
            expect(w.sync?.targets[0].serverURL).toMatch(/\.invalid\//);
            expect(w.preferences.captureEnabled).toBe(true);
            expect(JSON.stringify(w)).not.toMatch(/ldt_/);
            for (const e of w.entries) {
                const a = w.activities.find((a) => a.id === e.activityID)!;
                expect(matterOf(a)?.id).toBe(e.projectID);
                expect(e.work?.length).toBeGreaterThan(0);
                expect(a.disposition).toBe("kept");
                expect(e.hours).toBeGreaterThan(0);
                expect(e.hourlyRate).toBe(world.timekeeper.rate ?? 0);
            }
            for (const a of w.activities.filter((a) => a.matter)) expect(matterOf(a)?.name).toBe(a.matter);
            expect(w.activities.filter((a) => !a.matter).every((a) => a.disposition === "pending" && !matterOf(a))).toBe(true);
        });

        it("reads as invented but real: no placeholders, no em dashes, no dates in the notes", () => {
            const text = JSON.stringify(world);
            expect(text).not.toMatch(/\[[A-Z][A-Z ,]{2,}\]|\bTBD\b|[Ll]orem|[\u2013\u2014]/);
            expect(world.today.map((s) => s.note).concat(world.history.map((h) => h.note), (world.entries ?? []).map((e) => e.narrative)).join(" ")).not.toMatch(/\b(January|February|March|April|May|June|July|August|September|October|November|December) \d/);
        });

        it("is a working day in the firm's zone, whenever and wherever it is opened", () => {
            for (const day of [DAY, "2026-07-01", "2026-03-09"]) {
                const w = firmWorkspace(world, day, LOGO);
                const sorted = [...w.activities].sort((a, b) => a.startedAt.localeCompare(b.startedAt));
                for (const [i, a] of sorted.entries()) {
                    const d = firmDay(world, Date.parse(a.startedAt));
                    expect(Date.parse(a.startedAt)).toBeGreaterThanOrEqual(firmTime(world, d, "08:00"));
                    expect(Date.parse(a.endedAt)).toBeLessThanOrEqual(firmTime(world, d, "17:30"));
                    expect(seconds(a)).toBeGreaterThanOrEqual(6 * 60);
                    expect(seconds(a)).toBeLessThanOrEqual(90 * 60);
                    if (i) expect(Date.parse(a.startedAt)).toBeGreaterThanOrEqual(Date.parse(sorted[i - 1].endedAt));
                }
                expect(on(world, w, day)).toHaveLength(world.today.length);
                for (const h of world.history) expect(on(world, w, firmWorkingDay(day, h.back))).toHaveLength(world.history.filter((x) => x.back === h.back).length);
            }
        });

        it("leaves matched work ready for the normal review and approve flow", () => {
            const w = firmWorkspace(world, DAY, LOGO);
            const pending = w.activities.filter((a) => a.disposition === "pending" && a.matter);
            expect(pending.length).toBeGreaterThan(0);
            expect(inboxOf(w.activities)).toBeTruthy();
            // A review row is a matter's day: the sittings of one matter are approved together.
            const rows = [...new Set(pending.map((a) => a.projectID))].map((id) => pending.filter((a) => a.projectID === id).map((a) => a.id));
            const report = approveRows(w, rows, firmTime(world, DAY, "23:59"));
            expect(report.skipped).toEqual([]);
            expect(pending.every((a) => a.disposition === "kept")).toBe(true);
            expect(() => validate(w)).not.toThrow();
        });
    });

    it("keeps firm wall time and weekday history on either side of daylight saving", () => {
        const world = yourfirm as FirmWorld;
        expect(firmDay(world, Date.parse("2026-12-05T03:00:00Z"))).toBe("2026-12-04");
        expect(firmWorkingDay("2026-12-04", 1)).toBe("2026-12-03");
        expect(firmWorkingDay("2026-12-07", 1)).toBe("2026-12-04");
        // The seeded day is the launch day in the firm's zone; a weekend falls back to the Friday before.
        expect(firmSeedDay(world, Date.parse("2026-12-10T02:00:00Z"))).toBe("2026-12-09");
        expect(firmSeedDay(world, Date.parse("2026-12-12T20:00:00Z"))).toBe("2026-12-11");
        expect(firmSeedDay(world, Date.parse("2026-12-13T20:00:00Z"))).toBe("2026-12-11");
        expect(firmSeedDay(world, Date.parse("2026-12-14T20:00:00Z"))).toBe("2026-12-14");
        expect(new Date(firmTime(world, "2026-07-01", "08:00")).toISOString()).toBe("2026-07-01T15:00:00.000Z");
        expect(new Date(firmTime(world, "2026-12-04", "08:00")).toISOString()).toBe("2026-12-04T16:00:00.000Z");
        expect(new Date(firmTime({ ...world, zone: "UTC" }, "2026-12-04", "08:00")).toISOString()).toBe("2026-12-04T08:00:00.000Z");
    });
});

describe("Your Firm LLP", () => {
    const world = yourfirm as FirmWorld;
    const w = firmWorkspace(world, DAY, LOGO);
    const today = on(world, w, DAY);
    const byNumber = (number: string) => today.filter((a) => a.projectID === w.projects.find((p) => p.matterNumber === number)!.id);

    it("is Jordan Avery's day of six to eight hours, mostly e-mail", () => {
        expect(w.profile).toMatchObject({ name: "Jordan Avery", title: "Partner, Trademark Prosecution", timekeeper: "JA" });
        expect(w.sync?.targets[0].accountEmail).toBe("yourfirm@lawdie.ai");
        expect(hours(today)).toBeGreaterThanOrEqual(6);
        expect(hours(today)).toBeLessThanOrEqual(8);
        const mail = today.filter((a) => a.app === FIRM_DEMO_APPS.outlook.app);
        expect(hours(mail) / hours(today)).toBeGreaterThan(0.6);
        expect(mail.length / today.length).toBeGreaterThanOrEqual(0.75);
        expect(today.filter((a) => !a.matter)).toHaveLength(2);
    });

    it("lines up with the report-letter demo: the docket e-mails by subject, Jordan's two letters, the unassigned docket", () => {
        const titles = today.map((a) => a.title);
        for (const subject of ["USPTO email received 12.7.26 (4127.003)", "USPTO email received 12.8.26 (4127.005)", "USPTO email received 12.8.26 (6018.002)"]) expect(titles).toContain(subject);
        for (const number of ["4127.003", "4127.005"]) expect(byNumber(number).some((a) => a.app === FIRM_DEMO_APPS.word.app && /Registration report letter/.test(a.title!))).toBe(true);
        expect(w.projects.filter((p) => ["4127.003", "4127.005"].includes(p.matterNumber!)).every((p) => p.client === "Larkspur Kitchen Goods, Inc.")).toBe(true);
        const larkspur = hours(byNumber("4127.003")) + hours(byNumber("4127.005"));
        expect(larkspur).toBeGreaterThan(2);
        expect(byNumber("6018.002")).toHaveLength(1);
        expect(hours(byNumber("6018.002"))).toBeLessThanOrEqual(0.3);
        expect(byNumber("6018.002")[0].description).toMatch(/no responsible attorney is assigned/);
    });

    it("leaves Priya Raman's FERNLINE matter to her: one brief internal e-mail, nothing kept", () => {
        const fernline = byNumber("5230.001");
        expect(fernline).toHaveLength(1);
        expect(hours(fernline)).toBeLessThanOrEqual(0.1);
        expect(fernline[0].app).toBe(FIRM_DEMO_APPS.outlook.app);
        expect(fernline[0].disposition).toBe("pending");
        expect(w.entries.some((e) => e.projectID === fernline[0].projectID)).toBe(false);
    });
    it("carry each client's billing rules, so a matter's invoice is made under its client's rulebook", () => {
        for (const world of WORLDS.filter((x) => x.rulebooks?.length)) {
            const w = firmWorkspace(world, DAY, LOGO, "/demo/Invoices");
            validate(w);
            expect(w.billing?.folder).toBe("/demo/Invoices");
            expect(rulebooksOf(w).map((b) => b.client)).toEqual(world.rulebooks!.map((b) => b.client));
            for (const b of rulebooksOf(w)) {
                expect(b.rules.length).toBe(world.rulebooks!.find((x) => x.client === b.client)!.rules.length);
                // A rulebook that changes nothing on its client's kept time shows nothing in the demo.
                const matters = w.projects.filter((p) => p.client === b.client);
                const changed = matters.some((p) => { const bill = applyRules(w, null, b.key, { projectID: p.id }); return bill.lines.length > 0 && bill.totals.fees < bill.standard; });
                expect(changed, `${b.client}'s rules change no kept time`).toBe(true);
            }
        }
        expect(() => parseFirmWorld(JSON.stringify({ ...structuredClone(yourfirm), rulebooks: [{ client: "Nobody LLC", rules: [] }] }))).toThrow(/no matter's client/);
    });
});

describe("Crandon Law", () => {
    const world = crandon as FirmWorld;
    const w = firmWorkspace(world, DAY, LOGO);
    const kept = w.entries.filter((e) => firmDay(world, Date.parse(e.startedAt)) === DAY);
    const number = (e: { projectID: string | null }) => w.projects.find((p) => p.id === e.projectID)!.matterNumber!;
    const total = (list: typeof kept) => Math.round(list.reduce((sum, e) => sum + entryHours(e), 0) * 10) / 10;

    it("is Daniel Whitcombe's day on the three deal matters, weighted to the Helios Series B", () => {
        expect(w.profile).toMatchObject({ name: "Daniel Whitcombe", title: "Managing Attorney", timekeeper: "DW", rate: 725 });
        expect(w.projects.map((p) => [p.matterNumber, p.client])).toEqual([["1187.004", "Helios BioCompute, Inc."], ["1203.002", "Vektor Cloud Systems, Inc."], ["1096.006", "Redwood Catalyst Partners, LLC"]]);
        expect(kept).toHaveLength(11);
        expect(total(kept)).toBe(7);
        expect(total(kept.filter((e) => number(e) === "1187.004"))).toBe(5.1);
        expect(total(kept.filter((e) => number(e) === "1203.002"))).toBe(1.4);
        expect(total(kept.filter((e) => number(e) === "1096.006"))).toBe(0.5);
        // Hours are tenths, at Daniel's rate, and every narrative is a sentence of its own.
        for (const e of kept) { expect(Math.round(entryHours(e) * 10)).toBeCloseTo(entryHours(e) * 10, 6); expect(e.hourlyRate).toBe(725); expect(e.description).toMatch(/^[A-Z].{60,}\.$/); }
        expect(new Set(kept.map((e) => e.description)).size).toBe(kept.length);
        // One Redwood call waits in review, and the day comes to 7.4 hours with it.
        const waiting = w.activities.filter((a) => a.disposition === "pending" && a.matter);
        expect(waiting.map((a) => a.title)).toEqual(["Owen Castellanos (Redwood Catalyst) | Microsoft Teams"]);
        expect(seconds(waiting[0])).toBe(24 * 60);
    });

    it("rests every entry on the activity behind it: e-mail, documents, calls and a web page, in order", () => {
        for (const e of kept) {
            expect(e.sources?.length).toBe(e.activityIDs?.length ?? 1);
            expect(e.work?.map((x) => x.startedAt)).toEqual([...(e.work ?? [])].map((x) => x.startedAt).sort());
            expect(e.parts?.[0].text).toBe(e.description);
        }
        const by = (key: string) => kept.find((e) => e.id === `crandon-entry-${DAY}-${key}`)!;
        expect(by("spa").sources?.map((s) => [s.kind, s.label])).toEqual([["document", "2026-12-08 Helios - Series B SPA - v3 Northstar comments.docx"], ["document", "2026-12-09 Helios - Series B SPA - v3 Northstar comments - Redline vs v2.pdf"]]);
        expect(w.evidence?.[by("spa").activityID!]).toMatchObject({ kind: "document", path: "/Crandon Law/Clients/Helios BioCompute/1187.004 Series B Financing/01 Incoming/2026-12-08 Helios - Series B SPA - v3 Northstar comments.docx" });
        expect(by("cfo-call").sources?.map((s) => s.kind)).toEqual(["page", "window"]);
        expect(by("cfo-call").work?.map((x) => x.app)).toEqual(["Google Chrome", "Microsoft Teams"]);
        expect(by("cfo-call").sourceRefs).toHaveLength(1);
        expect(by("drop").sources?.[0].kind).toBe("email");
        expect(by("side-letters").work?.map((x) => x.app)).toEqual(["Microsoft Outlook", "Microsoft Excel"]);
        expect(JSON.stringify(world)).toMatch(/Gregory Sato of Calloway Brandt LLP/);
        expect(JSON.stringify(world)).not.toMatch(/back office|invoice|litigation/i);
    });

    it("has the day's kept entries ready for Clio, each on its matter number, and nothing else", () => {
        expect(clioReady(w, kept)).toHaveLength(11);
        const request = clioWriteRequest(w, kept.map((e) => e.id), world.marker);
        expect(request.marker).toBe("crandon-law-demo");
        expect(new Set(request.entries.map((e) => e.matter))).toEqual(new Set(["1187.004", "1203.002", "1096.006"]));
        expect(request.entries.every((e) => e.date === DAY && e.rate === 725 && /^[A-Za-z0-9._-]{1,80}$/.test(e.key))).toBe(true);
        expect(request.entries.reduce((sum, e) => sum + e.hours, 0)).toBeCloseTo(7, 6);
        expect(w.entries.every((e) => clioCheck(w, e) === null)).toBe(true);
    });
});
