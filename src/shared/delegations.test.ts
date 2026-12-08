import { describe, expect, it } from "vitest";
import {
    applyDelegations,
    defaultDelegationDescription,
    dismissDelegation,
    ensureDelegations,
    keepDelegation,
    linkPreliminaryWork,
    parseDelegations,
} from "./delegations";
import { PERSONAL, deleteEntry, emptyWorkspace, validate, type Activity } from "./model";

const EPOCH = 1_780_000_000_000;
const at = (s: number) => EPOCH + s * 1000;
const iso = (s: number) => new Date(at(s)).toISOString();

const act = (id: string, startSec: number, endSec: number, over: Partial<Activity> = {}): Activity => ({
    id,
    app: "Microsoft Word",
    ownerID: "com.microsoft.Word",
    title: "Brazil Name Change.docx",
    startedAt: iso(startSec),
    endedAt: iso(endSec),
    endedBy: "switched",
    disposition: "pending",
    ...over,
});

const rawPayload = (sentSec = 3600, instrSec = 1800) => ({
    chains: [{
        id: "chain-1",
        conversation_id: "conv-1",
        sent_at: iso(sentSec),
        delegate: { name: "Renee", email: "renee@firm.com" },
        recipients: [{ name: "Brazil Counsel", email: "ip@brazilfirm.com.br" }],
        subject: "Brazil renewal 1414.293 - Name change",
        preview: "Please proceed with the renewal and record the name change.",
        instruction: {
            id: "instr-1",
            sent_at: iso(instrSec),
            subject: "Brazil renewal 1414.293 - Name change",
            preview: "Renee, please send this name change document to foreign associate.",
        },
        web_link: "https://outlook.office.com/mail/id/chain-1",
    }],
    mailbox: { provider: "microsoft", status: "ok", email: "adam@firm.com" },
});

