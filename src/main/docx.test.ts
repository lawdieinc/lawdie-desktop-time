import { describe, expect, it } from "vitest";
import { applyRules, uiRows } from "@shared/applyRules";
import { invoiceHtml, invoiceRows, timeSheetHtml } from "@shared/invoiceHtml";
import { emptyWorkspace, setBilling } from "@shared/model";
import { manattDay } from "../shared/__fixtures__/manattDay";
import { docxRows, timeSheetDocx } from "./docx";
import { unzip } from "./xlsx";

const day = "2026-10-26";
const pick = (r: { entryId: string; part: number | null; hours: number; rate: number; amount: number; noCharge: boolean; narrative: string }) =>
    ({ entryId: r.entryId, part: r.part, hours: r.hours, rate: r.rate, amount: r.amount, noCharge: r.noCharge, narrative: r.narrative });
/** The text a Word XML part reads as, tags taken out. */
const words = (xml: string): string => xml.replace(/<w:p[ >]/g, "\n$&").replace(/<[^>]+>/g, "").replace(/&quot;/g, '"').replace(/&amp;/g, "&");

describe("one applied bill behind every view", () => {
    for (const [mode, fees] of [["generic", 5616.5], ["northlake", 4730], ["kestrel", 4577]] as const) {
        it(`${mode}: the Time page, the invoice and the DOCX print the same lines, ${fees.toFixed(2)} in all`, () => {
            const bill = applyRules(manattDay(), day, mode);
            expect(bill.totals.fees).toBe(fees);
            const ui = uiRows(bill).map(pick);
            expect(invoiceRows(bill).map(pick)).toEqual(ui);
            expect(docxRows(bill).map(pick)).toEqual(ui);
        });
    }

    it("says whose rules were applied: the matter's own client's, or another client's for comparison, billed to Northlake either way", () => {
        const w = manattDay();
        const at = new Date(`${day}T12:00:00`);
        const northlake = invoiceHtml(w, w.invoice!, null, at, applyRules(w, day, "northlake"));
        expect(northlake).toContain("<br />Northlake Behavioral Health billing rules applied</p>");
        const kestrel = invoiceHtml(w, w.invoice!, null, at, applyRules(w, day, "kestrel"));
        expect(kestrel).toContain("<br />Kestrel Valley Health rules applied to this matter for comparison.</p>");
        expect(kestrel).toMatch(/<p class="label">Bill to<\/p><p>Northlake Behavioral Health, Inc\.<\/p>/);
        expect(timeSheetHtml(w, w.invoice!, null, applyRules(w, day, "kestrel"))).toContain("Kestrel Valley Health rules applied to this matter for comparison.");
        expect(timeSheetHtml(w, w.invoice!, null, applyRules(w, day, "generic"))).toContain("Generic: standard rates, no client rules applied");
    });

    it("prints the seed's remittance lines and contact, and placeholders without them", () => {
        const w = manattDay();
        const terms = { ...w.invoice!, remit: ["Check: Lockbox 1", "Wire: Bank 2", "ACH: Bank 3"], contact: "Questions: billing desk" };
        const html = invoiceHtml(w, terms, null, new Date(`${day}T12:00:00`), applyRules(w, day, "northlake"));
        expect(html).toContain("<strong>Remittance</strong><br />Check: Lockbox 1<br />Wire: Bank 2<br />ACH: Bank 3</div>");
        expect(html).toContain("<br />Questions: billing desk</p>");
        const bare = invoiceHtml(w, { ...w.invoice!, remit: null, contact: null }, null, new Date(`${day}T12:00:00`), applyRules(w, day, "northlake"));
        expect(bare).toContain("<strong>Remittance</strong><br />Please reference invoice 712418 with your payment.<br />Check: [lockbox address]");
    });

    it("bills each split task under its own code: the Northlake invoice lines in order", () => {
        const rows = invoiceRows(applyRules(manattDay(), day, "northlake"));
        expect(rows.map((r) => [r.narrative.split(" ").slice(0, 3).join(" "), r.hours, r.noCharge])).toEqual([
            ["C300 Teams conference", 0.6, false],
            ["C300 Review and", 1.7, false],
            ["C300 Conference with", 0.3, true],
            ["C200 Research telehealth", 0.7, false],
            ["C300 Review and", 0.9, false],
            ["C300 Review Northlake", 0.5, false],
        ]);
        expect(rows[4].narrative).toMatch(/^C300 Review and revise six-state licensure and prescribing matrix/);
        expect(rows[5].narrative).toMatch(/^C300 Review Northlake 42 CFR Part 2/);
    });

    it("keeps the block-billed entry on one Kestrel line under its own activity code, A102", () => {
        const rows = invoiceRows(applyRules(manattDay(), day, "kestrel")).filter((r) => /Research telehealth/.test(r.narrative));
        expect(rows).toHaveLength(1);
        expect(rows[0].narrative).toBe("A102 Research telehealth licensure and prescribing rules for New York, California, Texas and Florida (0.7); review and revise six-state licensure and prescribing matrix for the MAT program (0.9).");
    });

    it("the invoice shows the total due on page 1, beside the invoice number", () => {
        const w = manattDay();
        const html = invoiceHtml(w, w.invoice!, null, new Date(`${day}T12:00:00`), applyRules(w, day, "northlake"));
        expect(html).toMatch(/<tr class="due-row"><td>Total due<\/td><td>\$4,730\.00<\/td><\/tr>/);
        expect(html.indexOf("due-row")).toBeLessThan(html.indexOf("Fee detail"));
    });
});

