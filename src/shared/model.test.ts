import { describe, expect, it } from "vitest";
import {
    closeActivity, deleteEntry, dismissActivities, emptyWorkspace, keepActivity, keepStretch, markSynced, migrateV1, observe, parseWorkspace, prune,
    recover, saveEntry, seconds, secondsWithin, startTimer, stopTimer, stretchSpan, stretchesOf, syncBatches, syncRequest, validate, WorkspaceError, type Activity, type TimeEntry, type Workspace,
    MANUAL_OWNER_ID,
} from "./model";
import { applyDrafts, applyInsights, applyMatters, captureHint, describeItem, draftRequest, staleRows, foldBriefSittings, inboxOf, insightRequest, knownMatters, lineSittings, matterRequest, sittingLine, sittingLines, toReview } from "./matters";
import { existingMatter, keepSeparate, keptMatch, markActivityTrigger, mergeIntoEntry, renameMatterNamed, describeActivities, descriptionOf, draftOf, IDLE_FLAG_SECONDS, endedText, idleSeconds, PERSONAL, SCHEMA_VERSION, SCREEN_TEXT_MAX, archiveProject, screenRecordingAttempt, cleanDocument, cleanScreenText, redact, mergeProjects, parseScreenText, setMatter, setScreenshotError, updateProject } from "./model";
import { duration, keepBounds } from "./format";
import { activeCall, callApp, parseMacRecording, parseWindowsRecording } from "./calls";
import { KiwiClient, KiwiFailure, PRODUCTS, destinationLabel, isDestination, normalizeServerURL, productsFor, type Product } from "./kiwi";

// The Swift app's 20 core checks, carried over as the contract this engine keeps.

const EPOCH = 1_780_000_000_000; // 2026-05-28T20:26:40Z
const at = (s: number) => EPOCH + s * 1000;
const iso = (s: number) => new Date(at(s)).toISOString();
const WORD = { app: "Microsoft Word", ownerID: "com.microsoft.Word", title: null as string | null };
const PREVIEW = { app: "Preview", ownerID: "com.apple.Preview", title: null };

function capturing(): Workspace {
    const w = emptyWorkspace();
    w.preferences.captureEnabled = true;
    return w;
}
const activity = (over: Partial<Activity> = {}): Activity => ({ id: "a-" + Math.random(), app: "Word", ownerID: "com.microsoft.Word", title: null, startedAt: iso(0), endedAt: iso(600), endedBy: "switched", disposition: "pending", ...over });
const entry = (over: Partial<TimeEntry> = {}): TimeEntry => ({ id: "e-" + Math.random(), description: "Work", projectID: null, startedAt: iso(0), endedAt: iso(600), billable: false, hourlyRate: 0, source: "manual", activityID: null, ...over });

describe("where the time went, and idle", () => {
    const CHROME = { app: "Google Chrome", ownerID: "com.google.Chrome", title: "Secret page" };
    it("names the app switched to, and the browser by name only", () => {
        const w = capturing();
        w.preferences.captureTitles = true;
        observe(w, WORD, at(0), 0); observe(w, WORD, at(30), 0);
        observe(w, PREVIEW, at(35), 0); observe(w, PREVIEW, at(60), 0);
        observe(w, CHROME, at(65), 0);
        expect(w.activities.map((a) => [a.endedBy, a.endedTo])).toEqual([["switched", "Preview"], ["browser", "Google Chrome"]]);
        expect(JSON.stringify(w.activities)).not.toContain("Secret page");
        expect(endedText(w.activities[0])).toBe("switched to Preview");
        expect(endedText(w.activities[1])).toBe("went to Google Chrome");
        expect(endedText({ endedBy: "switched", endedAt: iso(0) })).toBe("switched apps");
    });
    it("names a browser on the private list too, since its name is all that is ever said of it", () => {
        const w = capturing();
        w.preferences.excludedOwnerIDs.push("com.google.Chrome");
        observe(w, WORD, at(0), 0); observe(w, WORD, at(30), 0);
        observe(w, CHROME, at(35), 0);
        observe(w, WORD, at(40), 0); observe(w, WORD, at(70), 0);
        observe(w, { app: "1Password", ownerID: "com.1password.1password", title: null }, at(75), 0);
        expect(w.activities.map((a) => [a.endedBy, a.endedTo ?? null])).toEqual([["browser", "Google Chrome"], ["excluded", null]]);
        expect(endedText(w.activities[0])).toBe("went to Google Chrome");
        expect(endedText(w.activities[1])).toBe("opened a private app");
    });
    it("names the site from browser time brought in from Kiwi that began as it ended", () => {
        const word = activity({ endedAt: iso(600), endedBy: "browser", endedTo: "Google Chrome" });
        const page = activity({ origin: "browser", url: "https://www.courtlistener.com/opinion/123/", startedAt: iso(603), endedAt: iso(900) });
        expect(endedText(word, [word, page])).toBe("went to Google Chrome · courtlistener.com");
        expect(endedText(word, [word, { ...page, startedAt: iso(1200) }])).toBe("went to Google Chrome");
    });
    it(`flags ${IDLE_FLAG_SECONDS / 60} minutes without input, keeps the time, and never on a call`, () => {
        const w = capturing();
        for (let t = 0; t <= 1200; t += 5) observe(w, WORD, at(t), t < 100 ? 0 : t - 100);
        expect(w.currentActivity?.idle).toEqual([{ startedAt: iso(100), endedAt: iso(1200) }]);
        observe(w, WORD, at(1205), 0);
        observe(w, PREVIEW, at(1210), 0);
        expect(seconds(w.activities[0])).toBe(1210);
        expect(idleSeconds(w.activities)).toBe(1100);
        // Nine minutes is not idle.
        const v = capturing();
        for (let t = 0; t <= 600; t += 5) observe(v, WORD, at(t), Math.min(t, 540));
        expect(v.currentActivity?.idle).toBeUndefined();
        // A call: no input is listening.
        const c = capturing();
        for (let t = 0; t <= 1200; t += 5) observe(c, { app: "Zoom", ownerID: "us.zoom.xos", title: null, call: true }, at(t), t);
        expect(c.currentActivity?.idle).toBeUndefined();
    });
    it("leaves idle time out at keep only when asked", () => {
        const w = emptyWorkspace();
        const a = activity({ startedAt: iso(0), endedAt: iso(3600), idle: [{ startedAt: iso(1200), endedAt: iso(2400) }] });
        const b = activity({ startedAt: iso(0), endedAt: iso(3600), idle: a.idle });
        w.activities.push(a);
        const kept = keepActivity(w, a.id, { description: "Draft", projectID: null, billable: true, leaveOutIdle: true }, at(4000));
        expect(seconds(kept)).toBe(2400);
        expect(kept.sittings).toEqual([{ startedAt: iso(0), endedAt: iso(1200) }, { startedAt: iso(2400), endedAt: iso(3600) }]);
        const v = emptyWorkspace();
        v.activities.push(b);
        expect(seconds(keepActivity(v, b.id, { description: "Draft", projectID: null, billable: true }, at(4000)))).toBe(3600);
    });
});

describe("new time on work already kept", () => {
    const H = 3600;
    function kept(): { w: Workspace; entry: TimeEntry; later: Activity } {
        const w = emptyWorkspace();
        w.sync = { autoSync: true, targets: [{ product: "kiwi", serverURL: "https://k", deviceID: "d", deviceName: "Mac", accountEmail: null, lastSyncedAt: null, lastError: null, deletedEntryIDs: [] }] };
        const first = activity({ id: "first", matter: "Whitfield", startedAt: iso(0), endedAt: iso(H) });
        w.activities.push(first);
        const entry = keepActivity(w, first.id, { description: "Motion to dismiss", projectID: null, matter: "Whitfield", billable: true }, at(H + 1));
        const later = activity({ id: "later", matter: "whitfield", startedAt: iso(2 * H), endedAt: iso(3 * H) }); // the same day in UTC too, where the release is built
        w.activities.push(later);
        return { w, entry, later };
    }
    // 2026-12-04, a user: "Add to entry" merged with the prior day's entry. Time is kept day by day, never aggregated.
    it("never offers or merges into another day's entry, and never lists two days' merged time as one row", () => {
        const w = emptyWorkspace();
        const day = (d: number, h: number, m = 0): string => new Date(2026, 10, d, h, m).toISOString();
        const first = activity({ id: "first", matter: "Whitfield", startedAt: day(3, 22), endedAt: day(3, 23) });
        w.activities.push(first);
        const entry = keepActivity(w, first.id, { description: "Motion to dismiss", projectID: null, matter: "Whitfield", billable: true }, Date.parse(day(3, 23, 1)));
        const next = activity({ id: "next", matter: "Whitfield", startedAt: day(4, 0, 30), endedAt: day(4, 1) });
        const same = activity({ id: "same", startedAt: day(3, 23, 20), endedAt: day(3, 23, 40), title: first.title, ownerID: first.ownerID });
        w.activities.push(next, same);
        expect(keptMatch(w, ["next"])).toBeNull(); // 90 minutes later, but the next day
        expect(keptMatch(w, ["same"])?.id).toBe(entry.id);
        expect(() => mergeIntoEntry(w, ["next"], entry.id)).toThrow(/another day/);
        expect(w.entries.map((e) => e.id)).toEqual([entry.id]);
        // A row merged across days by an older version is listed day by day.
        mergeIntoEntry(w, ["same"], entry.id);
        next.mergeKey = entry.id;
        const rows = inboxOf(w.activities).groups.map((g) => [...g.activityIDs].sort());
        expect(rows).toContainEqual(["next"]);
        expect(rows.some((r) => r.includes("next") && r.length > 1)).toBe(false);
    });
    it("offers the kept entry on the same matter within 24 hours, not after, not another matter, not a manual entry", () => {
        const { w, entry, later } = kept();
        expect(keptMatch(w, [later.id])?.id).toBe(entry.id);
        const late = activity({ matter: "Whitfield", startedAt: iso(H + 24 * H + 60), endedAt: iso(26 * H) });
        const other = activity({ matter: "Acme", startedAt: iso(2 * H), endedAt: iso(3 * H) });
        w.activities.push(late, other);
        expect(keptMatch(w, [late.id])).toBeNull();
        expect(keptMatch(w, [other.id])).toBeNull();
        w.entries[0].source = "manual";
        expect(keptMatch(w, [later.id])).toBeNull();
    });
    it("without a matter, matches the same document in the same app", () => {
        const w = emptyWorkspace();
        const a = activity({ title: "Lease.pdf", ownerID: "com.apple.Preview", startedAt: iso(0), endedAt: iso(600) });
        w.activities.push(a);
        const e = keepActivity(w, a.id, { description: "Lease review", projectID: null, billable: true }, at(700));
        const same = activity({ title: "Lease.pdf", ownerID: "com.apple.Preview", startedAt: iso(H), endedAt: iso(2 * H) });
        const elsewhere = activity({ title: "Lease.pdf", ownerID: "com.microsoft.Word", startedAt: iso(H), endedAt: iso(2 * H) });
        w.activities.push(same, elsewhere);
        expect(keptMatch(w, [same.id])?.id).toBe(e.id);
        expect(keptMatch(w, [elsewhere.id])).toBeNull();
    });
    it("merging takes the entry off the timesheet, tells the destinations, and reviews both as one row to keep again", () => {
        const { w, entry, later } = kept();
        mergeIntoEntry(w, [later.id], entry.id);
        expect(w.entries).toEqual([]);
        expect(w.sync!.targets[0].deletedEntryIDs).toEqual([entry.id]);
        const { groups } = inboxOf(w.activities);
        expect(groups.map((g) => g.activityIDs.sort())).toEqual([["first", "later"]]);
        expect(w.activities.every((a) => a.description === "Motion to dismiss" && a.matter === "Whitfield")).toBe(true);
        expect(keptMatch(w, ["first", "later"])).toBeNull();
        const again = keepStretch(w, ["first", "later"], { description: "Motion to dismiss", projectID: null, matter: "Whitfield", billable: true }, at(7 * H));
        expect(seconds(again)).toBe(2 * H);
        expect(again.sittings?.length).toBe(2);
    });
    it("keep separate is remembered for that entry", () => {
        const { w, entry, later } = kept();
        keepSeparate(w, [later.id], entry.id);
        expect(keptMatch(w, [later.id])).toBeNull();
        expect(() => validate(w)).not.toThrow();
    });
});

describe("the Keep sheet's span", () => {
    const local = (d: number, h: number, m: number, sec = 0) => new Date(2026, 10, d, h, m, sec).getTime();
    const span = (a: number, b: number) => ({ startedAt: new Date(a).toISOString(), endedAt: new Date(b).toISOString() });
    it("untouched, keeps the captured bounds to the second, across midnight and past a day", () => {
        const s = span(local(4, 9, 0, 30), local(5, 9, 30, 15));
        expect(keepBounds(s, "09:00", "09:30")).toEqual({ start: local(4, 9, 0, 30), end: local(5, 9, 30, 15), changed: false });
    });
    it("edited, puts the end on the end's day, a day later if it would not be after the start", () => {
        expect(keepBounds(span(local(4, 9, 0), local(5, 9, 30)), "08:45", "10:00")).toEqual({ start: local(4, 8, 45), end: local(5, 10, 0), changed: true });
        expect(keepBounds(span(local(4, 9, 0), local(4, 10, 0)), "09:00", "10:15")).toEqual({ start: local(4, 9, 0), end: local(4, 10, 15), changed: true });
        expect(keepBounds(span(local(4, 23, 0), local(4, 23, 50)), "23:00", "00:30")).toEqual({ start: local(4, 23, 0), end: local(5, 0, 30), changed: true });
    });
    it("pulling back the end of a stretch past midnight to before midnight keeps minutes, not a day", () => {
        expect(keepBounds(span(local(4, 23, 40), local(5, 0, 20)), "23:40", "23:55")).toEqual({ start: local(4, 23, 40), end: local(4, 23, 55), changed: true });
        expect(keepBounds(span(local(4, 23, 40), local(5, 0, 20)), "23:30", "00:10")).toEqual({ start: local(4, 23, 30), end: local(5, 0, 10), changed: true });
    });
});

