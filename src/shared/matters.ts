/* Matters: what a person was working on, named by a model from what capture saw, so the
   inbox reviews a matter's day — Outlook, Word and Acrobat together — instead of one row
   per document per app. Kiwi asks its server-side model (POST /desktop-time/matters,
   kiwi/backend/src/lib/desktopMatters.ts holds the prompt) over the device token, so no
   one enters a key. Pure: what is sent, the answer's validation and the grouping live
   here and are tested; the call is src/main/matters.ts.

   The app owns the name. A destination (Kiwi, the CRM) gets it as the kept entry's
   project and decides which of its own matters that is. Only closed, pending activity
   that has something to read (a title or a document) is ever sent; never the segment in
   progress, never kept or dismissed time. A person's answer is never overwritten. */

import { duration, spanLabel } from "./format";
import { callApp } from "./calls";
import { hasMeaningfulTitle } from "./captureSignals";
import { DRAFT_MAX, INSIGHT_MAX, MANUAL_OWNER_ID, MATTER_MAX, NOISE_SECONDS, PERSONAL, isAdmin, endedText, idleSeconds, intervals, isMail, isPersonal, project, seconds as entrySeconds, stretchesOf, descriptionOf, draftOf, uuid, type Activity, type Draft, type Interval, type Preferences, type Stretch, type Workspace } from "./model";

/** Activities per request (Kiwi's limit); the rest wait for the next round. */
export const MATTER_BATCH = 150;
/** Corrections shown to the model as examples of how this person names matters. */
export const MATTER_EXAMPLES = 40;

