import { describe, expect, it } from "vitest";
import { accountOf, ensureFeed, importFeed, parseFeedPage, type FeedPage, type FeedRow } from "./feed";
import { applyMeetings, ensureMeetings, type Meeting } from "./meetings";
import { deleteEntry, emptyWorkspace, keepStretch, saveEntry, syncRequest, validate, type Activity, type SyncTarget, type Workspace } from "./model";
import { emptyLedger, recordSent, syncPlan } from "./syncPlan";

// Bug-hunt proofs for imported and outgoing time. Each test asserts the CORRECT behaviour and fails today.

const EPOCH = 1_780_000_000_000;
const at = (s: number) => EPOCH + s * 1000;
const iso = (s: number) => new Date(at(s)).toISOString();
const M = 60;
const SERVER = "https://lawdie.co/kiwi-api";
const ACCOUNT = accountOf(SERVER, "user-1");

function connected(): Workspace {
    const w = emptyWorkspace();
    w.preferences.importKiwiTime = true;
    ensureFeed(w, ACCOUNT);
    return w;
}
const row = (over: Partial<FeedRow> = {}): FeedRow => ({ id: "chat-1", kind: "chat", app: "Kiwi", title: "Acme memo", started_at: iso(0), ended_at: iso(600), seconds: 600, kiwi_project_id: null, ...over });
const page = (rows: FeedRow[]): FeedPage => ({ account_id: "user-1", rows, matters: [], next: null });

describe("feed page parsing", () => {
    it("one row that ended a little 'in the future' (this computer's clock 2 minutes behind Kiwi's) does not throw away the whole page", () => {
        const now = at(3600);
        const good = row({ id: "chat-old", started_at: iso(0), ended_at: iso(600), seconds: 600 });
        // Kiwi accepted it: its own filter is ended_at <= now() + 1 minute on Kiwi's clock.
        const fresh = row({ id: "chat-new", started_at: iso(3600 - 60), ended_at: iso(3600 + 120), seconds: 180 });
        let parsed: FeedPage | null = null;
        expect(() => { parsed = parseFeedPage(page([good, fresh]), now); }).not.toThrow();
        expect(parsed!.rows.map((r) => r.id)).toContain("chat-old");
    });
});

describe("calendar rows", () => {
    const SELF = "me@firm.com";
    const calendars = [{ provider: "microsoft" as const, status: "ok" as const, email: SELF }];
    const meeting = (over: Partial<Meeting> = {}): Meeting => ({ id: "microsoft:m1", provider: "microsoft", subject: "Acme lease negotiation", start: iso(60 * M), end: iso(90 * M), organizer: SELF, attendees: ["jane@acme.com"], online: null, join_url: null, location: "Room 4", notes: null, ...over });
    const word = (over: Partial<Activity> = {}): Activity => ({ id: "word", app: "Word", ownerID: "com.microsoft.Word", title: "Lease.docx", startedAt: iso(50 * M), endedAt: iso(95 * M), endedBy: "switched", disposition: "pending", ...over });
    function on(): Workspace {
        const w = emptyWorkspace();
        w.preferences.importMeetings = true;
        ensureMeetings(w, at(0));
        return w;
    }
    const window = { from: iso(0), to: iso(200 * M) };

    it("the segment in progress is this computer's time: a meeting it covers does not become a second row", () => {
        const w = on();
        // Word stayed in front through an in-person meeting (input or not, the window in front counts).
        w.currentActivity = word();
        applyMeetings(w, { meetings: [meeting()], calendars }, window, at(96 * M));
        expect(w.activities.filter((a) => a.ownerID.startsWith("calendar:"))).toEqual([]);
        validate(w);
    });

    it("a running timer is this computer's time: a meeting it covers does not become a second row", () => {
        const w = on();
        w.timer = { description: "Lease negotiation", projectID: null, startedAt: iso(55 * M), lastHeartbeat: iso(96 * M), billable: true, hourlyRate: 0 };
        applyMeetings(w, { meetings: [meeting()], calendars }, window, at(96 * M));
        expect(w.activities.filter((a) => a.ownerID.startsWith("calendar:"))).toEqual([]);
    });

});