describe("delegated email chaining", () => {
    it("parses Kiwi payload and links earlier preliminary work without read-only mail or later work", () => {
        const parsed = parseDelegations(rawPayload(3600, 1800));
        expect(parsed.chains).toHaveLength(1);
        expect(parsed.mailbox).toEqual({ provider: "microsoft", status: "ok", email: "adam@firm.com" });

        const w = emptyWorkspace();
        ensureDelegations(w, at(0));
        w.activities = [
            act("read-mail", 100, 300, { app: "Microsoft Outlook", ownerID: "com.microsoft.Outlook", title: "Brazil renewal 1414.293", mailReadOnly: true }),
            act("word-edit", 1200, 1700, { title: "1414.293 Name Change.docx" }),
            act("instr-compose", 1740, 1800, { app: "Microsoft Outlook", ownerID: "com.microsoft.Outlook", title: "Brazil renewal", triggers: ["composed", "sent"] }),
            act("after-send", 3700, 3900, { title: "1414.293 unrelated later" }),
        ];

        const linked = linkPreliminaryWork(parsed.chains[0], w.activities);
        expect(linked).toEqual(["word-edit", "instr-compose"]);

        expect(applyDelegations(w, parsed, at(3700))).toBe(1);
        expect(w.delegations!.list[0].linkedActivityIDs).toEqual(["word-edit", "instr-compose"]);
        expect(defaultDelegationDescription(w.delegations!.list[0])).toBe("Prepared instructions and correspondence to Brazil Counsel regarding Brazil renewal 1414.293 - Name change");
        expect(() => validate(w)).not.toThrow();
    });

    it("ignores chains from before the feature was enabled and preserves dismissed status", () => {
        const w = emptyWorkspace();
        ensureDelegations(w, at(5000));
        const old = parseDelegations(rawPayload(3600, 1800));
        expect(applyDelegations(w, old, at(5100))).toBe(0);
        expect(w.delegations!.list).toEqual([]);

        const fresh = parseDelegations(rawPayload(6000, 5200));
        expect(applyDelegations(w, fresh, at(6100))).toBe(1);
        expect(dismissDelegation(w, "chain-1")).toBe(true);
        // Re-polling never resurrects a dismissed handoff (e.g. fee payment email).
        expect(applyDelegations(w, fresh, at(6200))).toBe(0);
        expect(w.delegations!.list[0].status).toBe("dismissed");
    });

    it("keeps a delegated chain with linked preliminary work using the attorney's chosen hours (0.5) and attaches email evidence", () => {
        const w = emptyWorkspace();
        ensureDelegations(w, at(0));
        w.activities = [
            act("word-edit", 1200, 1600, { title: "1414.293 Name Change.docx", document: { name: "1414.293 Name Change.docx", path: "/Users/adam/1414.293 Name Change.docx", excerpt: null } }),
        ];
        applyDelegations(w, parseDelegations(rawPayload(3600, 1800)), at(3700));

        const entry = keepDelegation(w, "chain-1", {
            description: "Prepared name change document and corresponded with foreign associate regarding Brazil renewal and recordal.",
            matter: "1414.293",
            hours: 0.5,
            billable: true,
        }, at(4000));

        expect(entry.hours).toBe(0.5);
        expect(w.activities[0].disposition).toBe("kept");
        expect(w.delegations!.list[0].status).toBe("kept");
        expect(w.delegations!.list[0].keptEntryID).toBe(entry.id);
        expect(entry.sources?.map((s) => s.id)).toEqual(["word-edit", "delegation:chain-1", "delegation:chain-1:instruction"]);
        expect(w.evidence?.["delegation:chain-1"]?.subject).toBe("Brazil renewal 1414.293 - Name change");
        expect(entry.reasons?.some((r) => r.includes("Renee"))).toBe(true);
        expect(() => validate(w)).not.toThrow();

        // Deleting the entry reopens both the linked sittings and the delegated prompt.
        deleteEntry(w, entry.id);
        expect(w.activities[0].disposition).toBe("pending");
        expect(w.delegations!.list[0].status).toBe("pending");
        expect(w.delegations!.list[0].keptEntryID).toBeNull();
    });

    it("keeps a delegated chain as a manual entry when no captured sittings matched", () => {
        const w = emptyWorkspace();
        ensureDelegations(w, at(0));
        applyDelegations(w, parseDelegations(rawPayload(3600, 1800)), at(3700));

        const entry = keepDelegation(w, "chain-1", {
            description: "Prepared renewal instructions and correspondence with Brazil counsel.",
            matter: "1414.293",
            hours: 0.5,
            billable: true,
        }, at(4000));

        expect(entry.source).toBe("manual");
        expect(entry.hours).toBe(0.5);
        expect(w.projects.map((p) => p.name)).toEqual(["1414.293"]);
        expect(w.evidence?.["delegation:chain-1"]).toBeDefined();
        expect(() => validate(w)).not.toThrow();
    });

    it("excludes Personal work and unrelated nearby work, keeps only one local day, and refuses reserved matter names", () => {
        const w = emptyWorkspace();
        ensureDelegations(w, at(-200_000));
        w.activities = [
            act("personal", 1740, 1780, { title: "1414.293 Personal chat", matter: PERSONAL, matterBy: "person" }),
            act("unrelated-nearby", 1750, 1790, { title: "DifferentClient_Brief.docx", matter: "Other Client" }),
            act("prev-day", -90_000, -89_000, { title: "1414.293 Name Change.docx" }),
            act("same-day", 1200, 1700, { title: "1414.293 Name Change.docx" }),
        ];

        const parsed = parseDelegations(rawPayload(3600, 1800));
        expect(linkPreliminaryWork(parsed.chains[0], w.activities)).toEqual(["same-day"]);
        applyDelegations(w, parsed, at(3700));
        expect(w.delegations!.list[0].linkedActivityIDs).toEqual(["same-day"]);

        expect(() => keepDelegation(w, "chain-1", { description: "Work", matter: "Personal", hours: 0.5, billable: true }, at(4000))).toThrow(/not a matter/);
        expect(() => keepDelegation(w, "chain-1", { description: "Work", matter: "Non-billable admin", hours: 0.5, billable: false, includeLinked: false }, at(4000))).toThrow(/not a matter/);
        expect(w.projects).toEqual([]);
        expect(w.entries).toEqual([]);
    });
});
