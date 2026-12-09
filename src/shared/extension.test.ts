import { describe, expect, it } from "vitest";
import { clipImported, ensureFeed, accountOf } from "./feed";
import { hasUsefulContext } from "./matters";
import { BROWSER_OWNER_IDS, EXTENSION_BROWSER_OWNER_ID, SCREENSHOTS_MAX, SHOT_ERROR_MAX, clipBridgeToCall, dismissActivities, emptyWorkspace, ingestBrowserSegment, observe, isBrowser, isExcluded, prune, referencedScreenshots, seconds, validate, type Activity, type BrowserSegmentInput, type Workspace } from "./model";

// Browser sittings the Lawdie extension hands over on this computer (Chrome Native Messaging; src/main/extensionInbox.ts).

const EPOCH = 1_780_000_000_000;
const at = (s: number) => EPOCH + s * 1000;
const iso = (s: number) => new Date(at(s)).toISOString();
const ACTIVITY = "00000000-0000-4000-8000-000000000001";
const shot = (s: number, id = ACTIVITY) => `${id}-${at(s)}.jpg`;
const seg = (over: Partial<BrowserSegmentInput> = {}): BrowserSegmentInput => ({ id: "seg_AbC-123", startedAt: iso(0), endedAt: iso(600), seconds: 600, title: "Whitfield lease - Google Docs", url: "https://docs.google.com/document/d/abc/edit?usp=sharing#heading=h.1", ...over });

function workspace(prefs: Partial<Workspace["preferences"]> = {}): Workspace {
    const w = emptyWorkspace();
    Object.assign(w.preferences, { captureEnabled: true, captureTitles: true, captureScreenshots: true }, prefs);
    return w;
}