describe("describing a row before keeping it", () => {
    it("renames a matter from its row: the project when there is one, else its activity", () => {
        const w = emptyWorkspace();
        const a = activity({ matter: "Whitfeld", matterBy: "ai" });
        w.activities.push(a);
        renameMatterNamed(w, "Whitfeld", "Whitfield v. Acme");
        expect([a.matter, a.matterBy]).toEqual(["Whitfield v. Acme", "person"]);
        w.projects.push({ id: "p1", name: "Whitfield v. Acme", client: "", color: "gold", hourlyRate: 0, archived: false });
        renameMatterNamed(w, "whitfield v. acme", "Whitfield v. Acme Corp");
        expect([w.projects[0].name, a.matter]).toEqual(["Whitfield v. Acme Corp", "Whitfield v. Acme Corp"]);
        expect(() => renameMatterNamed(w, "Whitfield v. Acme Corp", "personal")).toThrow(/not a matter/); // nothing is marked personal any more
        expect([w.projects[0].name, a.matter]).toEqual(["Whitfield v. Acme Corp", "Whitfield v. Acme Corp"]);
    });
    it("renaming to a name that is already a matter merges into it, in review or kept", () => {
        const w = emptyWorkspace();
        const a = activity({ matter: "Acme Lease", matterBy: "ai" });
        const b = activity({ matter: "Harmon", matterBy: "ai" });
        w.activities.push(a, b);
        expect(existingMatter(w, "acme lease")).toBe("Acme Lease");
        expect(existingMatter(w, "Nobody")).toBeNull();
        // Activity to activity: the row takes the other's spelling.
        expect(renameMatterNamed(w, "Harmon", "acme lease")).toBe("Acme Lease");
        expect([b.matter, b.matterBy]).toEqual(["Acme Lease", "person"]);
        // The same name, differently cased, is a rename and not a merge.
        expect(renameMatterNamed(w, "Acme Lease", "Acme lease")).toBeNull();
        expect(a.matter).toBe("Acme lease");
        // Activity to a kept matter, and a kept matter to a kept matter: entries follow.
        w.projects.push({ id: "p1", name: "Whitfield", client: "", color: "gold", hourlyRate: 0, archived: false }, { id: "p2", name: "Harbor", client: "", color: "gold", hourlyRate: 0, archived: false });
        w.entries.push(entry({ projectID: "p2" }));
        expect(renameMatterNamed(w, "Acme lease", "whitfield")).toBe("Whitfield");
        expect([a.matter, b.matter]).toEqual(["Whitfield", "Whitfield"]);
        expect(renameMatterNamed(w, "Harbor", "Whitfield")).toBe("Whitfield");
        expect(w.projects.map((p) => p.id)).toEqual(["p1"]);
        expect(w.entries[0].projectID).toBe("p1");
        expect(w.projects[0].aliases).toContain("Harbor");
        // A kept matter renamed to a name only in review keeps its project; the review rows now match it.
        w.activities.push(activity({ matter: "Princess Pillow", matterBy: "ai" }));
        expect(renameMatterNamed(w, "Whitfield", "princess pillow")).toBe("Princess Pillow");
        expect(w.projects[0].name).toBe("Princess Pillow");
        expect(w.activities.every((x) => x.matter === "Princess Pillow")).toBe(true);
    });
    it("the person's description wins over the draft, is never drafted over, and clears", () => {
        const w = emptyWorkspace();
        const a = activity({ title: "Whitfield motion.docx", draft: { text: "Drafted motion", source: "kiwi" } });
        const b = activity({ title: "Old", disposition: "kept" });
        w.activities.push(a, b);
        expect(descriptionOf([a])).toEqual({ text: "Drafted motion", by: "kiwi" });
        describeActivities(w, [a.id, b.id], "  Revised   motion to dismiss ");
        expect(a.description).toBe("Revised motion to dismiss");
        expect(b.description).toBeUndefined();
        expect(descriptionOf([a])).toEqual({ text: "Revised motion to dismiss", by: "person" });
        delete a.draft;
        w.preferences.captureTitles = true;
        expect(draftRequest(w)).toBeNull();
        expect(() => validate(w)).not.toThrow();
        describeActivities(w, [a.id], " ");
        expect(a.description).toBeUndefined();
        expect(draftRequest(w)?.rows.length).toBe(1);
    });
});

describe("capture", () => {
    it("requires opt-in, and titles require a separate opt-in", () => {
        const w = emptyWorkspace();
        observe(w, { ...WORD, title: "Secret" }, at(0), 0);
        expect(w.currentActivity).toBeNull();
        w.preferences.captureEnabled = true;
        observe(w, { ...WORD, title: "Secret" }, at(5), 0);
        expect(w.currentActivity?.title).toBeNull();
        w.preferences.captureTitles = true;
        observe(w, { ...WORD, title: "Document" }, at(10), 0);
        expect(w.currentActivity?.title).toBe("Document");
        expect(w.activities[0].title).toBeNull();
    });

    it("leaves browsers to the browser extension: a switch to one ends the segment and records nothing, titles or not", () => {
        const w = capturing();
        w.preferences.captureTitles = true;
        observe(w, WORD, at(0), 0); observe(w, WORD, at(5), 0);
        observe(w, { app: "Google Chrome", ownerID: "com.google.Chrome", title: "PACER – Whitfield v. Acme" }, at(10), 0);
        observe(w, { app: "Google Chrome", ownerID: "com.google.Chrome", title: "PACER – Whitfield v. Acme" }, at(15), 0);
        observe(w, { app: "msedge", ownerID: "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe", title: "Portal" }, at(20), 0);
        expect(w.currentActivity).toBeNull();
        expect(w.activities.map((a) => [a.app, a.endedBy])).toEqual([["Microsoft Word", "browser"]]);
        expect(JSON.stringify(w)).not.toContain("PACER");
    });

    it("reads on-screen text only when switched on, keeps the latest read for the segment, and never splits on it", () => {
        const w = capturing();
        const ACROBAT = { app: "Acrobat", ownerID: "com.adobe.Acrobat.Pro", title: null };
        observe(w, { ...ACROBAT, screenText: "Exhibit A – design marks" }, at(0), 0);
        expect(w.currentActivity?.screenText).toBeUndefined();
        w.preferences.captureScreenText = true;
        observe(w, { ...PREVIEW, screenText: null }, at(5), 0);
        observe(w, { ...PREVIEW, screenText: "PRINCESS PILLOW LLC\nTrademark licence\n\nTrademark licence" }, at(10), 0);
        expect(w.currentActivity?.screenText).toBe("PRINCESS PILLOW LLC\nTrademark licence");
        observe(w, { ...PREVIEW, screenText: "page 2 after scrolling" }, at(15), 0);
        observe(w, { ...PREVIEW, screenText: null }, at(17), 0);
        expect(w.currentActivity?.screenText).toBe("page 2 after scrolling");
        observe(w, WORD, at(20), 0);
        expect(w.activities.at(-1)).toMatchObject({ app: "Preview", screenText: "page 2 after scrolling" });
    });

    it("takes personal details out of what was read, on this computer, and keeps what names the work", () => {
        // The shape of a real note the first live read picked up (made-up numbers; 4111… passes Luhn).
        const note = "Card details:\nNumber: 4111 1111 1111 1111\nExpiration date: 06/29\nCVC: 154\nCVV 987";
        expect(cleanScreenText(note)).toBe("Card details:\nNumber: [card]\nExpiration date: 06/29\nCVC: [redacted]\nCVV [redacted]");
        expect(redact("SSN 123-45-6789 · call (555) 123-4567 or +1 555 987 6543 · acct #: 00123456789 · Password: hunter2 · routing number: 021000021"))
            .toBe("SSN [ssn] · call [phone] or [phone] · acct #: [redacted] · Password: [redacted] · routing number: [redacted]");
        expect(redact("From dana.ortiz@princesspillow.com re invoice 9921")).toBe("From [email]@princesspillow.com re invoice 9921");
        expect(redact("Hardware UUID: 253C6F20-724C-5310-9720-D18F4624485D · ref 55209400296610")).toBe("Hardware UUID: [id] · ref [number]");
        // What names the work survives: case and matter numbers, dates, amounts, ordinary words.
        const work = "Whitfield v. Acme, 1:26-cv-01182 · matter 2026-144 · filed 2026-10-16 · $12,500.00 · pin the memo · password reset email";
        expect(redact(work)).toBe(work);
        expect(cleanDocument({ name: "Pay.docx", path: null, excerpt: "Wire to account number: 123456789 by Friday" })?.excerpt).toBe("Wire to account number: [redacted] by Friday");
    });

    it("bounds what a reader printed and tells an Accessibility refusal apart", () => {
        expect(parseScreenText("TEXT=Whitfield v. Acme\r\n  Docket   1:26-cv-01182 \n\nWhitfield v. Acme\n")).toEqual({ text: "Whitfield v. Acme\nDocket 1:26-cv-01182", untrusted: false });
        expect(parseScreenText("UNTRUSTED\n")).toEqual({ text: null, untrusted: true });
        expect(parseScreenText("TEXT=\n")).toEqual({ text: null, untrusted: false });
        expect(parseScreenText("garbage")).toEqual({ text: null, untrusted: false });
        expect(cleanScreenText("x".repeat(5000))).toHaveLength(SCREEN_TEXT_MAX);
    });

    it("a switch produces a bounded neutral segment", () => {
        const w = capturing();
        observe(w, WORD, at(0), 0); observe(w, WORD, at(5), 0); observe(w, PREVIEW, at(10), 0);
        expect(w.activities).toHaveLength(1);
        expect(w.activities[0]).toMatchObject({ endedBy: "switched", startedAt: iso(0), endedAt: iso(10) });
        expect(w.currentActivity?.app).toBe("Preview");
        expect(w.entries).toEqual([]);
    });

    it("an excluded app, the app itself, and a Windows executable on the list close the previous segment without capturing", () => {
        const w = capturing();
        observe(w, WORD, at(0), 0); observe(w, { app: "Passwords", ownerID: "com.apple.Passwords", title: null }, at(5), 0);
        expect(w.currentActivity).toBeNull();
        expect(w.activities).toHaveLength(1);
        expect(w.activities[0].endedBy).toBe("excluded");
        observe(w, WORD, at(8), 0);
        observe(w, { app: "Lawdie Time Capture", ownerID: "C:\\x\\lawdie.exe", title: null, isSelf: true }, at(12), 0);
        expect(w.currentActivity).toBeNull();
        expect(w.activities[1].endedBy).toBe("switched"); // coming to this app is not "a private app"
        observe(w, { app: "1Password", ownerID: "C:\\Program Files\\1Password\\1Password.exe", title: null }, at(15), 0);
        expect(w.currentActivity).toBeNull();
    });

    it("idle stops the timer at the last input and does not restart billing; capture goes on while the window is in front", () => {
        const w = capturing();
        w.preferences.idleMinutes = 1;
        startTimer(w, { description: "Draft", projectID: null, billable: true }, at(0));
        for (let s = 0; s <= 85; s += 5) observe(w, WORD, at(s), Math.max(0, s - 30));
        observe(w, WORD, at(90), 60);
        expect(w.timer).toBeNull();
        expect(w.entries[0].endedAt).toBe(iso(30));
        // An hour reading, no input: one segment, all of it.
        for (let s = 95; s <= 3600; s += 5) observe(w, WORD, at(s), s);
        expect(w.activities).toHaveLength(0);
        expect(w.currentActivity!.startedAt).toBe(iso(0));
        expect(w.currentActivity!.endedAt).toBe(iso(3600));
        expect(w.timer).toBeNull();
    });

    it("sleep stops the timer and capture", () => {
        const w = capturing();
        startTimer(w, { description: "Work", projectID: null, billable: false }, at(0));
        observe(w, WORD, at(0), 0); observe(w, WORD, at(5), 0); observe(w, WORD, at(9), 0, true);
        expect(w.timer).toBeNull(); expect(w.currentActivity).toBeNull();
        expect(w.entries[0].endedAt).toBe(iso(9));
        expect(w.activities[0].endedBy).toBe("suspended");
    });

    it("crash recovery never counts downtime", () => {
        const w = capturing();
        startTimer(w, { description: "Work", projectID: null, billable: false }, at(0));
        observe(w, WORD, at(0), 0); observe(w, WORD, at(5), 0);
        recover(w, at(8 * 3600));
        expect(w.entries[0].endedAt).toBe(iso(5));
        expect(w.activities[0]).toMatchObject({ endedAt: iso(5), endedBy: "crash-recovered" });
        expect(w.timer).toBeNull(); expect(w.currentActivity).toBeNull();
    });

    it("an unobserved gap is not time worked", () => {
        const w = capturing();
        startTimer(w, { description: "Work", projectID: null, billable: false }, at(0));
        observe(w, WORD, at(0), 0); observe(w, WORD, at(5), 0); observe(w, WORD, at(600), 0);
        expect(w.entries[0].endedAt).toBe(iso(5));
        expect(w.activities[0].endedAt).toBe(iso(5));
        expect(w.currentActivity?.startedAt).toBe(iso(600));
    });

    it("keeps Office document details only when switched on, and a new document is new work", () => {
        const w = capturing();
        const doc = { name: "Whitfield motion.docx", path: "/x/Whitfield motion.docx", excerpt: "Re:   Whitfield v. Meridian\n Matter 2026-014" };
        observe(w, { ...WORD, document: doc }, at(0), 0);
        expect(w.currentActivity?.document).toBeNull();
        w.preferences.captureDocuments = true;
        observe(w, { ...WORD, document: doc }, at(5), 0);
        expect(w.currentActivity?.document).toEqual({ name: "Whitfield motion.docx", path: "/x/Whitfield motion.docx", excerpt: "Re: Whitfield v. Meridian Matter 2026-014" });
        // A probe that failed once does not end the segment or lose what it knew.
        observe(w, { ...WORD, document: null }, at(10), 0);
        expect(w.currentActivity?.document?.name).toBe("Whitfield motion.docx");
        expect(w.activities).toEqual([]);
        // A different document is a different stretch of work.
        observe(w, { ...WORD, document: { name: "Lease.docx", path: null, excerpt: null } }, at(15), 0);
        expect(w.activities).toHaveLength(1);
        expect(w.activities[0].document?.name).toBe("Whitfield motion.docx");
        expect(w.currentActivity?.document).toEqual({ name: "Lease.docx", path: null, excerpt: null });
        const req = syncRequest(w, "t");
        expect(req.activities[0]).toMatchObject({ document_name: "Whitfield motion.docx", document_path: "/x/Whitfield motion.docx", excerpt: "Re: Whitfield v. Meridian Matter 2026-014" });
    });

    it("brief activity is discarded", () => {
        const w = capturing();
        observe(w, WORD, at(0), 0); closeActivity(w, at(1), "switched");
        expect(w.activities).toEqual([]);
    });
});