describe("the DOCX time sheet under Northlake's rules", async () => {
    const w = manattDay();
    const buf = await timeSheetDocx(w, w.invoice!, null, new Date(`${day}T22:00:00Z`), applyRules(w, day, "northlake"));
    const files = unzip(buf);
    const doc = files.get("word/document.xml")!.toString("utf8");
    const comments = words(files.get("word/comments.xml")!.toString("utf8"));

    it("is marked up as tracked changes by Lawdie, with a comment on each changed cell", () => {
        expect(doc).toMatch(/<w:ins [^>]*w:author="Lawdie"/);
        expect(doc).toMatch(/<w:del [^>]*w:author="Lawdie"/);
        expect(comments).toContain("NBH-3 Northlake OCG §3.1: Rate $1,195.00 changed to $1,075.00.");
    });

    it("keeps the internal conference at 0.3 h at no charge, and cites only the rule that took the charge off", () => {
        expect(doc).not.toMatch(/>0\.0</);
        const nc = comments.split("\n").find((l) => l.includes("changed to no charge"))!;
        expect(nc).toMatch(/^NBH-2 Northlake OCG §5\.1: Amount \$358\.50 changed to no charge\.$/);
    });

    it("names Northlake's own rules under the title", () => {
        expect(words(doc)).toContain("Northlake Behavioral Health billing rules applied as tracked changes by Lawdie.");
    });

    it("says the split in a readable sentence", () => {
        expect(comments).toMatch(/Split into 2 lines, one per task: 0\.7 h “C200 Research telehealth licensure [^”]+Florida\.” and 0\.9 h “C300 Review and revise six-state licensure[^”]+\.”/);
        expect(comments).not.toMatch(/Florida\. and/);
    });

    it("comments on each split row with that task's own code: C200 on the research row, C300 on the matrix row", () => {
        const lines = comments.split("\n");
        expect(lines.find((l) => l.includes("Split into 2 lines"))).toMatch(/^NBH-11 Northlake OCG §4\.4; NBH-1 Northlake OCG §4\.2: C200 added in front\. Split into/);
        expect(lines).toContain("NBH-11 Northlake OCG §4.4; NBH-1 Northlake OCG §4.2: C300 added in front. Task 2 of 2 from the split entry, with its own captured time: 0.9 h.");
        expect(comments).not.toMatch(/C200 added in front\. C300 added in front/);
    });
});

describe("the DOCX time sheet under Kestrel's rules on a Northlake matter", async () => {
    const w = manattDay();
    const buf = await timeSheetDocx(w, w.invoice!, null, new Date(`${day}T22:00:00Z`), applyRules(w, day, "kestrel"));
    const doc = words(unzip(buf).get("word/document.xml")!.toString("utf8"));

    it("says the rules are applied for comparison", () => {
        expect(doc).toContain("Kestrel Valley Health rules applied to this matter for comparison, as tracked changes by Lawdie.");
    });
});

describe("time sheets spanning multiple months", () => {
    it("prints the full inclusive date span in both HTML and DOCX, while a single day prints once", async () => {
        const w = manattDay();
        const single = applyRules(w, day, "generic");
        expect(timeSheetHtml(w, w.invoice!, null, single)).toContain(" · 10/26/2026<br />");

        const multi = emptyWorkspace();
        setBilling(multi, { firm: { name: "Lawdie LLP", address: ["100 Main St"] }, timekeeper: { name: "R. Delacroix", title: "Partner" } });
        multi.projects.push({ id: "p1", name: "Matter p1", client: "Acme Inc.", color: "#000", hourlyRate: 500, archived: false });
        multi.entries.push(
            { id: "e1", description: "October research", projectID: "p1", startedAt: "2026-10-05T14:00:00.000Z", endedAt: "2026-10-05T15:00:00.000Z", billable: true, hourlyRate: 500, source: "desktop", activityID: null },
            { id: "e2", description: "November drafting", projectID: "p1", startedAt: "2026-11-02T14:00:00.000Z", endedAt: "2026-11-02T16:00:00.000Z", billable: true, hourlyRate: 500, source: "desktop", activityID: null },
        );
        const bill = applyRules(multi, null, "generic", { projectID: "p1", from: null, to: null });
        const terms = { ...w.invoice!, firm: { name: "Lawdie LLP", address: ["100 Main St"] }, matter: "Matter p1", matterName: "Matter p1", through: "November 2, 2026" };
        expect(timeSheetHtml(multi, terms, null, bill)).toContain(" · 10/5/2026 to 11/2/2026<br />");
        const buf = await timeSheetDocx(multi, terms, null, new Date("2026-11-03T12:00:00Z"), bill);
        const doc = words(unzip(buf).get("word/document.xml")!.toString("utf8"));
        expect(doc).toContain("10/5/2026 to 11/2/2026 · Generic: standard rates, no client rules applied.");
    });
});
