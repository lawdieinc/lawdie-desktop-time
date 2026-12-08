import { describe, expect, it } from "vitest";
import { draftRequest, hasUsefulContext, inboxOf, matterRequest, readable, toReview } from "./matters";
import { MANUAL_APP, MANUAL_OWNER_ID, emptyWorkspace, type Activity } from "./model";
import { summaryRequest } from "./summaries";

const EPOCH = 1_780_000_000_000;
const iso = (s: number) => new Date(EPOCH + s * 1000).toISOString();
let seq = 0;
const act = (over: Partial<Activity> = {}): Activity => ({
    id: `act-${++seq}`,
    app: "Finder",
    ownerID: "com.apple.finder",
    title: null,
    startedAt: iso(seq * 1000),
    endedAt: iso(seq * 1000 + 300),
    endedBy: "switched",
    disposition: "pending",
    ...over,
});

describe("suppressing contextless entries without screenshots", () => {
    it("hides entries >= 60s lacking both a screenshot and useful context from To review and AI requests", () => {
        const w = emptyWorkspace();
        w.preferences.captureScreenshots = true;
        w.activities = [
            act({ id: "finder-null", app: "Finder", ownerID: "com.apple.finder", title: null }),
            act({ id: "finder-desktop", app: "Finder", ownerID: "com.apple.finder", title: "Desktop" }),
            act({ id: "outlook-rem", app: "Microsoft Outlook", ownerID: "com.microsoft.Outlook", title: "Reminders" }),
            act({ id: "outlook-rem-app", app: "Microsoft Outlook", ownerID: "com.microsoft.Outlook", title: "Reminders - Microsoft Outlook" }),
            act({ id: "word-untitled", app: "Microsoft Word", ownerID: "com.microsoft.Word", title: "Untitled" }),
            act({ id: "compose-blank", app: "Microsoft Outlook", ownerID: "com.microsoft.Outlook", title: "New Message", triggers: ["composed"] }),
            act({ id: "ai-empty-matter", app: "Preview", ownerID: "com.apple.Preview", title: null, matter: "Acme", matterBy: "ai" }),
        ];

        for (const a of w.activities) {
            expect(readable(a)).toBe(false);
            expect(hasUsefulContext(a)).toBe(false);
        }

        const inbox = inboxOf(w.activities);
        expect(inbox.groups).toEqual([]);
        expect(inbox.stretches).toEqual([]);
        expect(inbox.suppressed.map((s) => s.activityIDs).flat().sort()).toEqual([
            "ai-empty-matter",
            "compose-blank",
            "finder-desktop",
            "finder-null",
            "outlook-rem",
            "outlook-rem-app",
            "word-untitled",
        ]);
        expect(toReview(w.activities)).toBe(0);
        expect(matterRequest(w)).toBeNull();
        expect(summaryRequest(w)).toBeNull();
        expect(draftRequest(w)).toBeNull();
    });

    it("keeps entries visible when they have a screenshot or any useful context", () => {
        const w = emptyWorkspace();
        w.preferences.captureScreenshots = true;
        const shotOnly = act({ id: "shot-only", app: "Microsoft Outlook", ownerID: "com.microsoft.Outlook", title: "Reminders", screenshots: ["a-1780000001000.jpg"] });
        const withTitle = act({ id: "with-title", app: "Microsoft Word", ownerID: "com.microsoft.Word", title: "Lease v3.docx" });
        const withExcerpt = act({ id: "with-excerpt", app: "Microsoft Excel", ownerID: "com.microsoft.Excel", title: null, document: { name: "Sheet", path: null, excerpt: "Damages: $50,000" } });
        const withPath = act({ id: "with-path", app: "Microsoft Word", ownerID: "com.microsoft.Word", title: null, document: { name: "Untitled", path: "/Users/a/Client/Memo.docx", excerpt: null } });
        const withScreenText = act({ id: "with-text", app: "Adobe Acrobat", ownerID: "com.adobe.Acrobat", title: null, screenText: "Indemnity Clause 9.2" });
        const withSummary = act({ id: "with-summary", app: "Preview", ownerID: "com.apple.Preview", title: null, summary: { text: "Reviewed exhibit A", source: "kiwi" } });
        const withDraft = act({ id: "with-draft", app: "Preview", ownerID: "com.apple.Preview", title: null, draft: { text: "Reviewed closing exhibit", source: "kiwi" } });
        const withDesc = act({ id: "with-desc", app: "Preview", ownerID: "com.apple.Preview", title: null, description: "Reviewed filing" });
        const withUrl = act({ id: "with-url", origin: "browser", sourceKind: "browser", app: "Chrome", ownerID: "import:browser", title: null, url: "https://ecf.nyed.uscourts.gov" });
        const withMeeting = act({ id: "with-meeting", app: "Zoom", ownerID: "us.zoom.xos", title: null, meeting: { id: "m1", subject: "Client check-in", with: ["jane@acme.com"], provider: "google", online: null } });
        const withCall = act({ id: "with-call", app: "RingCentral", ownerID: "com.ringcentral.glip", title: null });
        const manual = act({ id: "manual", app: MANUAL_APP, ownerID: MANUAL_OWNER_ID, title: null });
        const personMatter = act({ id: "person-matter", app: "Finder", ownerID: "com.apple.finder", title: null, matter: "Acme", matterBy: "person" });
        const merged = act({ id: "merged", app: "Finder", ownerID: "com.apple.finder", title: null, matter: "Acme", mergeKey: "e-1" });

        w.activities = [shotOnly, withTitle, withExcerpt, withPath, withScreenText, withSummary, withDraft, withDesc, withUrl, withMeeting, withCall, manual, personMatter, merged];
        for (const a of w.activities) expect(hasUsefulContext(a)).toBe(true);

        const inbox = inboxOf(w.activities);
        expect(inbox.suppressed).toEqual([]);
        expect(toReview(w.activities)).toBe(inbox.groups.length + inbox.stretches.length);
        expect(inbox.groups.some((g) => g.activityIDs.includes("person-matter"))).toBe(true);
        expect(inbox.groups.some((g) => g.activityIDs.includes("merged"))).toBe(true);
        // A sitting with a screenshot but a generic/null title is still eligible for summaryRequest.
        expect(summaryRequest(w)?.ids).toContain("shot-only");
    });

    it("keeps an entire matter group visible when at least one sitting in the group has useful context", () => {
        const w = emptyWorkspace();
        w.activities = [
            act({ id: "m-good", app: "Microsoft Word", ownerID: "com.microsoft.Word", title: "Petition.docx", matter: "Northlake", matterBy: "ai" }),
            act({ id: "m-blank", app: "Microsoft Outlook", ownerID: "com.microsoft.Outlook", title: "Reminders", matter: "Northlake", matterBy: "ai" }),
        ];
        const inbox = inboxOf(w.activities);
        expect(inbox.groups).toHaveLength(1);
        expect(inbox.groups[0].activityIDs).toEqual(["m-good", "m-blank"]);
        expect(inbox.suppressed).toEqual([]);
    });

    it("routes sub-minute contextless hops to short (brief touches) rather than suppressed", () => {
        const w = emptyWorkspace();
        w.activities = [
            act({ id: "hop", app: "Finder", ownerID: "com.apple.finder", title: "Desktop", startedAt: iso(0), endedAt: iso(25) }),
        ];
        const inbox = inboxOf(w.activities);
        expect(inbox.groups).toEqual([]);
        expect(inbox.stretches).toEqual([]);
        expect(inbox.suppressed).toEqual([]);
        expect(inbox.short.map((s) => s.id)).toEqual(["hop"]);
    });
});