describe("timer and entries", () => {
    it("one timer at a time, with the rate frozen at start", () => {
        const w = emptyWorkspace();
        w.projects = [{ id: "p", name: "Matter", client: "", color: "gold", hourlyRate: 350, archived: false }];
        startTimer(w, { description: "Work", projectID: "p", billable: true }, at(0));
        expect(() => startTimer(w, { description: "Other", projectID: null, billable: false }, at(1))).toThrow();
        w.projects[0].hourlyRate = 500;
        stopTimer(w, at(3600));
        expect(w.entries[0].hourlyRate).toBe(350);
    });

    it("review is explicit and idempotent", () => {
        const w = emptyWorkspace();
        const a = activity(); w.activities = [a];
        keepActivity(w, a.id, { description: "Draft", projectID: null, billable: true }, at(700));
        expect(w.entries).toHaveLength(1);
        expect(w.activities[0].disposition).toBe("kept");
        expect(w.entries[0].activityID).toBe(a.id);
        expect(() => keepActivity(w, a.id, { description: "Draft", projectID: null, billable: true }, at(700))).toThrow();
    });

    it("overlaps are rejected; adjacent and self-edits are allowed", () => {
        const w = emptyWorkspace();
        const e = entry({ description: "One" });
        saveEntry(w, e, at(3600)); saveEntry(w, e, at(3600));
        expect(w.entries).toHaveLength(1);
        expect(() => saveEntry(w, entry({ startedAt: iso(599), endedAt: iso(800) }), at(3600))).toThrow();
        saveEntry(w, entry({ startedAt: iso(600), endedAt: iso(800) }), at(3600));
        startTimer(w, { description: "Running", projectID: null, billable: false }, at(900));
        expect(() => saveEntry(w, entry({ startedAt: iso(850), endedAt: iso(950) }), at(3600))).toThrow();
    });

    it("invalid and future entries are rejected", () => {
        const w = emptyWorkspace();
        for (const bad of [entry({ description: " " }), entry({ startedAt: iso(100), endedAt: iso(0) }), entry({ endedAt: iso(1000) }), entry({ hourlyRate: -10 })]) {
            expect(() => saveEntry(w, bad, at(600))).toThrow();
        }
    });

    it("a failed review does not mark the activity kept", () => {
        const w = emptyWorkspace();
        w.entries = [entry({ description: "Existing" })];
        const a = activity(); w.activities = [a];
        expect(() => keepActivity(w, a.id, { description: "Draft", projectID: null, billable: true }, at(700))).toThrow();
        expect(w.activities[0].disposition).toBe("pending");
        expect(w.entries).toHaveLength(1);
    });

    it("retention removes reviewed activity, never entries or time still waiting for review", () => {
        const w = emptyWorkspace();
        w.preferences.retentionDays = 7;
        w.activities = [activity({ id: "dismissed", endedAt: iso(60), disposition: "dismissed" }), activity({ id: "waiting", endedAt: iso(60) })];
        w.entries = [entry({ endedAt: iso(60) })];
        prune(w, at(8 * 86400));
        expect(w.activities.map((a) => a.id)).toEqual(["waiting"]);
        expect(w.entries).toHaveLength(1);
    });
});

describe("stretches", () => {
    const seg = (id: string, start: number, end: number, name: string, app = "Microsoft Word", extra: Partial<Activity> = {}): Activity =>
        ({ id, app, ownerID: `com.${app.replace(/\s/g, "")}`, title: null, document: { name, path: null, excerpt: null }, startedAt: iso(start), endedAt: iso(end), endedBy: "switched", disposition: "pending", ...extra });

    it("groups sittings on one document within the gap into one stretch, across other documents' sittings, and sets short hops apart", () => {
        const acts = [
            seg("a", 0, 600, "Hollis letter.docx"),
            seg("b", 600, 900, "Brantley schedule.xlsx", "Microsoft Excel"),
            seg("c", 900, 1500, "Hollis letter.docx"),
            seg("d", 1500, 1530, "Slack", "Slack", { document: null, title: "Slack" }),
            seg("e", 1530, 1800, "Brantley schedule.xlsx", "Microsoft Excel"),
            seg("f", 1800 + 20 * 60, 1800 + 20 * 60 + 300, "Hollis letter.docx"), // 20 minutes later: a new stretch
            seg("g", 100, 400, "Kept already.docx", "Microsoft Word", { disposition: "kept" }),
        ];
        const { stretches, short } = stretchesOf(acts);
        expect(stretches.map((st) => [st.name, st.sittings, st.seconds])).toEqual([
            ["Hollis letter.docx", 2, 1200],
            ["Brantley schedule.xlsx", 2, 570],
            ["Hollis letter.docx", 1, 300],
        ]);
        expect(stretches[0].activityIDs).toEqual(["a", "c"]);
        expect(stretches[0]).toMatchObject({ startedAt: iso(0), endedAt: iso(1500), endedBy: "switched" });
        expect(short.map((st) => [st.name, st.seconds])).toEqual([["Slack", 30]]);
    });

    it("reviews unnamed mail as one stretch per app, not one per message, so an hour of email is not a pile of short hops", () => {
        const mail = (id: string, start: number, end: number, subject: string) => seg(id, start, end, subject, "Microsoft Outlook", { ownerID: "com.microsoft.Outlook", document: null, title: subject });
        const acts = [mail("m1", 0, 40, "RE: Latitude SPA"), mail("m2", 40, 70, "Lunch?"), mail("m3", 70, 120, "FW: Board pack"), seg("w", 120, 400, "Latitude SPA.docx"), mail("m4", 400, 430, "RE: Latitude SPA")];
        const { stretches, short } = stretchesOf(acts);
        expect(stretches.map((st) => [st.name, st.sittings, st.seconds, st.document])).toEqual([["Microsoft Outlook", 4, 150, null], ["Latitude SPA.docx", 1, 280, { name: "Latitude SPA.docx", path: null, excerpt: null }]]);
        expect(short).toEqual([]);
    });

    it("keeps a stretch as one entry whose sittings alone count and alone block overlap, and reopens all of them on delete", () => {
        const w = emptyWorkspace();
        w.activities = [seg("a", 0, 600, "Hollis letter.docx"), seg("b", 600, 900, "Brantley schedule.xlsx", "Microsoft Excel"), seg("c", 900, 1500, "Hollis letter.docx")];
        const hollis = stretchesOf(w.activities).stretches.find((st) => st.sittings === 2)!;
        const entry = keepStretch(w, hollis.activityIDs, { description: "Drafted the Hollis letter", projectID: null, billable: true }, at(2000));
        expect(entry).toMatchObject({ startedAt: iso(0), endedAt: iso(1500), activityID: "a", activityIDs: ["a", "c"] });
        expect(entry.sittings).toEqual([{ startedAt: iso(0), endedAt: iso(600) }, { startedAt: iso(900), endedAt: iso(1500) }]);
        expect(seconds(entry)).toBe(1200);
        expect(secondsWithin(entry, at(500), at(1000))).toBe(200);
        expect(w.activities.filter((a) => a.disposition === "kept").map((a) => a.id)).toEqual(["a", "c"]);
        // The Excel sitting sits in the gap: it is still free to keep.
        const excel = keepActivity(w, "b", { description: "Schedule", projectID: null, billable: true }, at(2000));
        expect(excel.sittings).toBeUndefined();
        expect(seconds(excel)).toBe(300);
        // But nothing may land on a sitting.
        expect(() => saveEntry(w, { ...excel, id: "x", startedAt: iso(1000), endedAt: iso(1100) }, at(2000))).toThrow(WorkspaceError);
        // The wire request carries the worked seconds, which both servers honour.
        expect(syncRequest(w, "t").entries.find((e) => e.id === entry.id)?.seconds).toBe(1200);
        // Sittings must stay inside the span and in order.
        expect(() => saveEntry(w, { ...entry, id: "y", sittings: [{ startedAt: iso(0), endedAt: iso(2000) }] }, at(3000))).toThrow(WorkspaceError);
        deleteEntry(w, entry.id);
        expect(w.activities.filter((a) => a.disposition === "pending").map((a) => a.id)).toEqual(["a", "c"]);
        // A person can settle the span before keeping: several sittings are clipped to it,
        // a single sitting takes the span as given (the work may have started before capture).
        deleteEntry(w, excel.id);
        const trimmed = keepStretch(w, ["a", "c"], { description: "Hollis", projectID: null, billable: true, startedAt: iso(300), endedAt: iso(1200) }, at(3000));
        expect(trimmed.sittings).toEqual([{ startedAt: iso(300), endedAt: iso(600) }, { startedAt: iso(900), endedAt: iso(1200) }]);
        expect(seconds(trimmed)).toBe(600);
        deleteEntry(w, trimmed.id);
        const widened = keepStretch(w, ["b"], { description: "Schedule", projectID: null, billable: true, startedAt: iso(560), endedAt: iso(900) }, at(3000));
        expect(widened).toMatchObject({ startedAt: iso(560), endedAt: iso(900) });
        expect(seconds(widened)).toBe(340);
        expect(() => keepStretch(w, ["a", "c"], { description: "x", projectID: null, billable: true, startedAt: iso(600), endedAt: iso(900) }, at(3000))).toThrow(/No captured time/);
        expect(() => keepStretch(w, ["a", "c"], { description: "x", projectID: null, billable: true, startedAt: iso(900), endedAt: iso(300) }, at(3000))).toThrow(/after the start/);
        expect(stretchSpan([{ startedAt: iso(0), endedAt: iso(600) }, { startedAt: iso(900), endedAt: iso(1500) }], at(1000), at(1200))).toEqual({ startedAt: iso(1000), endedAt: iso(1200) });
        deleteEntry(w, widened.id);
        // Dismissing a stretch dismisses every sitting; a stretch cannot be kept twice.
        dismissActivities(w, ["a", "c"]);
        expect(w.activities.map((a) => a.disposition)).toEqual(["dismissed", "pending", "dismissed"]); // b was deleted back to pending above
        expect(() => keepStretch(w, ["a", "c"], { description: "x", projectID: null, billable: true }, at(3000))).toThrow(WorkspaceError);
    });
});

