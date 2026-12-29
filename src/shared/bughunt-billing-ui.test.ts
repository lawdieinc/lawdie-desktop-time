/* Scratch proofs for the billing-screens bug hunt. Each test asserts the correct behavior and fails today. */
import { describe, expect, it } from "vitest";
import { editEntry, emptyWorkspace, nextInvoiceNumber, setBilling, validate, type Project, type TimeEntry, type Workspace } from "./model";

const project = (id: string, extra: Partial<Project> = {}): Project => ({ id, name: `Matter ${id}`, client: "Acme Inc.", color: "#000", hourlyRate: 500, archived: false, ...extra });
const entry = (id: string, projectID: string | null, day: string, rate = 500): TimeEntry => ({
    id, description: `Draft motion ${id}`, projectID, startedAt: `${day}T14:00:00.000Z`, endedAt: `${day}T15:00:00.000Z`,
    billable: true, hourlyRate: rate, source: "desktop", activityID: null, hours: 1,
} as TimeEntry);

function firm(): Workspace {
    const w = emptyWorkspace();
    w.billing = { firm: { name: "Firm LLP", address: ["1 Main St"] }, timekeeper: { name: "Rosa", title: "Partner" }, invoicePrefix: "2026-", nextInvoice: 12 };
    w.projects.push(project("a"));
    return w;
}

describe("billing screens hunt", () => {
    it("Settings → Billing saved with the Next number box emptied keeps the invoice counter", () => {
        const w = firm();
        // BillingSettings sends `nextInvoice: Number(next)`; an emptied box is Number("") === 0.
        setBilling(w, { firm: { name: "Firm LLP", address: ["1 Main St"] }, timekeeper: { name: "Rosa", title: "Partner" }, terms: "Net 30", remit: [], contact: "", invoicePrefix: "2026-", nextInvoice: 0 });
        expect(nextInvoiceNumber(w)).toBe("2026-012");
    });

    it("Settings → Billing saved with a fractional Next number keeps the invoice counter", () => {
        const w = firm();
        setBilling(w, { firm: { name: "Firm LLP", address: ["1 Main St"] }, timekeeper: { name: "Rosa", title: "Partner" }, terms: "Net 30", remit: [], contact: "", invoicePrefix: "2026-", nextInvoice: 12.5 });
        expect(nextInvoiceNumber(w)).toBe("2026-012");
    });

    it("an entry kept on no matter at $0, then given a matter in its Edit sheet, bills at that matter's rate", () => {
        const w = firm();
        w.entries.push(entry("e1", null, "2026-12-02", 0));
        validate(w);
        // "Assign and edit" / Edit on a "No matter yet" entry: the person picks matter a ($500/h).
        const next = editEntry(w, "e1", { projectID: "a" }, Date.parse("2026-12-03T00:00:00Z"));
        expect(next.hourlyRate).toBe(500);
    });
});