describe("a browser sitting from the extension", () => {
    it("is not one of the browsers this app leaves alone", () => {
        expect(isBrowser(EXTENSION_BROWSER_OWNER_ID)).toBe(false);
        expect(BROWSER_OWNER_IDS).not.toContain(EXTENSION_BROWSER_OWNER_ID);
    });

    it("becomes pending activity of this computer, with its screenshots, and the file still validates", () => {
        const w = workspace();
        const a = ingestBrowserSegment(w, seg(), [shot(5), shot(125)], ACTIVITY);
        expect(a).toEqual({
            id: ACTIVITY, app: "docs.google.com", ownerID: EXTENSION_BROWSER_OWNER_ID, extSegmentID: "seg_AbC-123", url: "https://docs.google.com/document/d/abc/edit",
            title: "Whitfield lease - Google Docs", startedAt: iso(0), endedAt: iso(600), endedBy: "switched", disposition: "pending", screenshots: [shot(5), shot(125)],
        });
        expect(w.activities).toEqual([a]);
        expect(a?.origin).toBeUndefined();
        expect(() => validate(w)).not.toThrow();
        expect([...referencedScreenshots(w)]).toEqual([shot(5), shot(125)]);
    });

    it("takes the extension's app name and how the sitting ended when given", () => {
        const w = workspace();
        const a = ingestBrowserSegment(w, seg({ app: "Google Docs", endedBy: "idle" }), [], ACTIVITY);
        expect(a).toMatchObject({ app: "Google Docs", endedBy: "idle" });
    });

    it("is not taken while capture is off", () => {
        const w = workspace({ captureEnabled: false });
        expect(ingestBrowserSegment(w, seg(), [shot(5)], ACTIVITY)).toBeNull();
        expect(w.activities).toEqual([]);
    });

    it("drops screenshots and the screenshot error while screenshots are off", () => {
        const w = workspace({ captureScreenshots: false });
        const a = ingestBrowserSegment(w, seg({ shotError: "tab not capturable" }), [shot(5)], ACTIVITY);
        expect(a).not.toBeNull();
        expect(a?.screenshots).toBeUndefined();
        expect(a?.shotError).toBeUndefined();
        expect(referencedScreenshots(w).size).toBe(0);
    });

    it("keeps only real screenshot names, each once, up to the limit", () => {
        const w = workspace();
        const many = Array.from({ length: SCREENSHOTS_MAX + 5 }, (_, i) => shot(i));
        const a = ingestBrowserSegment(w, seg(), [shot(1), shot(1), "../../etc/passwd", "shot-seg-1.jpg", ...many], ACTIVITY);
        expect(a?.screenshots).toHaveLength(SCREENSHOTS_MAX);
        expect(new Set(a?.screenshots).size).toBe(SCREENSHOTS_MAX);
        expect(() => validate(w)).not.toThrow();
    });

    it("says why there is no screenshot only when screenshots are on and none arrived", () => {
        const none = ingestBrowserSegment(workspace(), seg({ shotError: "  " + "x".repeat(300) }), [], ACTIVITY);
        expect(none?.shotError).toHaveLength(SHOT_ERROR_MAX);
        const some = ingestBrowserSegment(workspace(), seg({ shotError: "tab not capturable" }), [shot(5)], ACTIVITY);
        expect(some?.shotError).toBeUndefined();
    });

    it("leaves the title out while window titles are off, and keeps the site", () => {
        const w = workspace({ captureTitles: false });
        const a = ingestBrowserSegment(w, seg(), [], ACTIVITY);
        expect(a).toMatchObject({ title: null, app: "docs.google.com", url: "https://docs.google.com/document/d/abc/edit" });
    });

    it("is taken once: a replay of the same segment adds nothing", () => {
        const w = workspace();
        expect(ingestBrowserSegment(w, seg(), [], ACTIVITY)).not.toBeNull();
        expect(ingestBrowserSegment(w, seg({ title: "Again" }), [])).toBeNull();
        expect(w.activities).toHaveLength(1);
    });

    it("is not taken when Kiwi's feed already brought it in, even after that row is gone", () => {
        const imported = workspace();
        imported.activities.push({ id: "i1", origin: "browser", sourceKind: "browser", originRef: "seg_AbC-123", app: "Chrome", ownerID: "import:browser", title: null, startedAt: iso(0), endedAt: iso(600), endedBy: "imported", disposition: "pending" });
        expect(ingestBrowserSegment(imported, seg(), [])).toBeNull();

        const receipted = workspace();
        ensureFeed(receipted, accountOf("https://lawdie.co/kiwi-api", "user-1")).receipts["browser:seg_AbC-123"] = { activityID: "gone", endedAt: iso(600), disposition: "dismissed" };
        expect(ingestBrowserSegment(receipted, seg(), [])).toBeNull();
        expect(receipted.activities).toEqual([]);
    });

    it("refuses a segment that does not check out", () => {
        const refused: Partial<BrowserSegmentInput>[] = [
            { id: "../x" }, { id: "abc" }, { id: "a".repeat(65) }, { startedAt: "yesterday" }, { endedAt: "" }, { endedAt: iso(0) }, { endedAt: iso(-10) },
            { endedAt: iso(86_401) }, { url: null }, { url: "chrome://settings" }, { url: "file:///Users/me/secret.pdf" }, { url: "not a url" },
        ];
        for (const over of refused) {
            const w = workspace();
            expect(ingestBrowserSegment(w, seg(over), []), JSON.stringify(over)).toBeNull();
            expect(w.activities).toEqual([]);
        }
        expect(ingestBrowserSegment(workspace(), seg({ endedAt: iso(86_400) }), [])).not.toBeNull();
    });

    it("counts as this computer's time: it wins an overlap with imported time", () => {
        const w = workspace();
        w.activities.push({ id: "i1", origin: "kiwi", sourceKind: "chat", originRef: "chat-1", app: "Kiwi", ownerID: "import:chat", title: null, startedAt: iso(0), endedAt: iso(900), endedBy: "imported", disposition: "pending" });
        ingestBrowserSegment(w, seg(), [], ACTIVITY);
        clipImported(w, at(3600));
        expect(w.activities.find((a) => a.id === "i1")?.sittings).toEqual([{ startedAt: iso(600), endedAt: iso(900) }]);
    });

    it("validate refuses an extension id that could be a path", () => {
        const w = workspace();
        const a = ingestBrowserSegment(w, seg(), [], ACTIVITY)!;
        a.extSegmentID = "../seg";
        expect(() => validate(w)).toThrow();
    });
});