describe("matters", () => {
    const doc = (name: string) => ({ name, path: null, excerpt: null });
    // Adam's Friday: Princess Pillow in Outlook, Word and Acrobat, bounced away from and back to.
    const friday = (): Workspace => {
        const w = emptyWorkspace();
        w.activities = [
            activity({ id: "o1", app: "Microsoft Outlook", document: doc("RE: Princess Pillow licence"), startedAt: iso(0), endedAt: iso(60) }),
            activity({ id: "w1", app: "Microsoft Word", document: doc("Princess Pillow licence v3.docx"), startedAt: iso(60), endedAt: iso(240) }),
            activity({ id: "x1", app: "Microsoft Excel", document: doc("Harbor rent roll.xlsx"), startedAt: iso(240), endedAt: iso(900) }),
            activity({ id: "o2", app: "Microsoft Outlook", document: doc("RE: Princess Pillow licence"), startedAt: iso(900), endedAt: iso(904) }),
            activity({ id: "p1", app: "Acrobat", title: "Pillow exhibit A.pdf", startedAt: iso(904), endedAt: iso(934) }),
            activity({ id: "f1", app: "Finder", title: null, startedAt: iso(934), endedAt: iso(940) }),
        ];
        return w;
    };

    it("asks only about finished, unreviewed, unnamed activity with something to read, and teaches with the person's names", () => {
        const w = friday();
        w.currentActivity = activity({ id: "now", document: doc("Live.docx") });
        w.activities.push(activity({ id: "k", disposition: "kept", document: doc("Kept.docx") }), activity({ id: "d", disposition: "dismissed", document: doc("Gone.docx") }));
        w.activities.push(activity({ id: "taught", disposition: "kept", document: doc("Harbor lease.docx"), matter: "Harbor Lease Renewal", matterBy: "person" }));
        const request = matterRequest(w)!;
        expect(request.ids).toEqual(["o1", "w1", "x1", "o2", "p1"]); // not the segment in progress, not reviewed, not Finder with nothing to read
        const body = request.body;
        expect(body.known_matters).toEqual(["Harbor Lease Renewal"]);
        expect(body.examples).toEqual([expect.objectContaining({ document: "Harbor lease.docx", matter: "Harbor Lease Renewal" })]);
        expect(JSON.stringify(body)).not.toContain("Live.docx");
        expect(matterRequest(w, 2)!.ids).toEqual(["o1", "w1"]);
        // Activities Kiwi could not answer for are skipped for the run, so the ones after them are asked.
        expect(matterRequest(w, 2, new Set(["o1"]))!.ids).not.toContain("o1");
        // On-screen text alone is something to read, and it is sent.
        w.activities.push(activity({ id: "t1", app: "Microsoft Teams", screenText: "Princess Pillow – licence call" }));
        expect(matterRequest(w)!.body.activities.find((a) => a.id === "t1")?.screen_text).toBe("Princess Pillow – licence call");
    });

    it("applies the answer only to what was asked and is still open, never over a person, and asks nothing twice", () => {
        const w = friday();
        w.projects.push({ id: "p", name: "Harbor Lease Renewal", client: "", color: "gold", hourlyRate: 0, archived: false });
        const ids = matterRequest(w)!.ids;
        setMatter(w, ["o2"], "Princess Pillow"); // the person answered while Kiwi was asking
        const named = applyMatters(w, ids, { assignments: [
            { activity_id: "o1", matter: " Princess   Pillow " },
            { activity_id: "w1", matter: "Princess Pillow" },
            { activity_id: "x1", matter: "harbor lease renewal" },
            { activity_id: "o2", matter: "Something else" },
            { activity_id: "f1", matter: "Not asked" },
            { activity_id: 7, matter: "junk" },
        ] });
        expect(named).toBe(3);
        const by = (id: string) => w.activities.find((a) => a.id === id)!;
        expect([by("o1").matter, by("w1").matter, by("x1").matter]).toEqual(["Princess Pillow", "Princess Pillow", "Harbor Lease Renewal"]);
        expect([by("o2").matter, by("o2").matterBy]).toEqual(["Princess Pillow", "person"]);
        expect([by("p1").matter, by("p1").matterBy]).toEqual([null, "ai"]); // skipped: answered as none, not asked again
        expect(by("f1").matter).toBeUndefined();
        expect(matterRequest(w)).toBeNull();
        // An answer that is not an answer changes nothing; those are asked again.
        const fresh = friday();
        expect(applyMatters(fresh, ["o1"], { nope: true })).toBe(0);
        expect(fresh.activities[0].matter).toBeUndefined();
        expect(knownMatters(w)).toEqual(["Harbor Lease Renewal", "Princess Pillow"]);
    });

    it("shows a matter's day as one row across apps, short hops included, and the rest as stretches", () => {
        const w = friday();
        applyMatters(w, matterRequest(w)!.ids, { assignments: ["o1", "w1", "o2", "p1"].map((id) => ({ activity_id: id, matter: "Princess Pillow" })).concat([{ activity_id: "x1", matter: null as unknown as string }]) });
        const inbox = inboxOf(w.activities);
        expect(inbox.groups).toHaveLength(1);
        const g = inbox.groups[0];
        expect([g.matter, g.seconds, g.sittings, g.apps]).toEqual(["Princess Pillow", 60 + 180 + 4 + 30, 4, ["Microsoft Outlook", "Microsoft Word", "Acrobat"]]);
        expect(g.documents.map((d) => [d.name, d.activityIDs.length])).toEqual([["RE: Princess Pillow licence", 2], ["Princess Pillow licence v3.docx", 1], ["Pillow exhibit A.pdf", 1]]);
        expect(inbox.stretches.map((st) => st.activityIDs)).toEqual([["x1"]]);
        expect(inbox.short.map((st) => st.activityIDs)).toEqual([["f1"]]);
        expect(toReview(w.activities)).toBe(2);
        // "Not this matter" sends a document back to review on its own.
        setMatter(w, ["p1"], null);
        expect(inboxOf(w.activities).groups[0].sittings).toBe(3);
        expect(inboxOf(w.activities).short.flatMap((st) => st.activityIDs)).toContain("p1");
    });

    it("orders groups, documents, stretches, short hops, and personal groups chronologically from earliest to latest", () => {
        const acts = [
            activity({ id: "p-late", matter: PERSONAL, app: "Safari", title: "News", startedAt: iso(900), endedAt: iso(960) }),
            activity({ id: "s-late", app: "Slack", title: "Ping", startedAt: iso(800), endedAt: iso(815) }),
            activity({ id: "u-late", app: "Microsoft Excel", document: doc("Later.xlsx"), startedAt: iso(600), endedAt: iso(720) }),
            activity({ id: "m2-late", matter: "Beta", app: "Microsoft Word", document: doc("Beta.docx"), startedAt: iso(500), endedAt: iso(590) }),
            activity({ id: "m1-b", matter: "Alpha", app: "Microsoft Word", document: doc("Longer.docx"), startedAt: iso(200), endedAt: iso(400) }),
            activity({ id: "s-early", app: "Finder", title: "Desktop", startedAt: iso(150), endedAt: iso(160) }),
            activity({ id: "u-early", app: "Microsoft Word", document: doc("Earlier.docx"), startedAt: iso(100), endedAt: iso(180) }),
            activity({ id: "p-early", matter: PERSONAL, app: "Music", title: "Jazz", startedAt: iso(50), endedAt: iso(90) }),
            activity({ id: "m1-a", matter: "Alpha", app: "Microsoft Outlook", document: doc("Shorter.msg"), startedAt: iso(0), endedAt: iso(40) }),
        ];
        const inbox = inboxOf(acts);
        expect(inbox.groups.map((g) => g.matter)).toEqual(["Alpha", "Beta"]);
        expect(inbox.groups[0].documents.map((d) => d.name)).toEqual(["Shorter.msg", "Longer.docx"]);
        expect(inbox.stretches.map((st) => st.name)).toEqual(["Earlier.docx", "Later.xlsx"]);
        expect(inbox.short.map((st) => st.name)).toEqual(["Desktop", "Ping"]);
        expect(inbox.personal.map((g) => g.activityIDs)).toEqual([["p-early", "p-late"]]);
    });

    it("puts a matter whose whole day is under a minute with the brief touches, not in its own row", () => {
        const w = friday();
        applyMatters(w, matterRequest(w)!.ids, { assignments: [{ activity_id: "o2", matter: "Brookman" }, { activity_id: "o1", matter: "Princess Pillow" }] });
        const inbox = inboxOf(w.activities);
        expect(inbox.groups.map((g) => g.matter)).toEqual(["Princess Pillow"]);
        expect(inbox.short.find((st) => st.name === "Brookman")?.activityIDs).toEqual(["o2"]);
    });

    it("reviews personal time apart: never a matter row, never kept, never synced, and sent back by a person", () => {
        const w = friday();
        applyMatters(w, matterRequest(w)!.ids, { assignments: [{ activity_id: "o1", matter: "Princess Pillow" }, { activity_id: "w1", matter: "Princess Pillow" }, { activity_id: "x1", matter: "personal" }] });
        // Since 2026-12-04 nothing is marked personal: a model that still answers it leaves the time on no matter.
        expect(w.activities.find((a) => a.id === "x1")!.matter).toBeNull();
        expect(() => setMatter(w, ["p1"], " PERSONAL ")).toThrow(/not a matter/);
        // Time marked personal before then stays apart until it is reviewed or goes.
        w.activities.find((a) => a.id === "x1")!.matter = PERSONAL;
        const inbox = inboxOf(w.activities);
        expect(inbox.personal.flatMap((g) => g.activityIDs)).toEqual(["x1"]);
        expect([...inbox.groups, ...inbox.personal].filter((g) => g.matter === PERSONAL)).toHaveLength(1);
        expect(inbox.stretches.flatMap((st) => st.activityIDs)).not.toContain("x1");
        expect(toReview(w.activities)).toBe(inbox.groups.length + inbox.stretches.length);
        expect(() => keepStretch(w, ["x1"], { description: "Pool", projectID: null, matter: "Personal", billable: false }, at(2000))).toThrow(/not kept/);
        expect(syncRequest(w, "test").activities.map((a) => a.id)).not.toContain("x1");
        // "Not personal" sends it back to review.
        setMatter(w, ["x1"], null);
        expect(inboxOf(w.activities).personal).toEqual([]);
        expect(syncRequest(w, "test").activities.map((a) => a.id)).toContain("x1");
    });

    it("keeps a matter's day as one entry on the project of that name, made once and reused in any case", () => {
        const w = friday();
        const first = keepStretch(w, ["o1", "w1", "o2", "p1"], { description: "Licence", projectID: null, matter: "Princess Pillow", billable: true }, at(2000));
        expect(seconds(first)).toBe(60 + 180 + 4 + 30);
        expect(w.projects.map((p) => p.name)).toEqual(["Princess Pillow"]);
        expect(first.projectID).toBe(w.projects[0].id);
        expect(w.activities.find((a) => a.id === "w1")).toMatchObject({ disposition: "kept", matter: "Princess Pillow", matterBy: "person" });
        const second = keepStretch(w, ["x1"], { description: "More", projectID: null, matter: "princess pillow", billable: true }, at(2000));
        expect(second.projectID).toBe(first.projectID);
        expect(w.projects).toHaveLength(1);
        expect(syncRequest(w, "test").entries[0].project_name).toBe("Princess Pillow");
        const none = keepStretch(w, ["f1"], { description: "Nothing", projectID: null, matter: "  ", billable: false }, at(2000));
        expect(none.projectID).toBeNull();
    });

    it("renames, re-rates, merges and archives a matter without touching kept times or the rates they were kept at", () => {
        const w = friday();
        applyMatters(w, matterRequest(w)!.ids, { assignments: [{ activity_id: "o2", matter: "Princess Pillow" }, { activity_id: "x1", matter: "Princess Pillow Licence" }] });
        const kept = keepStretch(w, ["o1", "w1"], { description: "Licence", projectID: null, matter: "Princess Pillow", billable: true }, at(2000));
        const pp = w.projects[0];
        updateProject(w, pp.id, { hourlyRate: 300 });
        expect(w.entries[0].hourlyRate).toBe(300); // kept at $0 before the matter had a rate: the first rate fills it
        updateProject(w, pp.id, { hourlyRate: 450, client: " Princess Pillow LLC " });
        expect([w.entries[0].hourlyRate, pp.client]).toEqual([300, "Princess Pillow LLC"]); // after that, rates freeze at save
        expect(keepStretch(w, ["p1"], { description: "Exhibit", projectID: null, matter: "princess pillow", billable: true }, at(2000)).hourlyRate).toBe(450);
        updateProject(w, pp.id, { name: "Princess Pillow – Licensing" });
        expect(w.activities.find((a) => a.id === "o2")).toMatchObject({ matter: "Princess Pillow – Licensing", matterBy: "person" }); // pending follows the rename
        const dup = keepStretch(w, ["x1"], { description: "Dup", projectID: null, matter: "Princess Pillow Licence", billable: true }, at(2000));
        expect(() => updateProject(w, dup.projectID!, { name: "princess pillow – licensing" })).toThrow(/Merge them instead/);
        expect(() => updateProject(w, pp.id, { hourlyRate: -1 })).toThrow(WorkspaceError);
        mergeProjects(w, dup.projectID!, pp.id);
        expect(w.projects.map((p) => p.name)).toEqual(["Princess Pillow – Licensing"]);
        expect(w.entries.every((e) => e.projectID === pp.id)).toBe(true);
        expect(w.entries.find((e) => e.id === kept.id)).toMatchObject({ startedAt: kept.startedAt, endedAt: kept.endedAt, hourlyRate: 300 });
        expect(w.activities.find((a) => a.id === "x1")!.matter).toBe("Princess Pillow – Licensing");
        archiveProject(w, pp.id, true);
        expect(keepStretch(w, ["f1"], { description: "New", projectID: null, matter: "Princess Pillow – Licensing", billable: false }, at(2000)).projectID).not.toBe(pp.id); // an archived matter is not reused
        expect(() => archiveProject(w, pp.id, false)).toThrow(/Merge them instead/);
        expect(() => validate(w)).not.toThrow();
    });

    it("carries an AI draft to the row that shows it and marks an entry kept with the draft as written", () => {
        const w = friday();
        const draft = { text: "Revised trademark licence; correspondence re royalty schedule", source: "sample" as const };
        for (const a of w.activities) if (["o1", "w1"].includes(a.id)) { a.matter = "Princess Pillow"; a.draft = draft; }
        expect(inboxOf(w.activities).groups[0].draft).toEqual(draft);
        const kept = keepStretch(w, ["o1", "w1"], { description: draft.text, projectID: null, matter: "Princess Pillow", billable: true, drafted: "sample" }, at(2000));
        expect(kept.drafted).toBe("sample");
        expect(keepStretch(w, ["x1"], { description: "Typed by hand", projectID: null, billable: true }, at(2000)).drafted).toBeUndefined();
        w.activities[5].draft = { text: "", source: "sample" };
        expect(() => validate(w)).toThrow(WorkspaceError);
    });

    it("asks for a draft per row that lacks one, follows the person's wording, and applies answers to the row's open sittings only", () => {
        const w = friday();
        applyMatters(w, matterRequest(w)!.ids, { assignments: ["o1", "w1", "o2", "p1"].map((id) => ({ activity_id: id, matter: "Princess Pillow" })) });
        w.entries.push(entry({ source: "desktop", description: "Reviewed rent roll", endedAt: iso(-100), startedAt: iso(-200) }), entry({ source: "desktop", description: "AI wrote this", drafted: "kiwi", endedAt: iso(-100), startedAt: iso(-150) }));
        const req = draftRequest(w)!;
        expect(req.rows.map((r) => r.matter)).toEqual(["Princess Pillow", null]); // the matter row, and Excel's stretch (Finder is a short hop)
        expect(req.body.groups[0].activities.map((a) => a.document)).toEqual(["RE: Princess Pillow licence", "Princess Pillow licence v3.docx", "RE: Princess Pillow licence", null]);
        expect(req.body.examples).toEqual([{ matter: null, description: "Reviewed rent roll" }]); // only what a person wrote
        expect(applyDrafts(w, req.rows, { drafts: [{ id: req.rows[0].id, text: "  Revised trademark licence (v3)  " }, { id: "nope", text: "x" }] })).toBe(1);
        expect(inboxOf(w.activities).groups[0].draft).toEqual({ text: "Revised trademark licence (v3)", source: "kiwi", of: { id: expect.any(String), n: 4 } });
        // Drafted rows are not asked again; the one Kiwi skipped is, unless the session already tried it.
        expect(draftRequest(w)!.rows.map((r) => r.id)).toEqual(["x1"]);
        expect(draftRequest(w, new Set(["x1:1"]))).toBeNull();
        expect(draftRequest(w, new Set(), 1)!.rows).toHaveLength(1);
        expect(applyDrafts(w, req.rows, "garbage")).toBe(0);
    });

    // 2026-12-16: "Matter description doesn't auto-update when sittings are removed or moved. If 3 of 10 sittings are
    // moved out, the description stays stale." A row's description is on its sittings; the row is whichever are together now.
    describe("a row's description after its sittings change", () => {
        const PP = ["o1", "w1", "o2", "p1"];
        const acts = (w: Workspace, ids: string[]): Activity[] => ids.map((id) => w.activities.find((a) => a.id === id)!);
        /** Friday with the four Princess Pillow sittings drafted as one row. */
        const drafted = (): Workspace => {
            const w = friday();
            setMatter(w, PP, "Princess Pillow");
            const req = draftRequest(w)!;
            applyDrafts(w, req.rows, { drafts: [{ id: req.rows[0].id, text: "Revised the licence and exhibit A" }] });
            return w;
        };
        const answer = (w: Workspace, text: (matter: string | null) => string): void => { const req = draftRequest(w)!; applyDrafts(w, req.rows, { drafts: req.rows.map((r) => ({ id: r.id, text: text(r.matter) })) }); };

        it("is whole while every sitting it was written for is in the row", () => {
            const w = drafted();
            expect(draftOf(acts(w, PP))).toMatchObject({ draft: { text: "Revised the licence and exhibit A", of: { n: 4 } }, stale: false });
            expect(descriptionOf(acts(w, PP))).toEqual({ text: "Revised the licence and exhibit A", by: "kiwi" });
            expect(staleRows(w)).toEqual([]);
            expect(draftRequest(w)!.rows.map((r) => r.matter)).toEqual([null]); // only Excel's stretch, never drafted
            expect(() => validate(w)).not.toThrow();
        });

        it("is stale once a sitting is moved to another matter: neither row shows it, and both are drafted again", () => {
            const w = drafted();
            setMatter(w, ["w1"], "Harbor Point");
            const left = ["o1", "o2", "p1"];
            expect(draftOf(acts(w, left))).toEqual({ draft: null, stale: true });
            expect(descriptionOf(acts(w, left))).toBeNull();
            expect(descriptionOf(acts(w, ["w1"]))).toBeNull(); // the sitting that moved does not take the text with it
            expect(inboxOf(w.activities).groups.map((g) => g.draft)).toEqual([null, null]);
            expect(staleRows(w)).toHaveLength(2);
            expect(draftRequest(w)!.rows.map((r) => r.matter)).toEqual(["Princess Pillow", "Harbor Point", null]);
            answer(w, (m) => (m === "Princess Pillow" ? "Email and exhibit A" : m ? "Revised the licence" : "Rent roll"));
            expect(descriptionOf(acts(w, left))).toEqual({ text: "Email and exhibit A", by: "kiwi" });
            expect(descriptionOf(acts(w, ["w1"]))).toEqual({ text: "Revised the licence", by: "kiwi" });
            expect(staleRows(w)).toEqual([]);
            expect(draftRequest(w)).toBeNull();
        });

        it("is stale once a sitting is dismissed or kept out of the row", () => {
            const w = drafted();
            dismissActivities(w, ["o2"], at(2000));
            expect(draftOf(acts(w, ["o1", "w1", "p1"])).stale).toBe(true);
            expect(draftRequest(w)!.rows[0]).toMatchObject({ matter: "Princess Pillow", activityIDs: ["o1", "w1", "p1"] });
            const v = drafted();
            keepStretch(v, ["o1"], { description: "Read the email", projectID: null, matter: "Princess Pillow", billable: true }, at(2000));
            expect(staleRows(v)).toEqual(["w1:3"]);
        });

        it("is stale in a row that sittings with another row's draft have joined", () => {
            const w = drafted();
            setMatter(w, ["x1"], "Harbor Point");
            answer(w, () => "Reviewed the rent roll");
            setMatter(w, ["x1"], "Princess Pillow");
            expect(draftOf(acts(w, [...PP, "x1"]))).toEqual({ draft: null, stale: true });
        });

        it("stands while the row only grows, until over a quarter of its time is undrafted", () => {
            const w = drafted();
            w.activities.push(activity({ id: "n1", app: "Microsoft Word", document: doc("Licence v4.docx"), startedAt: iso(1000), endedAt: iso(1030), matter: "Princess Pillow", matterBy: "person" }));
            expect(descriptionOf(acts(w, [...PP, "n1"]))).toEqual({ text: "Revised the licence and exhibit A", by: "kiwi" });
            expect(staleRows(w)).toEqual([]);
            expect(draftRequest(w)!.rows.map((r) => r.matter)).toEqual([null]);
            w.activities.push(activity({ id: "n2", app: "Microsoft Word", document: doc("Licence v4.docx"), startedAt: iso(1100), endedAt: iso(1400), matter: "Princess Pillow", matterBy: "person" }));
            expect(draftRequest(w)!.rows.map((r) => r.matter)).toEqual(["Princess Pillow", null]);
        });

        it("keeps the person's own words with the row that holds most of their sittings, and says how many are gone", () => {
            const w = drafted();
            describeActivities(w, PP, "Negotiated the licence");
            expect(descriptionOf(acts(w, PP))).toEqual({ text: "Negotiated the licence", by: "person" });
            setMatter(w, ["o1"], "Harbor Point");
            expect(descriptionOf(acts(w, ["w1", "o2", "p1"]))).toEqual({ text: "Negotiated the licence", by: "person", left: 1 });
            expect(descriptionOf(acts(w, ["o1"]))).toBeNull(); // one of four: the words stay behind
            expect(staleRows(w)).toEqual(["o1:1"]);
            expect(draftRequest(w)!.rows.map((r) => r.matter)).toEqual(["Harbor Point", null]); // the person's row is never drafted over
            // Writing it again is for the sittings here now.
            describeActivities(w, ["w1", "o2", "p1"], "Negotiated the licence terms");
            expect(descriptionOf(acts(w, ["w1", "o2", "p1"]))).toEqual({ text: "Negotiated the licence terms", by: "person" });
            // Clearing it (Redraft) leaves the row to be drafted for what is in it.
            describeActivities(w, ["w1", "o2", "p1"], "");
            expect(descriptionOf(acts(w, ["w1", "o2", "p1"]))).toBeNull();
            expect(draftRequest(w)!.rows.map((r) => r.matter)).toEqual(["Harbor Point", "Princess Pillow", null]);
            expect(() => validate(w)).not.toThrow();
        });

        it("takes a description from before this was recorded as whole, unless a row holds two of them", () => {
            const w = friday();
            setMatter(w, PP, "Princess Pillow");
            for (const a of acts(w, ["o1", "w1"])) a.draft = { text: "Old draft", source: "kiwi" };
            expect(descriptionOf(acts(w, PP))).toEqual({ text: "Old draft", by: "kiwi" });
            acts(w, ["p1"])[0].draft = { text: "Another row's draft", source: "kiwi" };
            expect(draftOf(acts(w, PP))).toEqual({ draft: null, stale: true });
            acts(w, ["o1"])[0].description = "Typed before";
            expect(descriptionOf(acts(w, PP))).toEqual({ text: "Typed before", by: "person" });
        });

        it("refuses a workspace whose description is written for no sittings", () => {
            const w = drafted();
            acts(w, ["o1"])[0].draft!.of = { id: "x", n: 0 };
            expect(() => validate(w)).toThrow(WorkspaceError);
            const v = drafted();
            acts(v, ["o1"])[0].described = { id: "", n: 2 };
            expect(() => validate(v)).toThrow(WorkspaceError);
        });
    });

    it("asks for a matter's insight when its time changed and the last one is over an hour old, never over a sample", () => {
        const w = friday();
        const kept = keepStretch(w, ["o1", "w1"], { description: "Licence", projectID: null, matter: "Princess Pillow", billable: true }, at(2000));
        const pp = w.projects[0];
        const now = at(3000);
        const req = insightRequest(w, now)!;
        expect(req.matters).toHaveLength(1);
        expect(req.matters[0]).toMatchObject({ id: pp.id, name: "Princess Pillow", entries: [{ description: "Licence", seconds: 240, billable: true }] });
        expect(applyInsights(w, { insights: [{ id: pp.id, summary: "Licensing work.", points: ["4m kept.", 7] }, { id: "nope", summary: "x" }] }, now)).toBe(1);
        expect(pp.insight).toMatchObject({ summary: "Licensing work.", points: ["4m kept."], source: "kiwi" });
        expect(insightRequest(w, now + 2 * 3_600_000)).toBeNull(); // nothing changed since
        w.entries.find((e) => e.id === kept.id)!.endedAt = new Date(now + 60_000).toISOString();
        expect(insightRequest(w, now + 30 * 60_000)).toBeNull(); // changed, but within the hour
        expect(insightRequest(w, now + 2 * 3_600_000)!.matters).toHaveLength(1);
        pp.insight = { summary: "s", points: [], generatedAt: iso(0), source: "sample" };
        expect(insightRequest(w, now + 2 * 3_600_000)).toBeNull();
        expect(applyInsights(w, { insights: [{ id: pp.id, summary: "over a sample" }] }, now)).toBe(0);
        expect(() => validate(w)).not.toThrow();
    });

    it("refuses a workspace with a malformed matter", () => {
        const w = friday();
        w.activities[0].matterBy = "robot" as never;
        expect(() => validate(w)).toThrow(WorkspaceError);
        const v = friday();
        v.projects.push({ id: "p", name: "Harbor", client: "", color: "gold", hourlyRate: 0, archived: false, insight: { summary: "s", points: ["a"], generatedAt: iso(0), source: "sample" } });
        expect(() => validate(v)).not.toThrow();
        v.projects[0].insight = { summary: "s", points: "a" as never, generatedAt: iso(0), source: "sample" };
        expect(() => validate(v)).toThrow(WorkspaceError);
    });
});

