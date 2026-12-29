/* Scratch proofs for the billing bug hunt. Each test asserts the correct behavior and fails today. */
import { describe, expect, it } from "vitest";
import { emptyWorkspace, issueInvoice, validate, type Project, type TimeEntry, type Workspace } from "./model";
import { applyRules } from "./applyRules";
import { invoiceHtml } from "./invoiceHtml";
import { termsFor } from "./invoice";
import { entriesCsv } from "./export";
import { typedRows } from "./importMatch";
import { checkEntry, type RuleSet } from "./rules";

const project = (id: string, extra: Partial<Project> = {}): Project => ({ id, name: `Matter ${id}`, client: "Acme Inc.", color: "#000", hourlyRate: 500, archived: false, ...extra });
const entry = (id: string, projectID: string, day: string, hours = 1, rate = 500): TimeEntry => ({
    id, description: `Work on ${id}`, projectID, startedAt: `${day}T14:00:00.000Z`, endedAt: `${day}T${String(14 + hours).padStart(2, "0")}:00:00.000Z`,
    billable: true, hourlyRate: rate, source: "desktop", activityID: null, createdAt: `${day}T15:00:00.000Z`, updatedAt: `${day}T15:00:00.000Z`, synced: false,
} as TimeEntry);

function firm(): Workspace {
    const w = emptyWorkspace();
    w.billing = { firm: { name: "Firm LLP", address: ["1 Main St"] }, timekeeper: { name: "Rosa", title: "Partner" }, nextInvoice: 1 };
    w.projects.push(project("a"));
    return w;
}

describe("billing hunt", () => {
    it("the invoice's timekeeper summary agrees with its lines when they bill at different rates", () => {
        const w = firm();
        // The matter's rate went from $400 to $500 mid-month; each entry froze its own rate.
        w.entries.push(entry("e1", "a", "2026-12-02", 1, 400), entry("e2", "a", "2026-12-10", 1, 500));
        const bill = applyRules(w, null, "generic", { projectID: "a", from: "2026-12-01", to: "2026-12-31" });
        const html = invoiceHtml(w, termsFor(w, w.projects[0], "2026-12-31", "001"), null, new Date("2026-12-31T12:00:00"), bill);
        const summary = html.slice(html.indexOf("Timekeeper summary"), html.indexOf('class="due"'));
        // 2.0 h for $900.00 cannot be printed against a single $400.00 rate.
        expect(summary).toContain("$500.00");
    });

    it("the CSV export gives the hours the entry was kept with, not the raw captured time", () => {
        const w = firm();
        // A 4-minute sitting the person billed as 1.5 h in the Keep sheet (hoursSet).
        w.entries.push({ ...entry("e1", "a", "2026-12-02"), endedAt: "2026-12-02T14:04:00.000Z", hours: 1.5 });
        const row = entriesCsv(w).trimEnd().split("\r\n")[1];
        expect(row.split(",")[2]).toBe("1.50");
    });

    it("an export with a Matter Description column still reads the narrative column", () => {
        const table = [["Date", "Matter", "Matter Description", "Timekeeper", "Hours", "Narrative"],
            ["12/02/2026", "104882-0001", "Acme v. Beta", "RD", "1.5", "Draft motion to compel production"]];
        const [row] = typedRows(table, 2026);
        expect(row.description).toBe("Draft motion to compel production");
    });

    it("a UTBMS export with Task Code / Activity Code columns before the narrative still reads the narrative", () => {
        const table = [["Date", "Matter", "Timekeeper", "Hours", "Task Code", "Activity Code", "Narrative"],
            ["12/02/2026", "104882-0001", "RD", "1.5", "L120", "A104", "Review production from Beta"]];
        const [row] = typedRows(table, 2026);
        expect(row.description).toBe("Review production from Beta");
    });

    it("a sheet of late-December time imported in early January reads as last December", () => {
        // index.ts passes the current year: a file of 12/29 and 12/30 imported on Jan 4, 2027.
        const table = [["Date", "Hours", "Description"], ["12/29", "1.0", "Review lease"], ["Dec 30", "0.5", "Call with landlord"]];
        const rows = typedRows(table, 2027, "2027-01-04");
        expect(rows.map((r) => r.date)).toEqual(["2026-12-29", "2026-12-30"]);
        expect(typedRows([["Date", "Hours", "Description"], ["1/2", "1.0", "Review lease"]], 2027, "2027-01-04")[0].date).toBe("2027-01-02");
    });

    it("a typed entry whose narrative begins with 'Total' is not dropped as a total row", () => {
        const table = [["Date", "Hours", "Description"], ["12/02/2026", "1.2", "Total loss analysis for expert report"], ["12/02/2026", "0.3", "Call with adjuster"], ["", "1.5", "Total"]];
        const rows = typedRows(table, 2026);
        expect(rows.map((r) => r.description)).toEqual(["Total loss analysis for expert report", "Call with adjuster"]);
    });

    it("a quarter-hour increment rule offers the quarter hours it applies and says quarter hours", () => {
        const book: RuleSet = { client: "Acme", clientId: "acme", matter: null, guidelines: "OCG", version: "1", exportedAt: "",
            rules: [{ id: "INC", clause: "§1", title: "Quarter hours", text: "Bill in quarter hours.", check: "time_increment", params: { incr: 0.25 }, source: "guidelines", sourceRef: null, approvedAt: null, atEntry: true }] };
        const [f] = checkEntry({ description: "Review lease", hours: 0.6, billable: true, hourlyRate: 500, day: "2026-12-02" }, { book, ctx: null, profile: null });
        expect(f.fixes[0].change.hours).toBe(0.75);
        expect(f.fixes[0].label).toBe("Bill 0.75 h");
        expect(f.message).not.toMatch(/tenths/);
    });
});