describe("the extension's pages as a private app", () => {
    it("takes nothing while extension:browser is excluded: no time, title, address or screenshot", () => {
        const w = workspace({ excludedOwnerIDs: [EXTENSION_BROWSER_OWNER_ID] });
        expect(isExcluded(w.preferences, EXTENSION_BROWSER_OWNER_ID)).toBe(true);
        expect(ingestBrowserSegment(w, seg(), [shot(5)], ACTIVITY)).toBeNull();
        expect(w.activities).toEqual([]);
        expect(w.extReceipts).toBeUndefined();
        expect(referencedScreenshots(w).size).toBe(0);
        // Taken off the list again, later sittings come in.
        w.preferences.excludedOwnerIDs = [];
        expect(ingestBrowserSegment(w, seg(), [shot(5)], ACTIVITY)).not.toBeNull();
    });
});

describe("a receipt for every sitting decided", () => {
    it("outlives the row: dismissed and pruned, a replay does not bring it back", () => {
        const w = workspace();
        const a = ingestBrowserSegment(w, seg(), [], ACTIVITY)!;
        expect(w.extReceipts).toEqual({ "seg_AbC-123": iso(600) });
        expect(() => validate(w)).not.toThrow();
        dismissActivities(w, [a.id], at(700));
        prune(w, at(700) + 400 * 86_400_000);
        expect(w.activities).toEqual([]);
        expect(w.extReceipts).toEqual({ "seg_AbC-123": iso(600) });
        expect(ingestBrowserSegment(w, seg(), [shot(5)])).toBeNull();
        expect(w.activities).toEqual([]);
    });

    it("is not written for a sitting that was refused", () => {
        const off = workspace({ captureEnabled: false });
        ingestBrowserSegment(off, seg(), []);
        expect(off.extReceipts).toBeUndefined();
        const bad = workspace();
        ingestBrowserSegment(bad, seg({ url: "chrome://settings" }), []);
        expect(bad.extReceipts).toBeUndefined();
    });

    it("validate refuses a receipt whose id could be a path, or whose time is not one", () => {
        const w = workspace();
        w.extReceipts = { "../seg": iso(600) };
        expect(() => validate(w)).toThrow();
        w.extReceipts = { "seg_AbC-123": "yesterday" };
        expect(() => validate(w)).toThrow();
        (w as { extReceipts?: unknown }).extReceipts = [];
        expect(() => validate(w)).toThrow();
        w.extReceipts = { "seg_AbC-123": iso(600) };
        expect(() => validate(w)).not.toThrow();
    });
});