describe("Kiwi sync", () => {
    it("builds the wire request Kiwi's cleanSyncBody accepts, without the in-progress segment", () => {
        const w = emptyWorkspace();
        w.projects = [{ id: "p", name: "Whitfield v. Meridian", client: "Whitfield", color: "gold", hourlyRate: 350, archived: false }];
        const a = activity({ id: "a1", app: "Microsoft Word", title: "Motion.docx", endedAt: iso(1200), disposition: "kept" });
        w.activities = [a];
        w.currentActivity = activity({ app: "Preview" });
        w.entries = [entry({ id: "4fd1c8a2-3b7e-4c1d-9a2f-1b3c4d5e6f70", description: "Prepare motion", projectID: "p", endedAt: iso(1200), billable: true, hourlyRate: 350, source: "desktop", activityID: "a1" })];
        w.sync = { targets: [{ product: "kiwi", serverURL: "https://lawdie.co/kiwi-api", deviceID: "d", deviceName: "Mac", accountEmail: null, lastSyncedAt: null, lastError: null, deletedEntryIDs: ["gone"] }], autoSync: true };
        const req = syncRequest(w, "0.3.0", "America/New_York");
        expect(Object.keys(req).sort()).toEqual(["activities", "app_version", "deleted_entry_ids", "entries", "time_zone"]);
        expect(req.time_zone).toBe("America/New_York");
        expect(req.activities).toEqual([{ id: "a1", app: "Microsoft Word", bundle_id: "com.microsoft.Word", title: "Motion.docx", document_name: null, document_path: null, excerpt: null, started_at: iso(0), ended_at: iso(1200), seconds: 1200, ended_by: "switched", disposition: "kept" }]);
        expect(req.entries[0]).toEqual({ id: "4fd1c8a2-3b7e-4c1d-9a2f-1b3c4d5e6f70", description: "Prepare motion", project_name: "Whitfield v. Meridian", client_name: "Whitfield", started_at: iso(0), ended_at: iso(1200), seconds: 1200, billable: true, hourly_rate: 350, source: "desktop", activity_id: "a1" });
        expect(req.deleted_entry_ids).toEqual(["gone"]);
        expect(JSON.stringify(req)).not.toContain("ldt_");
    });

    it("deleting an entry reopens its activity and records a tombstone only when connected", () => {
        const w = emptyWorkspace();
        const a = activity(); w.activities = [a];
        const kept = keepActivity(w, a.id, { description: "Draft", projectID: null, billable: true }, at(700));
        deleteEntry(w, kept.id);
        expect(w.entries).toEqual([]);
        expect(w.activities[0].disposition).toBe("pending");
        expect(w.sync).toBeNull();
        w.sync = { targets: [{ product: "kiwi", serverURL: "https://kiwi.test", deviceID: "d", deviceName: "Mac", accountEmail: null, lastSyncedAt: null, lastError: null, deletedEntryIDs: [] }, { product: "crm", serverURL: "https://crm.test/api", deviceID: "e", deviceName: "Mac", accountEmail: null, lastSyncedAt: null, lastError: null, deletedEntryIDs: [] }], autoSync: true };
        saveEntry(w, entry({ id: kept.id, description: "Again" }), at(700));
        deleteEntry(w, kept.id); deleteEntry(w, kept.id); deleteEntry(w, "nothing");
        expect(w.sync.targets.map((t) => t.deletedEntryIDs)).toEqual([[kept.id], [kept.id]]);
    });

    it("clears only the deletions Kiwi acknowledged", () => {
        const w = emptyWorkspace();
        w.sync = { targets: [{ product: "kiwi", serverURL: "https://kiwi.test", deviceID: "d", deviceName: "Mac", accountEmail: null, lastSyncedAt: null, lastError: "boom", deletedEntryIDs: ["seen", "later"] }, { product: "crm", serverURL: "https://crm.test/api", deviceID: "e", deviceName: "Mac", accountEmail: null, lastSyncedAt: null, lastError: null, deletedEntryIDs: ["seen", "later"] }], autoSync: true };
        markSynced(w, at(10), ["seen"], "kiwi");
        expect(w.sync.targets[0]).toMatchObject({ deletedEntryIDs: ["later"], lastSyncedAt: iso(10), lastError: null });
        expect(w.sync.targets[1]).toMatchObject({ deletedEntryIDs: ["seen", "later"], lastSyncedAt: null });
        expect(syncRequest(w, "t", null, w.sync.targets[1]).deleted_entry_ids).toEqual(["seen", "later"]);
        markSynced(w, at(11), ["seen", "later"]);
        expect(w.sync.targets.map((t) => t.deletedEntryIDs)).toEqual([[], []]);
    });

    it("batches under Kiwi's limit with deletions first", () => {
        const w = emptyWorkspace();
        w.activities = Array.from({ length: 1201 }, (_, i) => activity({ id: `a${i}` }));
        w.entries = Array.from({ length: 7 }, (_, i) => entry({ id: `e${i}`, startedAt: iso(i * 1000), endedAt: iso(i * 1000 + 600) }));
        w.sync = { targets: [{ product: "kiwi", serverURL: "https://kiwi.test", deviceID: "d", deviceName: "Mac", accountEmail: null, lastSyncedAt: null, lastError: null, deletedEntryIDs: ["x", "y"] }], autoSync: true };
        const batches = syncBatches(syncRequest(w, "t"));
        expect(batches.map((b) => b.activities.length)).toEqual([500, 500, 201]);
        expect(batches.map((b) => b.entries.length)).toEqual([7, 0, 0]);
        expect(batches.map((b) => b.deleted_entry_ids.length)).toEqual([2, 0, 0]);
    });

    it("normalises the server URL and refuses junk", () => {
        expect(normalizeServerURL(" https://lawdie.co/kiwi-api/ ")).toBe("https://lawdie.co/kiwi-api");
        expect(normalizeServerURL("http://localhost:4100")).toBe("http://localhost:4100");
        for (const junk of ["", "lawdie.co", "ftp://x", "file:///tmp", "https://"]) expect(normalizeServerURL(junk)).toBeNull();
        expect(() => new KiwiClient("nope", "ldt_x")).toThrow(KiwiFailure);
    });

    it("reads Kiwi's refusals as what they are", async () => {
        const respond = (status: number, body: unknown) => (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;
        await expect(new KiwiClient("https://k.test", "t", respond(401, { code: "device_revoked" })).hello()).rejects.toMatchObject({ code: "device_revoked" });
        await expect(new KiwiClient("https://k.test", "t", respond(401, { code: "invalid_device_token" })).hello()).rejects.toMatchObject({ code: "invalid_token" });
        await expect(new KiwiClient("https://k.test", "t", respond(503, {})).hello()).rejects.toMatchObject({ code: "migration_pending" });
        await expect(new KiwiClient("https://k.test", "t", respond(413, {})).hello()).rejects.toMatchObject({ code: "too_large" });
        const ok = await new KiwiClient("https://k.test", "t", respond(200, { ok: true, device: { id: "d", name: "Mac" }, user: { email: "a@b" } })).hello();
        expect(ok.device.name).toBe("Mac");
    });

    it("names the destination in what it says, so a CRM user is never told about Kiwi", async () => {
        const respond = (status: number, body: unknown) => (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;
        const crm = new KiwiClient(PRODUCTS.crm.defaultServerURL, "t", respond(401, { code: "device_revoked" }), 30_000, PRODUCTS.crm.label);
        expect(crm.baseURL).toBe("https://crm-api.lawdie.co/api");
        await expect(crm.hello()).rejects.toThrow(/disconnected in Lawdie CRM/);
        await expect(new KiwiClient("https://k.test", "t", respond(503, {})).hello()).rejects.toThrow(/^Kiwi is not ready/);
        expect(() => new KiwiClient("nope", "t", fetch, 30_000, "Lawdie CRM")).toThrow(/Lawdie CRM server address, such as https:\/\/crm-api\.lawdie\.co\/api/);
        expect(isDestination("crm") && isDestination("kiwi") && !isDestination("other")).toBe(true);
        expect(destinationLabel([])).toBe("Kiwi");
    });

    it("reads a 0.4.x workspace (one product, flat) as one target, and refuses an unknown product", () => {
        const w = emptyWorkspace();
        const flat = { destination: "crm", serverURL: "https://crm-api.lawdie.co/api", deviceID: "d", deviceName: "PC", accountEmail: "a@b", autoSync: false, lastSyncedAt: null, lastError: null, deletedEntryIDs: ["z"] };
        const back = parseWorkspace(JSON.stringify({ ...w, sync: flat }));
        expect(back.sync).toEqual({ targets: [{ product: "crm", serverURL: flat.serverURL, deviceID: "d", deviceName: "PC", accountEmail: "a@b", lastSyncedAt: null, lastError: null, deletedEntryIDs: ["z"] }], autoSync: false });
        const { destination: _d, ...older } = flat;
        expect(parseWorkspace(JSON.stringify({ ...w, sync: older })).sync?.targets[0].product).toBe("kiwi");
        w.sync = { targets: [{ product: "kiwi", serverURL: "https://k", deviceID: "d", deviceName: "Mac", accountEmail: null, lastSyncedAt: null, lastError: null, deletedEntryIDs: [] }, { product: "crm", serverURL: "https://c/api", deviceID: "e", deviceName: "Mac", accountEmail: null, lastSyncedAt: null, lastError: null, deletedEntryIDs: [] }], autoSync: true };
        expect(parseWorkspace(JSON.stringify(w)).sync).toEqual(w.sync);
        expect(() => validate({ ...w, sync: { ...w.sync!, targets: [{ ...w.sync!.targets[0], product: "elsewhere" as Product }] } })).toThrow(WorkspaceError);
        expect(() => validate({ ...w, sync: { ...w.sync!, targets: [w.sync!.targets[0], w.sync!.targets[0]] } })).toThrow(WorkspaceError);
        expect(productsFor("both")).toEqual(["kiwi", "crm"]);
        expect(destinationLabel(["kiwi", "crm"])).toBe("Kiwi and Lawdie CRM");
        expect(isDestination("both") && !isDestination("elsewhere")).toBe(true);
    });
});

describe("files", () => {
    it("reads a workspace the Swift app wrote (reference-date seconds, bundleID) and keeps everything", () => {
        const swift = {
            schemaVersion: 1,
            projects: [{ id: "P1", name: "Matter", client: "Client", color: "gold", hourlyRate: 350, archived: false }],
            entries: [{ id: "E1", description: "Draft", projectID: "P1", startedAt: 812492800, endedAt: 812496400, billable: true, hourlyRate: 350, source: "desktop", activityID: "A1" }],
            activities: [{ id: "A1", app: "Cursor", bundleID: "com.todesktop.230313mzl4w4u92", startedAt: 812492800, endedAt: 812496400, endedBy: "paused", disposition: "kept" }],
            preferences: { captureEnabled: true, captureTitles: false, idleMinutes: 3, retentionDays: 14, excludedBundleIDs: ["com.apple.Passwords"] },
        };
        const w = parseWorkspace(JSON.stringify(swift));
        expect(w.schemaVersion).toBe(SCHEMA_VERSION);
        expect(w.activities[0]).toMatchObject({ ownerID: "com.todesktop.230313mzl4w4u92", startedAt: "2026-09-30T20:26:40.000Z", endedAt: "2026-09-30T21:26:40.000Z", disposition: "kept" });
        expect(w.entries[0]).toMatchObject({ projectID: "P1", startedAt: "2026-09-30T20:26:40.000Z", billable: true });
        expect(w.preferences).toMatchObject({ captureEnabled: true, excludedOwnerIDs: ["com.apple.Passwords"] });
        expect(w.sync).toBeNull();
    });

    it("refuses a newer schema and invalid data, and fills in what an older v2 file lacks", () => {
        expect(() => parseWorkspace(JSON.stringify({ schemaVersion: 99 }))).toThrow(/newer/);
        expect(() => parseWorkspace(JSON.stringify({ ...emptyWorkspace(), preferences: { ...emptyWorkspace().preferences, idleMinutes: 0 } }))).toThrow(/invalid/);
        const { sync: _s, timer: _t, currentActivity: _c, ...older } = emptyWorkspace();
        expect(parseWorkspace(JSON.stringify(older))).toEqual(emptyWorkspace());
        expect(migrateV1({}).preferences.excludedOwnerIDs.length).toBeGreaterThan(0);
    });
});

describe("screenRecordingAttempt", () => {
    it("asks macOS once a run when not granted, so the prompt is raised once and never again", () => {
        expect(screenRecordingAttempt("denied", false)).toBe(true);
        expect(screenRecordingAttempt("denied", true)).toBe(false);
        expect(screenRecordingAttempt("not-determined", true)).toBe(false);
    });
    it("always looks titles up once granted", () => {
        expect(screenRecordingAttempt("granted", true)).toBe(true);
    });
});

describe("titles that drop out", () => {
    it("a blank title in the same app does not split a segment, and a blank segment takes the first real title", () => {
        const w = capturing();
        w.preferences.captureTitles = true;
        const finder = (title: string) => ({ app: "Finder", ownerID: "com.apple.finder", title });
        ["Downloads", "", "Downloads", "", "Downloads", "Downloads"].forEach((t, i) => observe(w, finder(t), at(i * 5), 0));
        expect(w.activities).toHaveLength(0);
        expect(w.currentActivity).toMatchObject({ title: "Downloads", startedAt: iso(0), endedAt: iso(25) });
        observe(w, finder("project3"), at(30), 0); // a different real title is a switch
        expect(w.activities.map((a) => a.title)).toEqual(["Downloads"]);
        closeActivity(w, at(35), "quit");
        const blankFirst = capturing();
        blankFirst.preferences.captureTitles = true;
        ["", "", "Downloads"].forEach((t, i) => observe(blankFirst, finder(t), at(i * 5), 0));
        expect(blankFirst.currentActivity).toMatchObject({ title: "Downloads", startedAt: iso(0) });
    });
    it("formats durations with seconds under ten minutes", () => {
        expect([duration(45), duration(110), duration(120), duration(599), duration(600), duration(3900)]).toEqual(["45s", "1m 50s", "2m", "9m 59s", "10m", "1h 05m"]);
    });
});

describe("calls", () => {
    it("knows call apps by bundle prefix (helpers included) and by executable", () => {
        expect(callApp("com.microsoft.teams2")?.key).toBe("teams");
        expect(callApp("com.microsoft.teams2.helper.renderer")?.key).toBe("teams");
        expect(callApp("us.zoom.xos")?.key).toBe("zoom");
        expect(callApp("C:\\Users\\adam\\AppData\\Roaming\\Zoom\\bin\\Zoom.exe")?.key).toBe("zoom");
        expect(callApp("ms-teams.exe")?.key).toBe("teams");
        expect(callApp("com.microsoft.Word")).toBeNull();
        expect(callApp("com.apple.VoiceMemos")).toBeNull(); // recording is not a call
        expect(callApp("com.ringcentral.glip")?.key).toBe("ringcentral");
        expect(callApp("com.ringcentral.glip.helper")?.key).toBe("ringcentral");
        expect(callApp("com.ringcentral.ringcentralformac")?.key).toBe("ringcentral");
        expect(callApp("us.zoom.ringcentral")?.key).toBe("ringcentral"); // RingCentral Meetings, not Zoom
        expect(callApp("C:\\Users\\adam\\AppData\\Local\\Programs\\RingCentral\\RingCentral.exe")?.key).toBe("ringcentral");
        expect(callApp("RingCentralMeetings.exe")?.key).toBe("ringcentral");
    });
    it("a call is a call app recording; anything else recording is not", () => {
        expect(activeCall(["com.apple.VoiceMemos"])).toBeNull();
        expect(activeCall(["com.apple.VoiceMemos", "com.microsoft.teams2"])).toEqual({ app: { key: "teams", name: "Microsoft Teams" }, ownerID: "com.microsoft.teams2" });
        expect(activeCall([])).toBeNull();
    });
    it("reads the macOS helper", () => {
        expect(parseMacRecording("com.microsoft.teams2\nus.zoom.xos\n")).toEqual(["com.microsoft.teams2", "us.zoom.xos"]);
        expect(parseMacRecording("UNSUPPORTED\n")).toEqual([]);
    });
    it("reads the Windows registry: started and not stopped is now", () => {
        const base = "HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\CapabilityAccessManager\\ConsentStore\\microphone";
        const out = [
            "", base, "    Value    REG_SZ    Allow", "",
            `${base}\\MSTeams_8wekyb3d8bbwe`, "    Value    REG_SZ    Allow", "    LastUsedTimeStart    REG_QWORD    0x1db2a4c5e6f7a8b", "    LastUsedTimeStop    REG_QWORD    0x0", "",
            `${base}\\NonPackaged`, "    Value    REG_SZ    Allow", "",
            `${base}\\NonPackaged\\C:#Users#adam#AppData#Roaming#Zoom#bin#Zoom.exe`, "    LastUsedTimeStart    REG_QWORD    0x1db2a4c5e6f7a8b", "    LastUsedTimeStop    REG_QWORD    0x1db2a4c5e6f7a9c", "",
            `${base}\\NonPackaged\\C:#Program Files#Slack#slack.exe`, "    LastUsedTimeStart    REG_QWORD    0x1db2a4c5e6f7a8b", "    LastUsedTimeStop    REG_QWORD    0x0", "",
            `${base}\\NonPackaged\\C:#Tools#never.exe`, "    LastUsedTimeStart    REG_QWORD    0x0", "    LastUsedTimeStop    REG_QWORD    0x0", "",
        ].join("\r\n");
        expect(parseWindowsRecording(out)).toEqual(["ms-teams.exe", "C:\\Program Files\\Slack\\slack.exe"]);
    });
    it("a call in the background is observed as the call: one segment while the focus moves", () => {
        const w = capturing();
        const TEAMS = { app: "Microsoft Teams", ownerID: "com.microsoft.teams2", title: "Latitude weekly | Microsoft Teams" };
        for (let s = 0; s <= 600; s += 5) observe(w, TEAMS, at(s), s); // capture.ts sends the call, whatever is in front
        expect(w.currentActivity!.ownerID).toBe("com.microsoft.teams2");
        expect(w.currentActivity!.endedAt).toBe(iso(600));
        expect(w.activities).toHaveLength(0);
    });
});

describe("text size", () => {
    it("is absent in an old workspace, accepts the offered sizes and refuses anything else", () => {
        const w = emptyWorkspace();
        expect(w.preferences.textSize).toBeUndefined();
        expect(() => validate(w)).not.toThrow();
        w.preferences.textSize = 1.3;
        expect(() => validate(w)).not.toThrow();
        w.preferences.textSize = 4;
        expect(() => validate(w)).toThrow(WorkspaceError);
    });
});

describe("CSV export of kept time", () => {
    it("writes project, date, hours and description, oldest first, quoting and defusing what a spreadsheet would misread", async () => {
        const { entriesCsv, csvField } = await import("./export");
        const w = emptyWorkspace();
        w.projects.push({ id: "p1", name: "Smith, J v Acme", client: "", hourlyRate: 0 } as Workspace["projects"][number]);
        const entry = (id: string, start: number, end: number, description: string, projectID: string | null): TimeEntry =>
            ({ id, description, projectID, startedAt: iso(start), endedAt: iso(end), billable: true, hourlyRate: 0, source: "desktop", activityID: null });
        w.entries.push(
            entry("b", 7200, 9000, 'Reviewed "draft" lease', "p1"),
            entry("a", 0, 5400, "=HYPERLINK(1)", null),
            { ...entry("c", 0, 3600, "Stretch", null), sittings: [{ startedAt: iso(0), endedAt: iso(600) }, { startedAt: iso(3000), endedAt: iso(3600) }] },
        );
        const day = new Date(at(0)); const date = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, "0")}-${String(day.getDate()).padStart(2, "0")}`;
        const lines = entriesCsv(w, ["a", "b"]).trimEnd().split("\r\n");
        expect(lines[0]).toBe("Project,Date,Hours,Description");
        expect(lines[1]).toBe(`,${date},1.50,'=HYPERLINK(1)`);
        expect(lines[2]).toMatch(/^"Smith, J v Acme",\d{4}-\d{2}-\d{2},0\.50,"Reviewed ""draft"" lease"$/);
        expect(lines).toHaveLength(3);
        // Twenty minutes of sittings, billed in tenths like every screen shows it.
        expect(entriesCsv(w, ["c"]).trimEnd().split("\r\n")[1]).toBe(`,${date},0.40,Stretch`);
        expect(csvField("-2 hours, revised")).toBe(`"'-2 hours, revised"`);
    });
});