const ms = (iso: string) => Date.parse(iso);
const spanSeconds = entrySeconds;
const localDayOf = (isoText: string): string => { const d = new Date(isoText); return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`; };
export const readable = (a: Activity): boolean =>
    !!(a.meeting || a.screenText?.trim() || a.summary?.text?.trim() || a.document?.excerpt?.trim() || a.document?.path?.trim() || hasMeaningfulTitle(a.document?.name, a.app) || hasMeaningfulTitle(a.title, a.app));

/**
 * True when a sitting has at least one screenshot or useful context for review (readable document/title/text,
 * draft/description/URL, calendar meeting, call app, manual entry, person-assigned matter, or merge link).
 * Sittings lacking all of these add zero review value and are suppressed from To review.
 */
export function hasUsefulContext(a: Activity): boolean {
    if ((a.screenshots?.length ?? 0) > 0) return true;
    if (readable(a)) return true;
    if (a.description?.trim() || a.draft?.text?.trim() || a.url?.trim()) return true;
    if (a.ownerID === MANUAL_OWNER_ID || a.ownerID.startsWith("calendar:") || callApp(a.ownerID)) return true;
    if (a.matterBy === "person" || !!a.mergeKey) return true;
    return false;
}

/** Pending activities never asked about, with something to read (title, document or on-screen text), oldest first. */
export function unnamed(w: Workspace): Activity[] {
    return w.activities.filter((a) => a.disposition === "pending" && !a.mailReadOnly && a.matter === undefined && !a.kiwiProjectID && readable(a)).sort((a, b) => ms(a.startedAt) - ms(b.startedAt));
}

/** Matter names already in use: open projects and names on activity, so the model reuses them exactly. */
export function knownMatters(w: Workspace): string[] {
    const names = new Map<string, string>();
    for (const p of w.projects) if (!p.archived && p.name.trim()) names.set(p.name.trim().toLowerCase(), p.name.trim());
    for (const a of w.activities) if (a.matter) names.set(a.matter.toLowerCase(), names.get(a.matter.toLowerCase()) ?? a.matter);
    return [...names.values()].sort((a, b) => a.localeCompare(b));
}

export const describe = (a: Activity) => ({
    app: a.app,
    // A meeting's subject says more than a call window's title; its other invitees often name the client.
    title: a.meeting?.subject ?? a.title,
    ...(a.meeting?.with.length ? { meeting_with: a.meeting.with } : {}),
    document: a.document?.name ?? null,
    path: a.document?.path ?? null,
    excerpt: a.document?.excerpt ?? null,
    screen_text: a.screenText ?? null,
    // The sitting's one-line summary (src/shared/summaries.ts), when Kiwi has written one.
    ...(a.summary ? { summary: a.summary.text } : {}),
});

/** The wire body of POST /desktop-time/matters; cleanMattersBody() in Kiwi is the other half. */
export type MattersBody = {
    activities: (ReturnType<typeof describe> & { id: string; started_at: string; seconds: number })[];
    known_matters: string[];
    examples: (ReturnType<typeof describe> & { matter: string | null })[];
};
export type MatterRequest = { ids: string[]; body: MattersBody };

/** The next batch to ask about, or null when there is nothing to ask. */
export function matterRequest(w: Workspace, batch = MATTER_BATCH, skip: ReadonlySet<string> = new Set()): MatterRequest | null {
    // `skip`: activities Kiwi could not answer for this run, so the ones after them are still asked.
    const ask = unnamed(w).filter((a) => !skip.has(a.id)).slice(0, batch);
    if (!ask.length) return null;
    const examples = w.activities
        .filter((a) => a.matterBy === "person" && readable(a))
        .sort((a, b) => ms(b.endedAt) - ms(a.endedAt))
        .slice(0, MATTER_EXAMPLES)
        .map((a) => ({ ...describe(a), matter: a.matter ?? null }));
    const activities = ask.map((a) => ({ id: a.id, ...describe(a), started_at: a.startedAt, seconds: Math.round(spanSeconds(a)) }));
    return { ids: ask.map((a) => a.id), body: { known_matters: knownMatters(w), examples, activities } };
}

/**
 * Apply the model's answer to the activities it was asked about. An answer without an
 * assignments list changes nothing (they are asked again next round); a malformed item is
 * ignored; an id it was not asked about, or one a person has named meanwhile, is left
 * alone. Every other asked id ends up answered (null when the model skipped it), so
 * nothing is asked twice. Returns how many got a name.
 */
export function applyMatters(w: Workspace, askedIDs: string[], answer: unknown): number {
    const asked = new Set(askedIDs);
    const given = new Map<string, string | null>();
    const list = (answer as { assignments?: unknown } | null)?.assignments;
    if (!Array.isArray(list)) return 0;
    for (const item of list) {
        const id = (item as { activity_id?: unknown })?.activity_id;
        const raw = (item as { matter?: unknown })?.matter;
        if (typeof id !== "string" || !asked.has(id)) continue;
        const name = typeof raw === "string" ? raw.replace(/\s+/g, " ").trim().slice(0, MATTER_MAX) : "";
        given.set(id, name || null);
    }
    // One spelling per matter: a name that differs from a known one only in case takes the known one.
    const canonical = new Map(knownMatters(w).map((n) => [n.toLowerCase(), n]));
    let named = 0;
    for (const a of w.activities) {
        if (!asked.has(a.id) || a.matterBy === "person" || a.kiwiProjectID || a.disposition !== "pending") continue;
        const name = given.get(a.id) ?? null;
        // Non-billable admin is the person's call, by its button: the model never puts time there (not offered yet, 2026-12-04).
        // Nor personal, any more: a model that still answers "Personal" leaves the time on no matter, to be dismissed or kept.
        a.matter = name && !isAdmin(name) && !isPersonal(name) ? canonical.get(name.toLowerCase()) ?? name : null;
        a.matterBy = "ai";
        // The name of a Kiwi matter carries its id, so the row joins imported time on that
        // matter and a keep links the project (the prompt offers Kiwi's matters first).
        // Two Kiwi matters of that name: the row keeps the name and waits for a person to say which.
        const remotes = a.matter && !isPersonal(a.matter) ? (w.feed?.matters ?? []).filter((m) => m.name.trim().toLowerCase() === a.matter!.trim().toLowerCase()) : [];
        if (remotes.length === 1) a.kiwiProjectID = remotes[0].id;
        if (a.matter) named += 1;
    }
    return named;
}

// ---------------------------------------------------------------------------
// The inbox: a matter's day as one row
// ---------------------------------------------------------------------------

export type MatterDocument = { name: string; app: string; activityIDs: string[]; seconds: number };

export type MatterGroup = {
    /** Stable while pending: the day and the matter. */
    id: string;
    matter: string;
    projectID?: string;
    kiwiProjectID?: string;
    activityIDs: string[];
    startedAt: string;
    endedAt: string;
    seconds: number;
    sittings: number;
    apps: string[];
    /** What was open, most time first. */
    documents: MatterDocument[];
    /** The first AI draft among its sittings. */
    draft: Draft | null;
};

/** Up to this many characters of a document's or window's text under an item. */
const ITEM_TEXT_MAX = 160;

/** The lines an item of several sittings shows: each distinct summary, in order, at most `max`. */
export function itemSummaries(items: readonly Pick<Activity, "startedAt" | "summary">[], max = 3): string[] {
    const out: string[] = [];
    for (const a of [...items].sort((x, y) => ms(x.startedAt) - ms(y.startedAt))) {
        const t = a.summary?.text;
        if (t && !out.some((o) => o.toLowerCase() === t.toLowerCase())) out.push(t);
    }
    return out.slice(0, max);
}

/** Up to this many characters of a sitting's text when it stands in for a summary on the sitting's line. */
const LINE_TEXT_MAX = 140;

/**
 * A sitting's line (2026-11-22: "it should be like switched to excel - summary"): "Switched to Excel" (`lead`) and what the work
 * was: the AI summaries of its sittings, else the text capture read of it (Excel's cells, the Word paragraph, the slide,
 * the on-screen text) cut to a line, else nothing. `fromText` says the line is the captured text, not a summary.
 */
export function sittingLine(items: readonly Activity[]): { lead: string; what: string[]; fromText: boolean } {
    const sorted = [...items].sort((a, b) => ms(a.startedAt) - ms(b.startedAt));
    const first = sorted[0];
    // Time not switched to on this computer (added by hand, from the calendar, brought in from Kiwi) is named as itself.
    const lead = !first ? "" : first.ownerID === MANUAL_OWNER_ID || first.origin || first.ownerID.startsWith("calendar:") ? first.app : `Switched to ${first.app}`;
    const summaries = itemSummaries(sorted);
    if (summaries.length) return { lead, what: summaries, fromText: false };
    const seen = sorted.map((a) => (a.document?.excerpt || a.screenText || "").replace(/\s+/g, " ").trim()).find(Boolean)
        ?? sorted.map((a) => (a.document?.name || a.title || "").replace(/\s+/g, " ").trim()).find((t) => t && t.toLowerCase() !== first.app.toLowerCase());
    return { lead, what: seen ? [seen.length > LINE_TEXT_MAX ? `${seen.slice(0, LINE_TEXT_MAX - 1).trimEnd()}…` : seen] : [], fromText: !!seen };
}

const OFFICE_IDS = /^com\.microsoft\.(word|excel|powerpoint|outlook)$|(^|[\\/])(winword|excel|powerpnt|outlook|olk)\.exe$/i;

/**
 * When a sitting has nothing to say what it was, the switches in Settings → Capture that would have said it, by their
 * labels there; empty when it has something, or when nothing more could be read (imported or calendar time, a call,
 * time added by hand, or every switch already on).
 */
export function captureHint(p: Pick<Preferences, "captureDocuments" | "captureScreenText" | "captureScreenshots" | "suggestMatters">, items: readonly Activity[]): string[] {
    const first = items[0];
    if (!first || sittingLine(items).what.length || first.origin || first.meeting || first.ownerID === MANUAL_OWNER_ID || first.ownerID.startsWith("calendar:") || callApp(first.ownerID)) return [];
    const office = OFFICE_IDS.test(first.ownerID);
    return [
        ...(office && !p.captureDocuments ? ["Read Office document details"] : []),
        ...(!office && !p.captureScreenText ? ["Read on-screen text"] : []),
        ...(p.captureScreenshots !== true ? ["Take screenshots"] : []),
        ...(!p.suggestMatters ? ["AI suggestions"] : []),
    ];
}

/**
 * What one item inside a matter's row shows of the work (2026-11-06, "a brief description of
 * what happened inside the app"): what it was (a document's folder, an email, a call, a web
 * page's site, a chat), some of its text (the Office excerpt or the on-screen text, when those
 * are switched on), when it was, where the time went next, and idle time flagged on it.
 */
export function describeItem(items: readonly Activity[], all: readonly Activity[] = [], opts: { /** Leave the times out: the row shows them as controls. */ noSpan?: boolean } = {}): { facts: string; text: string | null } {
    const sorted = [...items].sort((a, b) => ms(a.startedAt) - ms(b.startedAt));
    const first = sorted[0];
    if (!first) return { facts: "", text: null };
    const parts: string[] = [];
    const mail = first.sourceKind === "email" || isMail(first.ownerID);
    const call = callApp(first.ownerID);
    const host = (url: string | undefined): string | null => { try { return url ? new URL(url).hostname.replace(/^www\./, "") || null : null; } catch { return null; } };
    const who = first.meeting?.with ?? [];
    const withText = who.length ? ` with ${who.slice(0, 2).join(", ")}${who.length > 2 ? ` and ${who.length - 2} more` : ""}` : "";
    // A calendar row's ending already says it was on the calendar, not this computer.
    if (first.meeting) parts.push(`${call ? "a call" : "a meeting"}${withText}`);
    else if (call) parts.push("a call");
    else if (mail) parts.push("email");
    else if (first.document?.path) { const folder = first.document.path.replace(/[\\/][^\\/]*$/, "").split(/[\\/]/).filter(Boolean).pop(); if (folder) parts.push(`in ${folder}`); }
    else if (first.document) parts.push("unsaved");
    else if (first.url) { const h = host(first.url); if (h) parts.push(h); }
    else if (first.sourceKind === "chat") parts.push("chat");
    // The text seen: the first sitting with some, so the item says what the work was about.
    const seen = sorted.map((a) => (a.document?.excerpt || a.screenText || "").replace(/\s+/g, " ").trim()).find(Boolean);
    const text = seen ? (seen.length > ITEM_TEXT_MAX ? `“${seen.slice(0, ITEM_TEXT_MAX - 1).trimEnd()}…”` : `“${seen}”`) : null;
    const spans = sorted.flatMap((a) => intervals(a)).sort((a, b) => ms(a.startedAt) - ms(b.startedAt));
    if (!opts.noSpan) parts.push(spanLabel(spans[0].startedAt, spans[spans.length - 1].endedAt, spans.length));
    // Where the time went next, unless it was to another app here: that is the next sitting's own line ("Switched to
    // Outlook — …", sittingLine). A browser, the lock screen, a pause or the calendar is still said.
    const next = endedText(sorted[sorted.length - 1], all);
    if (next && !next.startsWith("switched to ")) parts.push(next);
    const idle = idleSeconds(sorted);
    if (idle >= 60) parts.push(`${Math.round(idle / 60)} min idle`);
    if (sorted.some((x) => x.timeEdited)) parts.push("time changed by you");
    return { facts: parts.join(" · "), text };
}

/** A matter's day as a stretch: for the keep sheet, and for a day too short to be its own row. */
export const matterStretch = (g: MatterGroup): Stretch => ({ id: g.id, app: g.apps.join(", "), ownerID: "", name: g.matter, document: null, activityIDs: g.activityIDs, startedAt: g.startedAt, endedAt: g.endedAt, seconds: g.seconds, sittings: g.sittings, endedBy: "", draft: g.draft });

/**
 * Pending activity as the inbox shows it: one group per matter per day (oldest first),
 * however short its sittings, since four seconds on the right matter is still that
 * matter's time; everything without a matter as stretches, as before. A matter whose
 * whole day is under NOISE_SECONDS is a brief touch, not billable time, and goes with the
 * short hops (2026-10-22: "sub-minute entries are not useful for billing"). Personal time
 * is its own list, whatever its length: it is not work to review.
 */
export function inboxOf(activities: readonly Activity[]): { groups: MatterGroup[]; stretches: Stretch[]; short: Stretch[]; suppressed: Stretch[]; personal: MatterGroup[] } {
    const pending = activities.filter((a) => a.disposition === "pending" && !a.mailReadOnly).sort((a, b) => ms(a.startedAt) - ms(b.startedAt));
    const byID = new Map(pending.map((a) => [a.id, a]));
    const rowHasContext = (ids: readonly string[]): boolean => ids.some((id) => {
        const a = byID.get(id);
        return !!a && hasUsefulContext(a);
    });
    const byKey = new Map<string, MatterGroup>();
    const triggeredKeys = new Set<string>();
    const rest: Activity[] = [];
    // A name that any pending row ties to a Kiwi matter stands for that matter everywhere,
    // so a row named by the model and one imported with the id make one group.
    const kiwiByName = new Map<string, string>();
    for (const a of pending) if (a.matter && a.kiwiProjectID) kiwiByName.set(a.matter.toLowerCase(), a.kiwiProjectID);
    for (const a of pending) {
        if (!a.matter) { rest.push(a); continue; }
        const kiwiID = a.kiwiProjectID ?? kiwiByName.get(a.matter.toLowerCase());
        // Time merged with a kept entry is one row, within its day: a row is never two days' time (2026-12-04).
        const key = a.mergeKey ? `merge:${a.mergeKey}\n${localDayOf(a.startedAt)}` : `${localDayOf(a.startedAt)}\n${isPersonal(a.matter) ? "personal" : kiwiID ? `kiwi:${kiwiID}` : a.projectID ? `local:${a.projectID}` : a.matter.toLowerCase()}`;
        let g = byKey.get(key);
        if (!g) {
            // The row's id is its day and matter, not its first sitting: dismissing or moving that sitting leaves the row open and ticked.
            g = { id: `${key}:matter`, matter: a.matter, projectID: a.projectID, kiwiProjectID: kiwiID, activityIDs: [], startedAt: a.startedAt, endedAt: a.endedAt, seconds: 0, sittings: 0, apps: [], documents: [], draft: null };
            byKey.set(key, g);
        }
        if (a.triggers?.length) triggeredKeys.add(g.id);
        g.activityIDs.push(a.id);
        if (ms(a.endedAt) > ms(g.endedAt)) g.endedAt = a.endedAt;
        g.seconds += spanSeconds(a);
        g.sittings += 1;
        if (!g.apps.includes(a.app)) g.apps.push(a.app);
        const name = a.document?.name ?? a.title ?? a.app;
        let doc = g.documents.find((d) => d.name === name && d.app === a.app);
        if (!doc) { doc = { name, app: a.app, activityIDs: [], seconds: 0 }; g.documents.push(doc); }
        doc.activityIDs.push(a.id);
        doc.seconds += spanSeconds(a);
    }
    // A row's draft is the one written for these sittings; a stale one is not it (draftOf).
    for (const g of byKey.values()) g.draft = draftOf(g.activityIDs.map((id) => byID.get(id))).draft;
    const all = [...byKey.values()].sort((x, y) => ms(x.startedAt) - ms(y.startedAt));
    // `g.documents` stays in chronological order of first sitting (`pending` was sorted oldest-first).
    const { stretches, short } = stretchesOf(rest);
    const work = all.filter((g) => !isPersonal(g.matter));
    const keepsGroup = (g: MatterGroup): boolean => g.seconds >= NOISE_SECONDS || triggeredKeys.has(g.id);
    const suppressedGroups = work.filter((g) => !rowHasContext(g.activityIDs)).map(matterStretch);
    const contextualWork = work.filter((g) => rowHasContext(g.activityIDs));
    const brief = contextualWork.filter((g) => !keepsGroup(g)).map(matterStretch);
    const visibleStretches = stretches.filter((st) => rowHasContext(st.activityIDs));
    const suppressedStretches = stretches.filter((st) => !rowHasContext(st.activityIDs));
    return {
        groups: contextualWork.filter(keepsGroup),
        stretches: visibleStretches,
        short: [...brief, ...short].sort((x, y) => ms(x.startedAt) - ms(y.startedAt)),
        suppressed: [...suppressedGroups, ...suppressedStretches].sort((x, y) => ms(x.startedAt) - ms(y.startedAt)),
        personal: all.filter((g) => isPersonal(g.matter)),
    };
}

export type FoldedSittings<T> = { kind: "item"; item: T } | { kind: "brief"; items: T[]; seconds: number };

/** Collapse consecutive runs of 2+ brief sittings (without losing total duration) while keeping single brief sittings separate. */
export function foldBriefSittings<T extends Interval>(items: readonly T[], isBrief: (item: T) => boolean): FoldedSittings<T>[] {
    const ordered = [...items].sort((a, b) => ms(a.startedAt) - ms(b.startedAt));
    const out: FoldedSittings<T>[] = [];
    let run: T[] = [];
    const flush = (): void => {
        if (!run.length) return;
        if (run.length === 1) out.push({ kind: "item", item: run[0] });
        else out.push({ kind: "brief", items: run, seconds: run.reduce((n, x) => n + Math.max(0, (ms(x.endedAt) - ms(x.startedAt)) / 1000), 0) });
        run = [];
    };
    for (const item of ordered) {
        if (isBrief(item)) run.push(item);
        else { flush(); out.push({ kind: "item", item }); }
    }
    flush();
    return out;
}

const MINUTE_MS = 60_000;

/**
 * A row's sittings as the lines of times a screen lists, which it prints to the minute: sittings under a minute apart
 * are one line, and a line that would start and end in the same minute is not listed (2026-12-31: "2:56–2:56" three
 * times over told nobody anything). Each line names what it stands for (`of`) and how long that was (`seconds`: the
 * time worked, not the line's length, which has the gaps in it). For showing only; what is kept is still every sitting.
 */
export function sittingLines<T extends Interval>(items: readonly T[]): (Interval & { of: T[]; seconds: number })[] {
    const out: (Interval & { of: T[]; seconds: number })[] = [];
    for (const i of [...items].sort((a, b) => ms(a.startedAt) - ms(b.startedAt))) {
        const last = out[out.length - 1];
        const seconds = (ms(i.endedAt) - ms(i.startedAt)) / 1000;
        if (last && ms(i.startedAt) - ms(last.endedAt) < MINUTE_MS) { last.of.push(i); last.seconds += seconds; if (ms(i.endedAt) > ms(last.endedAt)) last.endedAt = i.endedAt; }
        else out.push({ startedAt: i.startedAt, endedAt: i.endedAt, of: [i], seconds });
    }
    return out.filter((i) => Math.floor(ms(i.startedAt) / MINUTE_MS) !== Math.floor(ms(i.endedAt) / MINUTE_MS));
}

/**
 * The sittings one listed line stands for, by id, so the line can be dismissed: null when there is none, or when one
 * of them has time outside the line (the times were narrowed, idle left out), since dismissing takes the whole sitting.
 * A joined line is judged part by part (`of`): a sitting between two parts that shares no time with either is not the
 * line's, and one that spans two parts has time between them that was left out of the row (already kept), so no dismiss.
 */
export function lineSittings(line: Interval & { of?: readonly Interval[] }, sittings: readonly Activity[]): string[] | null {
    const parts = line.of ?? [line];
    const within = (i: Interval): boolean => parts.some((p) => ms(i.startedAt) >= ms(p.startedAt) && ms(i.endedAt) <= ms(p.endedAt));
    const touching = sittings.filter((a) => intervals(a).some((i) => parts.some((p) => ms(i.startedAt) < ms(p.endedAt) && ms(i.endedAt) > ms(p.startedAt))));
    return touching.length && touching.every((a) => intervals(a).every(within)) ? touching.map((a) => a.id) : null;
}

/** What the inbox asks a person to review: matter groups and the stretches outside them. */
export const toReview = (activities: readonly Activity[]): number => { const i = inboxOf(activities); return i.groups.length + i.stretches.length; };

// ---------------------------------------------------------------------------
// Drafts: a billing description for each row waiting in review
// (POST /desktop-time/drafts; kiwi/backend/src/lib/desktopDrafts.ts is the other half)
// ---------------------------------------------------------------------------

/** Rows per request, and a row's activities sent at most. */
export const DRAFT_BATCH = 30;
const DRAFT_ACTIVITIES = 60;
const DRAFT_EXAMPLES = 20;

/** One row of the review inbox: a matter's day, or a stretch outside any matter. Its id is its first activity's. */
export type ReviewRow = { id: string; matter: string | null; activityIDs: string[]; seconds: number };

export type DraftsBody = {
    groups: { id: string; matter: string | null; seconds: number; activities: (ReturnType<typeof describe> & { seconds: number })[] }[];
    examples: { matter: string | null; description: string }[];
};

/** Every row the inbox shows (short hops aside), as the drafts request sees them. */
export function reviewRows(activities: readonly Activity[]): ReviewRow[] {
    const { groups, stretches } = inboxOf(activities);
    return [
        ...groups.map((g) => ({ id: g.activityIDs[0], matter: g.matter, activityIDs: g.activityIDs, seconds: g.seconds })),
        ...stretches.map((st) => ({ id: st.activityIDs[0], matter: null, activityIDs: st.activityIDs, seconds: st.seconds })),
    ];
}

/**
 * The rows that need a draft: something to read, and more than a quarter of their time
 * not yet covered by one (a row that grew since it was drafted is drafted again whole),
 * or a draft that is stale (`draftOf`: sittings left the row, or came from another row with its draft).
 * `skip` holds "id:sittings" for rows already asked this session and not answered.
 * A row the person has described in review is never drafted.
 * Examples are the descriptions the person wrote themselves, so drafts follow their wording.
 */
export function draftRequest(w: Workspace, skip: ReadonlySet<string> = new Set(), batch = DRAFT_BATCH): { rows: ReviewRow[]; body: DraftsBody } | null {
    const byID = new Map(w.activities.map((a) => [a.id, a]));
    const need = reviewRows(w.activities).filter((r) => {
        const acts = r.activityIDs.map((id) => byID.get(id)).filter((a): a is Activity => !!a);
        if (descriptionOf(acts)?.by === "person") return false;
        const undrafted = acts.filter((a) => !a.draft).reduce((n, a) => n + spanSeconds(a), 0);
        return !skip.has(`${r.id}:${r.activityIDs.length}`) && (draftOf(acts).stale || undrafted > r.seconds * 0.25) && acts.some(readable);
    }).slice(0, Math.max(1, Math.min(batch, DRAFT_BATCH)));
    if (!need.length) return null;
    const groups = need.map((r) => ({
        id: r.id, matter: r.matter, seconds: Math.round(r.seconds),
        activities: r.activityIDs.map((id) => byID.get(id)).filter((a): a is Activity => !!a && readable(a)).slice(0, DRAFT_ACTIVITIES).map((a) => ({ ...describe(a), seconds: Math.round(spanSeconds(a)) })),
    }));
    const examples = w.entries
        .filter((e) => !e.drafted && e.source === "desktop" && e.description.trim())
        .sort((a, b) => ms(b.endedAt) - ms(a.endedAt))
        .slice(0, DRAFT_EXAMPLES)
        .map((e) => ({ matter: project(w, e.projectID)?.name ?? null, description: e.description }));
    return { rows: need, body: { groups, examples } };
}

/** The rows whose draft is stale, as "id:sittings": what a change to the inbox has left to draft again. */
export function staleRows(w: Workspace): string[] {
    const byID = new Map(w.activities.map((a) => [a.id, a]));
    return reviewRows(w.activities).filter((r) => { const acts = r.activityIDs.map((id) => byID.get(id)); return descriptionOf(acts)?.by !== "person" && draftOf(acts).stale; }).map((r) => `${r.id}:${r.activityIDs.length}`);
}

/** Each answered row's draft onto its open sittings, with what it was written for (`Cover`). Returns how many rows got one. */
export function applyDrafts(w: Workspace, rows: readonly ReviewRow[], answer: unknown): number {
    const list = (answer as { drafts?: unknown } | null)?.drafts;
    if (!Array.isArray(list)) return 0;
    const byRow = new Map(rows.map((r) => [r.id, r]));
    let drafted = 0;
    for (const item of list as { id?: unknown; text?: unknown }[]) {
        const row = typeof item?.id === "string" ? byRow.get(item.id) : undefined;
        const text = typeof item?.text === "string" ? item.text.replace(/\s+/g, " ").trim().slice(0, DRAFT_MAX) : "";
        if (!row || !text) continue;
        const ids = new Set(row.activityIDs);
        const open = w.activities.filter((a) => ids.has(a.id) && a.disposition === "pending");
        const id = uuid();
        for (const a of open) a.draft = { text, source: "kiwi", of: { id, n: open.length } };
        drafted += 1;
    }
    return drafted;
}

// ---------------------------------------------------------------------------
// Insights: what a model makes of a matter's recent time, for the matter's page
// (POST /desktop-time/insights; kiwi/backend/src/lib/desktopInsights.ts is the other half)
// ---------------------------------------------------------------------------

export const INSIGHT_BATCH = 10;
/** An insight is asked again only when the matter's time changed, and not within the hour. */
export const INSIGHT_MIN_AGE_MS = 60 * 60_000;
const INSIGHT_DAYS = 30;

export type InsightsBody = {
    matters: {
        id: string; name: string; client: string | null; hourly_rate: number;
        /** Worked out here, so the model quotes figures rather than computing them. */
        totals: { kept: string; billable: string; value: string; waiting: string };
        entries: { day: string; description: string; seconds: number; billable: boolean; hourly_rate: number }[];
        waiting: { day: string; seconds: number; apps: string[]; documents: string[]; draft: string | null }[];
    }[];
};

const isoDay = (isoText: string): string => { const d = new Date(isoText); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };

/**
 * The open matters whose insight is missing or stale: time kept on them in the last 30
 * days or waiting in review, changed since the insight was written, which is over an hour
 * old. A sample insight is never replaced. `skip` holds matters asked this session and not answered.
 */
export function insightRequest(w: Workspace, now: number, skip: ReadonlySet<string> = new Set()): InsightsBody | null {
    const since = now - INSIGHT_DAYS * 86_400_000;
    const { groups } = inboxOf(w.activities);
    const matters: InsightsBody["matters"] = [];
    for (const p of w.projects) {
        if (p.archived || skip.has(p.id) || p.insight?.source === "sample") continue;
        const entries = w.entries.filter((e) => e.projectID === p.id && ms(e.endedAt) >= since).sort((a, b) => ms(b.startedAt) - ms(a.startedAt)).slice(0, 60);
        const waiting = groups.filter((g) => g.matter.toLowerCase() === p.name.trim().toLowerCase()).slice(0, 20);
        if (!entries.length && !waiting.length) continue;
        const changed = Math.max(...entries.map((e) => ms(e.endedAt)), ...waiting.map((g) => ms(g.endedAt)));
        if (p.insight && (changed <= ms(p.insight.generatedAt) || now - ms(p.insight.generatedAt) < INSIGHT_MIN_AGE_MS)) continue;
        const kept = entries.reduce((n, e) => n + entrySeconds(e), 0);
        const billable = entries.filter((e) => e.billable).reduce((n, e) => n + entrySeconds(e), 0);
        const value = entries.filter((e) => e.billable).reduce((n, e) => n + (entrySeconds(e) / 3600) * e.hourlyRate, 0);
        matters.push({
            id: p.id, name: p.name, client: p.client || null, hourly_rate: p.hourlyRate,
            totals: { kept: duration(kept), billable: duration(billable), value: `$${Math.round(value).toLocaleString("en-US")}`, waiting: duration(waiting.reduce((n, g) => n + g.seconds, 0)) },
            entries: entries.map((e) => ({ day: isoDay(e.startedAt), description: e.description, seconds: Math.round(entrySeconds(e)), billable: e.billable, hourly_rate: e.hourlyRate })),
            waiting: waiting.map((g) => ({ day: isoDay(g.startedAt), seconds: Math.round(g.seconds), apps: g.apps, documents: g.documents.slice(0, 10).map((d) => d.name), draft: g.draft?.text ?? null })),
        });
        if (matters.length >= INSIGHT_BATCH) break;
    }
    return matters.length ? { matters } : null;
}

/** Each answered matter's insight, bounded, stamped now. Returns how many matters got one. */
export function applyInsights(w: Workspace, answer: unknown, now: number): number {
    const list = (answer as { insights?: unknown } | null)?.insights;
    if (!Array.isArray(list)) return 0;
    let count = 0;
    for (const item of list as { id?: unknown; summary?: unknown; points?: unknown }[]) {
        const p = typeof item?.id === "string" ? project(w, item.id) : undefined;
        const summary = typeof item?.summary === "string" ? item.summary.trim().slice(0, INSIGHT_MAX) : "";
        if (!p || !summary || p.insight?.source === "sample") continue;
        const points = (Array.isArray(item.points) ? item.points : []).filter((x): x is string => typeof x === "string" && !!x.trim()).map((x) => x.trim().slice(0, 500)).slice(0, 12);
        p.insight = { summary, points, generatedAt: new Date(now).toISOString(), source: "kiwi" };
        count += 1;
    }
    return count;
}