describe("a call captured at the same time", () => {
    const call = (from: number, to: number, over: Partial<Activity> = {}): Activity => ({ id: "call-" + from, app: "Zoom", ownerID: "us.zoom.xos", title: null, startedAt: iso(from), endedAt: iso(to), endedBy: "switched", disposition: "pending", ...over });

    it("takes the whole sitting when it covers it: a receipt, no activity, no screenshots", () => {
        const w = workspace();
        w.activities.push(call(-60, 660));
        expect(ingestBrowserSegment(w, seg(), [shot(5)], ACTIVITY)).toBeNull();
        expect(w.activities).toHaveLength(1);
        expect(w.extReceipts).toEqual({ "seg_AbC-123": iso(600) });
        expect(referencedScreenshots(w).size).toBe(0);
        expect(ingestBrowserSegment(w, seg(), [])).toBeNull();
        expect(() => validate(w)).not.toThrow();
    });

    it("leaves what a finished call did not cover, with only the screenshots taken then", () => {
        const w = workspace();
        w.activities.push(call(200, 400));
        const a = ingestBrowserSegment(w, seg(), [shot(5), shot(300), shot(500)], ACTIVITY)!;
        expect(a).toMatchObject({ startedAt: iso(0), endedAt: iso(600), sittings: [{ startedAt: iso(0), endedAt: iso(200) }, { startedAt: iso(400), endedAt: iso(600) }], screenshots: [shot(5), shot(500)] });
        expect(seconds(a)).toBe(400);
        expect(() => validate(w)).not.toThrow();
    });

    it("moves the start past a call that was on when the page opened", () => {
        const w = workspace();
        w.activities.push(call(-100, 150));
        const a = ingestBrowserSegment(w, seg(), [shot(5), shot(300)], ACTIVITY)!;
        expect(a).toMatchObject({ startedAt: iso(150), endedAt: iso(600), sittings: [{ startedAt: iso(150), endedAt: iso(600) }], screenshots: [shot(300)] });
    });

    it("counts the call still in progress", () => {
        const w = workspace();
        w.currentActivity = call(450, 900);
        const a = ingestBrowserSegment(w, seg({ shotError: "tab not capturable" }), [shot(500)], ACTIVITY)!;
        expect(a).toMatchObject({ startedAt: iso(0), endedAt: iso(450), sittings: [{ startedAt: iso(0), endedAt: iso(450) }], shotError: "tab not capturable" });
        expect(a.screenshots).toBeUndefined();
    });

    it("drops a remnant under a second", () => {
        const w = workspace();
        w.activities.push(call(0.5, 600));
        expect(ingestBrowserSegment(w, seg(), [], ACTIVITY)).toBeNull();
        expect(w.extReceipts).toEqual({ "seg_AbC-123": iso(600) });
    });

    it("is not clipped by other apps, or by a call that only came through Kiwi", () => {
        const w = workspace();
        w.activities.push(call(200, 400, { ownerID: "com.microsoft.Word", app: "Word" }), call(100, 300, { id: "imported", origin: "kiwi", sourceKind: "chat", originRef: "c1" }));
        const a = ingestBrowserSegment(w, seg(), [shot(250)], ACTIVITY)!;
        expect(a.sittings).toBeUndefined();
        expect(a).toMatchObject({ startedAt: iso(0), endedAt: iso(600), screenshots: [shot(250)] });
    });
});