describe("screenshots", () => {
    const shooting = (): Workspace => { const w = capturing(); w.preferences.captureScreenshots = true; return w; };

    it("are off unless switched on, skip a glance (<5s), then come every two minutes", async () => {
        const { screenshotDue, addScreenshot, SCREENSHOT_EVERY_MS } = await import("./model");
        const off = capturing();
        observe(off, WORD, at(0), 0); observe(off, WORD, at(60), 0);
        expect(screenshotDue(off, at(60))).toBeNull();

        const w = shooting();
        observe(w, WORD, at(0), 0);
        observe(w, WORD, at(4), 0);
        expect(screenshotDue(w, at(4))).toBeNull(); // a sub-5s glance gets none
        observe(w, WORD, at(5), 0);
        const first = screenshotDue(w, at(5))!;
        expect(first).toBe(`${w.currentActivity!.id}-${at(5)}.jpg`);
        expect(addScreenshot(w, first)).toBe(true);
        observe(w, WORD, at(10), 0);
        expect(screenshotDue(w, at(10))).toBeNull();
        const later = at(5) + SCREENSHOT_EVERY_MS;
        expect(screenshotDue(w, later)).toBe(`${w.currentActivity!.id}-${later}.jpg`);
    });

    it("records a screenshot failure reason when none exist and clears it once a screenshot lands", async () => {
        const { addScreenshot } = await import("./model");
        const w = shooting();
        observe(w, WORD, at(0), 0);
        observe(w, WORD, at(5), 0);
        const name = `${w.currentActivity!.id}-${at(5)}.jpg`;
        expect(setScreenshotError(w, name, "window not available")).toBe(true);
        expect(w.currentActivity!.shotError).toBe("window not available");
        expect(() => validate(w)).not.toThrow();
        expect(addScreenshot(w, name)).toBe(true);
        expect(w.currentActivity!.shotError).toBeUndefined();
        // Once a screenshot exists, an error does not overwrite it.
        expect(setScreenshotError(w, name, "later failure")).toBe(false);
    });

    it("attach to the segment they show, still pending; never to reviewed time or something else", async () => {
        const { addScreenshot } = await import("./model");
        const w = shooting();
        w.activities.push(activity({ id: "closed-1" }), activity({ id: "gone-1", disposition: "dismissed" }));
        expect(addScreenshot(w, `closed-1-${at(30)}.jpg`)).toBe(true);
        expect(w.activities[0].screenshots).toEqual([`closed-1-${at(30)}.jpg`]);
        expect(addScreenshot(w, `gone-1-${at(30)}.jpg`)).toBe(false);
        expect(addScreenshot(w, `missing-${at(30)}.jpg`)).toBe(false);
        expect(addScreenshot(w, `../../etc/passwd-${at(30)}.jpg`)).toBe(false);
    });

    it("of the kept time go with the entry, dismissing drops them, and the folder keeps only what is referenced", async () => {
        const { referencedScreenshots } = await import("./model");
        const w = shooting();
        const inside = `keep-1-${at(100)}.jpg`, outside = `keep-1-${at(550)}.jpg`, other = `drop-1-${at(100)}.jpg`;
        w.activities.push(activity({ id: "keep-1", screenshots: [outside, inside] }), activity({ id: "drop-1", screenshots: [other] }));
        const kept = keepStretch(w, ["keep-1"], { description: "Lease", projectID: null, billable: true, startedAt: iso(0), endedAt: iso(500) }, at(1000));
        expect(kept.screenshots).toEqual([inside]);
        dismissActivities(w, ["drop-1"]);
        expect(w.activities.find((a) => a.id === "drop-1")!.screenshots).toBeUndefined();
        expect([...referencedScreenshots(w)].sort()).toEqual([inside, outside].sort());
        w.activities = [];
        expect([...referencedScreenshots(w)]).toEqual([inside]);
        deleteEntry(w, kept.id);
        expect(referencedScreenshots(w).size).toBe(0);
    });

    it("never travel to Kiwi or the CRM, and a workspace naming a path instead is refused", () => {
        const w = shooting();
        w.activities.push(activity({ id: "sent-1", screenshots: [`sent-1-${at(100)}.jpg`] }));
        w.entries.push(entry({ screenshots: [`sent-1-${at(100)}.jpg`] }));
        expect(JSON.stringify(syncRequest(w, "test"))).not.toContain(".jpg");
        expect(() => validate(w)).not.toThrow();
        w.activities[0].screenshots = ["../workspace.json"];
        expect(() => validate(w)).toThrow(WorkspaceError);
    });
});

describe("why a kept entry says what it says, from capture", () => {
    it("keeps where the time went, each stretch as a source with evidence the drafter can cite, and the reasons", () => {
        const w = emptyWorkspace();
        const doc = activity({ id: "d1", app: "Microsoft Word", ownerID: "com.microsoft.Word", title: "Lease.docx - Word", document: { name: "Lease.docx", path: "~/Matters/Lease.docx", excerpt: "This Lease is made" }, startedAt: iso(0), endedAt: iso(1800), matter: "Whitfield v. Acme", matterBy: "ai" });
        const mail = activity({ id: "m1", app: "Microsoft Outlook", ownerID: "com.microsoft.outlook", title: "RE: Lease renewal", document: { name: "RE: Lease renewal", path: null, excerpt: "From Dana Whitfield" }, startedAt: iso(1800), endedAt: iso(2400), matter: "Whitfield v. Acme", matterBy: "ai" });
        const page = activity({ id: "p1", app: "Google Chrome", ownerID: "com.google.Chrome", title: null, url: "https://www.courtlistener.com/docket/1", startedAt: iso(2400), endedAt: iso(3000) });
        w.activities.push(doc, mail, page);
        const e = keepStretch(w, ["d1", "m1", "p1"], { description: "Revise lease and reply to D. Whitfield regarding renewal.", projectID: null, matter: "Whitfield v. Acme", billable: true, drafted: "kiwi" }, Date.parse(iso(3600)));
        expect(e.work).toEqual([
            { app: "Microsoft Word", title: "Lease.docx", startedAt: iso(0), minutes: 30, sourceID: "d1" },
            { app: "Microsoft Outlook", title: "RE: Lease renewal", startedAt: iso(1800), minutes: 10, sourceID: "m1" },
            { app: "Google Chrome", title: "courtlistener.com", startedAt: iso(2400), minutes: 10, url: "https://www.courtlistener.com/docket/1", sourceID: "p1" },
        ]);
        expect(e.sources).toEqual([{ id: "d1", kind: "document", label: "Lease.docx" }, { id: "m1", kind: "email", label: "RE: Lease renewal" }, { id: "p1", kind: "page", label: "courtlistener.com" }]);
        expect(e.parts).toEqual([{ text: e.description, evidence: ["d1", "m1", "p1"], slot: null }]);
        expect(e.reasons).toEqual(["Kiwi's AI drafted the narrative from the window titles and document details above."]);
        expect(e.matterReason).toBe("Kiwi's AI named the matter from the titles and documents; you kept it.");
        expect(w.evidence!.d1).toMatchObject({ id: "d1", kind: "document", file: "Lease.docx", path: "~/Matters/Lease.docx", facts: ["This Lease is made"] });
        expect(w.evidence!.m1).toMatchObject({ kind: "email", subject: "RE: Lease renewal", body: "From Dana Whitfield" });
        expect(w.evidence!.p1).toMatchObject({ kind: "page", link: "https://www.courtlistener.com/docket/1", title: "courtlistener.com" });
        expect(() => validate(w)).not.toThrow();
        // Deleting the entry takes its evidence with it; the activities go back to review.
        deleteEntry(w, e.id);
        expect(w.evidence).toEqual({});
        expect(w.activities.every((a) => a.disposition === "pending")).toBe(true);
    });

    it("counts only the time kept, says when idle time was left out, and makes nothing for an entry kept from no stretch", () => {
        const w = emptyWorkspace();
        w.activities.push(activity({ id: "a1", app: "Word", title: "Memo.docx", startedAt: iso(0), endedAt: iso(3600), idle: [{ startedAt: iso(1800), endedAt: iso(3600) }] }));
        const e = keepStretch(w, ["a1"], { description: "Draft memo", projectID: null, matter: null, billable: true, leaveOutIdle: true }, Date.parse(iso(3600)));
        expect(e.work).toEqual([{ app: "Word", title: "Memo.docx", startedAt: iso(0), minutes: 30, sourceID: "a1" }]);
        expect(e.reasons).toEqual(["30 minutes without mouse or keyboard input were left out.", "The narrative is as you wrote it when you kept the time."]);
        expect(e.matterReason).toBeUndefined();
        expect(e.sources![0]).toEqual({ id: "a1", kind: "window", label: "Memo.docx" });
    });
});