describe("a call that goes on after a browser sitting arrived", () => {
    const zoom = { app: "Zoom", ownerID: "us.zoom.xos", title: null, call: true };
    const word = { app: "Word", ownerID: "com.microsoft.Word", title: null };
    const call = (from: number, to: number): Activity => ({ id: "call-1", app: "Zoom", ownerID: "us.zoom.xos", title: null, startedAt: iso(from), endedAt: iso(to), endedBy: "switched", disposition: "pending" });
    /** The call was last sampled at :55; a sitting that ended at :59 arrives before the :00 sample. */
    function arrived(over: Partial<BrowserSegmentInput> = {}, shots = [shot(40), shot(57)]): Workspace {
        const w = workspace();
        w.currentActivity = call(0, 55);
        const a = ingestBrowserSegment(w, seg({ startedAt: iso(30), endedAt: iso(59), ...over }), shots, ACTIVITY)!;
        expect(a).toMatchObject({ startedAt: iso(55), sittings: [{ startedAt: iso(55), endedAt: over.endedAt ?? iso(59) }] });
        expect(a.screenshots).toContain(shot(57));
        expect(a.screenshots).not.toContain(shot(40));
        return w;
    }

    it("gives up the seconds the next sample counts for the call: wholly covered, it goes and its receipt stays", () => {
        const w = arrived();
        observe(w, zoom, at(60), 0);
        expect(w.currentActivity).toMatchObject({ id: "call-1", endedAt: iso(60) });
        expect(w.activities).toEqual([]);
        expect(referencedScreenshots(w).size).toBe(0);
        expect(w.extReceipts).toEqual({ "seg_AbC-123": iso(59) });
        expect(ingestBrowserSegment(w, seg({ startedAt: iso(30), endedAt: iso(59) }), [shot(57)])).toBeNull();
        expect(w.activities).toEqual([]);
        expect(() => validate(w)).not.toThrow();
    });

    it("does the same when the sample ends the call past the sitting", () => {
        const w = arrived();
        observe(w, word, at(60), 0);
        expect(w.activities.map((a) => [a.id, a.endedAt])).toEqual([["call-1", iso(60)]]);
        expect(referencedScreenshots(w).size).toBe(0);
        expect(w.extReceipts).toEqual({ "seg_AbC-123": iso(59) });
    });

    it("keeps what the call still does not cover, with only the screenshots taken then", () => {
        const w = arrived({ endedAt: iso(62) }, [shot(40), shot(57), shot(61)]);
        observe(w, zoom, at(60), 0);
        expect(w.activities).toHaveLength(1);
        expect(w.activities[0]).toMatchObject({ id: ACTIVITY, startedAt: iso(60), endedAt: iso(62), sittings: [{ startedAt: iso(60), endedAt: iso(62) }], screenshots: [shot(61)] });
        expect(seconds(w.activities[0])).toBe(2);
        expect(w.extReceipts).toEqual({ "seg_AbC-123": iso(62) });
        expect(() => validate(w)).not.toThrow();
    });

    it("leaves a sitting alone when the call was not seen any further, or was already reviewed", () => {
        const gone = arrived();
        // Ten minutes unobserved: the call ends where it was last seen, at :55.
        observe(gone, zoom, at(700), 0);
        expect(gone.activities.find((a) => a.id === ACTIVITY)).toMatchObject({ startedAt: iso(55), endedAt: iso(59), screenshots: [shot(57)] });
        const reviewed = arrived();
        dismissActivities(reviewed, [ACTIVITY], at(59));
        observe(reviewed, zoom, at(60), 0);
        expect(reviewed.activities.find((a) => a.id === ACTIVITY)).toMatchObject({ startedAt: iso(55), endedAt: iso(59) });
    });

    it("is not clipped by an app that is no call", () => {
        const w = workspace();
        w.currentActivity = { ...call(0, 55), ownerID: "com.microsoft.Word", app: "Word" };
        ingestBrowserSegment(w, seg({ startedAt: iso(30), endedAt: iso(59) }), [shot(57)], ACTIVITY);
        observe(w, word, at(60), 0);
        expect(w.activities.find((a) => a.id === ACTIVITY)).toMatchObject({ startedAt: iso(30), endedAt: iso(59), screenshots: [shot(57)] });
    });

    it("clipBridgeToCall leaves an untouched sitting exactly as it was", () => {
        const a: Activity = { id: ACTIVITY, app: "docs.google.com", ownerID: EXTENSION_BROWSER_OWNER_ID, title: null, startedAt: iso(0), endedAt: iso(600), endedBy: "switched", disposition: "pending", screenshots: [shot(700)] };
        const was = structuredClone(a);
        expect(clipBridgeToCall(a, [{ startedAt: iso(600), endedAt: iso(900) }])).toBe(true);
        expect(a).toEqual(was);
        expect(clipBridgeToCall(a, [{ startedAt: iso(-5), endedAt: iso(599.5) }])).toBe(false);
    });
});

describe("whether a browser sitting is worth reviewing", () => {
    const blank = (over: Partial<Activity> = {}): Activity => ({ id: ACTIVITY, app: "Browser", ownerID: EXTENSION_BROWSER_OWNER_ID, title: null, startedAt: iso(0), endedAt: iso(600), endedBy: "switched", disposition: "pending", ...over });

    it("is shown with a page address, a screenshot or a title that says something", () => {
        const titlesOff = ingestBrowserSegment(workspace({ captureTitles: false, captureScreenshots: false }), seg(), [], ACTIVITY)!;
        expect(hasUsefulContext(titlesOff)).toBe(true);
        expect(hasUsefulContext(blank({ screenshots: [shot(5)] }))).toBe(true);
        expect(hasUsefulContext(blank({ title: "Whitfield lease - Google Docs" }))).toBe(true);
    });

    it("is suppressed like any other sitting when it says nothing at all", () => {
        expect(hasUsefulContext(blank())).toBe(false);
        expect(hasUsefulContext(blank({ title: "   " }))).toBe(false);
        expect(hasUsefulContext(blank({ title: "Browser" }))).toBe(hasUsefulContext({ ...blank({ title: "Word" }), app: "Word", ownerID: "com.microsoft.Word" }));
    });
});