describe("an item inside a matter's row", () => {
    it("reads as \"Switched to Excel — what it was\": the summary, else what capture read, else the switches that would say (2026-11-22)", () => {
        const base = { id: "s1", app: "Microsoft Excel", ownerID: "com.microsoft.Excel", title: null, startedAt: "2026-11-20T10:00:00.000Z", endedAt: "2026-11-20T10:20:00.000Z", endedBy: "switched" as const, disposition: "pending" as const };
        const cells: Activity = { ...base, document: { name: "Damages.xlsx", path: null, excerpt: "Sheet “Damages” · A2 Harmon · C2 42000" } };
        expect(sittingLine([cells])).toEqual({ lead: "Switched to Microsoft Excel", what: ["Sheet “Damages” · A2 Harmon · C2 42000"], fromText: true });
        const summed: Activity = { ...cells, summary: { text: "Reconciled Harmon damages figures", source: "kiwi" } };
        expect(sittingLine([summed])).toEqual({ lead: "Switched to Microsoft Excel", what: ["Reconciled Harmon damages figures"], fromText: false });
        expect(sittingLine([{ ...base, app: "Added by you", ownerID: MANUAL_OWNER_ID }]).lead).toBe("Added by you");
        const bare: Activity = { ...base };
        const titled: Activity = { ...base, title: "Damages v2.xlsx" };
        expect(sittingLine([titled])).toEqual({ lead: "Switched to Microsoft Excel", what: ["Damages v2.xlsx"], fromText: true });
        expect(sittingLine([{ ...base, document: { name: "Damages v3.xlsx", path: null, excerpt: null } }])).toEqual({ lead: "Switched to Microsoft Excel", what: ["Damages v3.xlsx"], fromText: true });
        const off = { captureDocuments: false, captureScreenText: false, captureScreenshots: false, suggestMatters: false };
        expect(captureHint(off, [bare])).toEqual(["Read Office document details", "Take screenshots", "AI suggestions"]);
        expect(captureHint(off, [{ ...bare, app: "Acrobat", ownerID: "com.adobe.Acrobat.Pro" }])).toEqual(["Read on-screen text", "Take screenshots", "AI suggestions"]);
        expect(captureHint({ ...off, captureDocuments: true, captureScreenshots: true, suggestMatters: true }, [bare])).toEqual([]);
        expect(captureHint(off, [cells])).toEqual([]);
        expect(captureHint(off, [{ ...bare, ownerID: "C:\\Program Files\\Microsoft Office\\root\\Office16\\EXCEL.EXE" }])[0]).toBe("Read Office document details");
    });

    it("folds consecutive brief looks into one collapsible group while preserving single brief sittings", () => {
        const item = (id: string, start: number, end: number) => ({ id, startedAt: iso(start), endedAt: iso(end) });
        const folded = foldBriefSittings(
            [item("b1", 0, 10), item("b2", 20, 35), item("long", 40, 200), item("b3", 210, 225)],
            (x) => x.id !== "long",
        );
        expect(folded).toEqual([
            { kind: "brief", items: [item("b1", 0, 10), item("b2", 20, 35)], seconds: 25 },
            { kind: "item", item: item("long", 40, 200) },
            { kind: "item", item: item("b3", 210, 225) },
        ]);
    });

    it("lists a row's times as lines that say something: near sittings as one, none that starts and ends in a minute", () => {
        const span = (start: number, end: number) => ({ startedAt: iso(start), endedAt: iso(end) });
        const lines = (items: { startedAt: string; endedAt: string }[]) => sittingLines(items).map(({ startedAt, endedAt }) => ({ startedAt, endedAt }));
        // iso(0) is 40 s into its minute. Three sittings inside one minute printed as the same line three times.
        expect(lines([span(0, 5), span(8, 12), span(14, 18)])).toEqual([]);
        // Under a minute apart they are one line, in any order given; a minute or more apart they stay two.
        expect(lines([span(100, 200), span(20, 90), span(260, 400)])).toEqual([span(20, 200), span(260, 400)]);
        expect(lines([span(20, 200), span(259, 400)])).toEqual([span(20, 400)]);
        expect(lines([span(20, 90), span(150, 400)])).toEqual([span(20, 90), span(150, 400)]);
        // Brief sittings that together cross a minute are a line; one alone inside its minute is not listed.
        expect(lines([span(0, 15), span(30, 45), span(600, 610), span(1200, 1500)])).toEqual([span(0, 45), span(1200, 1500)]);
        expect(lines([])).toEqual([]);
        // A line names the sittings it stands for, so one sitting alone can still be a control.
        const [a, b, c] = [activity({ id: "a", startedAt: iso(20), endedAt: iso(90) }), activity({ id: "b", startedAt: iso(100), endedAt: iso(200) }), activity({ id: "c", startedAt: iso(600), endedAt: iso(900) })];
        expect(sittingLines([c, a, b]).map((l) => l.of.map((x) => x.id))).toEqual([["a", "b"], ["c"]]);
    });

    it("says which sittings a listed line stands for, and none when a sitting reaches past it", () => {
        const a = activity({ id: "a", startedAt: iso(20), endedAt: iso(90) });
        const b = activity({ id: "b", startedAt: iso(100), endedAt: iso(200) });
        const far = activity({ id: "far", startedAt: iso(600), endedAt: iso(900) });
        const line = { startedAt: iso(20), endedAt: iso(200) };
        expect(lineSittings(line, [a, b, far])).toEqual(["a", "b"]);
        // The line was trimmed inside a sitting (the times narrowed, idle left out): dismissing it would take more than the line.
        expect(lineSittings({ startedAt: iso(20), endedAt: iso(150) }, [a, b, far])).toBeNull();
        const twice = activity({ id: "twice", startedAt: iso(20), endedAt: iso(900), sittings: [{ startedAt: iso(20), endedAt: iso(90) }, { startedAt: iso(600), endedAt: iso(900) }] });
        expect(lineSittings({ startedAt: iso(20), endedAt: iso(90) }, [twice])).toBeNull();
        expect(lineSittings({ startedAt: iso(300), endedAt: iso(400) }, [a, b, far])).toBeNull();
        // A sitting between two parts of a joined line, left out of the row (already kept), is not the line's to dismiss.
        const [x, y, z] = [activity({ id: "x", startedAt: iso(0), endedAt: iso(120) }), activity({ id: "y", startedAt: iso(120), endedAt: iso(150) }), activity({ id: "z", startedAt: iso(150), endedAt: iso(270) })];
        const [joined] = sittingLines([{ startedAt: iso(0), endedAt: iso(120) }, { startedAt: iso(150), endedAt: iso(270) }]);
        expect(joined).toMatchObject({ startedAt: iso(0), endedAt: iso(270), seconds: 240 }); // the time worked, not the 270 s the line spans
        expect(lineSittings(joined, [x, y, z])).toEqual(["x", "z"]);
        // One sitting with its middle already kept: both parts are its own, and dismissing takes the kept middle too.
        expect(lineSittings(joined, [activity({ id: "whole", startedAt: iso(0), endedAt: iso(270) }), z])).toBeNull();
    });

    it("says what it was, when, where the time went and idle, with some of its text apart", () => {
        const doc = activity({ document: { name: "Lease v3.docx", path: "/Users/me/Clients/Acme/Lease v3.docx", excerpt: "  LEASE AGREEMENT between Acme Corp,   as tenant " }, endedTo: "Outlook", idle: [{ startedAt: iso(60), endedAt: iso(600) }] });
        const item = describeItem([doc]);
        expect(item.facts).toMatch(/^in Acme · [\d:]+ [AP]M–[\d:]+ [AP]M · 9 min idle$/);
        expect(item.text).toBe("“LEASE AGREEMENT between Acme Corp, as tenant”");
        expect(describeItem([activity({ document: { name: "x", path: null, excerpt: "a".repeat(300) } })]).text).toBe(`“${"a".repeat(159)}…”`);
        expect(describeItem([activity({ app: "Outlook", ownerID: "com.microsoft.outlook", document: { name: "Re: closing", path: null, excerpt: "From: Dana Whitfield · Re: closing" } })])).toMatchObject({ facts: expect.stringMatching(/^email · /), text: "“From: Dana Whitfield · Re: closing”" });
        expect(describeItem([activity({ app: "Microsoft Teams", ownerID: "com.microsoft.teams2" })]).facts).toMatch(/^a call · /);
        expect(describeItem([activity({ url: "https://www.westlaw.com/Document/123", origin: "browser", sourceKind: "browser" })]).facts).toMatch(/^westlaw\.com · /);
        expect(describeItem([activity({ document: { name: "Document1", path: null, excerpt: null } })]).facts).toMatch(/^unsaved · /);
        expect(describeItem([activity({ screenText: "Slack: #acme-lease thread" })]).text).toBe("“Slack: #acme-lease thread”");
        // Several sittings: "between"; a plain window with nothing read: the time alone.
        expect(describeItem([activity({ startedAt: iso(0), endedAt: iso(600) }), activity({ startedAt: iso(1200), endedAt: iso(1800) })]).facts).toMatch(/^between .* and .* · switched apps$/);
        expect(describeItem([activity({ endedBy: "" })])).toEqual({ facts: expect.stringMatching(/^[\d:]+ [AP]M–[\d:]+ [AP]M$/), text: null });
        expect(describeItem([])).toEqual({ facts: "", text: null });
    });
});

describe("read-only email vs compose and billable save/compose/sent triggers", () => {
    it("splits read-only email from compose, excludes read-only from To review and sync, and keeps triggered short sittings billable", () => {
        const w = capturing();
        w.preferences.captureTitles = true;
        w.preferences.captureDocuments = true;
        // Read-only email stay
        observe(w, { app: "Microsoft Outlook", ownerID: "com.microsoft.Outlook", title: "Inbox", mailMode: "read" }, at(0), 0);
        observe(w, { app: "Microsoft Outlook", ownerID: "com.microsoft.Outlook", title: "Inbox", mailMode: "read" }, at(120), 0);
        // Switching to compose splits cleanly and records "composed"
        observe(w, { app: "Microsoft Outlook", ownerID: "com.microsoft.Outlook", title: "RE: Settlement", document: { name: "RE: Settlement", path: null, excerpt: null }, mailMode: "compose" }, at(125), 0);
        const composeID = w.currentActivity!.id;
        observe(w, { app: "Microsoft Outlook", ownerID: "com.microsoft.Outlook", title: "RE: Settlement", mailMode: "compose" }, at(140), 0); // 15s (under NOISE_SECONDS!)
        // Returning to read closes compose and lets us mark it "sent"
        observe(w, { app: "Microsoft Outlook", ownerID: "com.microsoft.Outlook", title: "Inbox", mailMode: "read" }, at(145), 0);
        expect(markActivityTrigger(w, composeID, "sent")).toBe(true);
        // Short Word save trigger (20s)
        observe(w, { app: "Microsoft Word", ownerID: "com.microsoft.Word", title: "Motion.docx", triggers: ["saved"] }, at(200), 0);
        observe(w, { app: "Microsoft Word", ownerID: "com.microsoft.Word", title: "Motion.docx" }, at(220), 0);
        closeActivity(w, at(220), "paused");

        expect(() => validate(w)).not.toThrow();
        const readOnly = w.activities.filter((a) => a.mailReadOnly);
        expect(readOnly.length).toBeGreaterThanOrEqual(1);
        const inbox = inboxOf(w.activities);
        // Read-only email is excluded from To review, while sub-minute compose+sent and Word save stay in stretches (not short).
        expect(inbox.stretches.map((s) => s.id)).toEqual([composeID, expect.any(String)]);
        expect(inbox.short).toEqual([]);
        expect(matterRequest(w)!.ids).not.toContain(readOnly[0].id);
        expect(syncRequest(w, "test").activities.map((a) => a.id)).not.toContain(readOnly[0].id);
        expect(w.activities.find((a) => a.id === composeID)?.triggers).toEqual(["composed", "sent"]);
    });
});
