/* What a sync sends (2026-12-04, after a user's Kiwi sync failed for a week). Until now every sync sent everything: each
   sitting within retention and every entry ever kept, every minute, 500 a request, and one request that failed (too slow
   for the 30 s limit as kept entries piled up, or one item the server could not store) failed the whole sync, for good.
   Now a sync sends only what changed since that destination last took it, in small requests, each recorded as it lands;
   a request that fails is halved until the item at fault is alone, and that item is set aside and named while the rest
   goes through. Both destinations upsert on the app's ids and never read absence as deletion, so sending less changes
   nothing there. Pure: src/main/sync.ts sends, and keeps the ledger in a file beside the token (never in the workspace). */

import type { SyncRequest } from "./model";

/** Small enough that a request stays well inside the time limit: the servers do a few database calls per entry. */
export const SYNC_ACTIVITIES_PER_REQUEST = 200;
export const SYNC_ENTRIES_PER_REQUEST = 50;
/** Requests one sync may make; the rest goes at the next (a minute later). */
export const SYNC_REQUESTS_PER_RUN = 40;
/** An item the server refused is offered again after this long, or at once when it changes. */
export const REFUSED_RETRY_MS = 6 * 60 * 60_000;
/** An item this recent is sent again once a day, so the server can match it to a matter opened since. */
const REFRESH_DAYS = 7;
const DAY_MS = 86_400_000;

/** What one destination has taken, by item ("a:<id>" a sitting, "e:<id>" an entry) → its fingerprint; and what it refused. */
export type SyncLedger = { sent: Record<string, string>; refused: Record<string, { fp: string; at: number; why: string }> };
export const emptyLedger = (): SyncLedger => ({ sent: {}, refused: {} });

type Item = SyncRequest["activities"][number] | SyncRequest["entries"][number];
const keyOf = (kind: "a" | "e", item: Item): string => `${kind}:${item.id}`;

/** FNV-1a over the item as it goes on the wire: enough to tell "changed" from "the same". */
function hash(text: string): string {
    let h = 0x811c9dc5;
    for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 0x01000193); }
    return (h >>> 0).toString(16);
}

/** An item's fingerprint; one from the last week also carries the day, so it is sent again once a day. */
export function fingerprint(item: Item, now: number): string {
    const recent = now - Date.parse(item.ended_at) < REFRESH_DAYS * DAY_MS;
    return hash(JSON.stringify(item)) + (recent ? `:${Math.floor(now / DAY_MS)}` : "");
}

/** The ledger as read from disk, or an empty one for anything else. */
export function readLedger(raw: unknown): SyncLedger {
    const r = raw as Partial<SyncLedger> | null;
    const strings = (o: unknown): o is Record<string, string> => !!o && typeof o === "object" && Object.values(o).every((v) => typeof v === "string");
    if (!r || !strings(r.sent) || !r.refused || typeof r.refused !== "object") return emptyLedger();
    const refused: SyncLedger["refused"] = {};
    for (const [k, v] of Object.entries(r.refused)) if (v && typeof v.fp === "string" && Number.isFinite(v.at)) refused[k] = { fp: v.fp, at: v.at, why: String(v.why ?? "") };
    return { sent: { ...r.sent }, refused };
}

/**
 * The requests a sync makes, in order: what the destination has not taken as it is now (new, changed, or due its daily
 * refresh), less what it refused and is not yet due again. Sittings go before entries (the server files an entry on the
 * matter its sitting matched); deletions travel with the first request, and a sync with nothing to send still makes one
 * request, so the destination knows the computer is there. Things gone from the workspace leave the ledger.
 */
export function syncPlan(request: SyncRequest, ledger: SyncLedger, now: number): SyncRequest[] {
    const live = new Set([...request.activities.map((a) => keyOf("a", a)), ...request.entries.map((e) => keyOf("e", e))]);
    for (const k of Object.keys(ledger.sent)) if (!live.has(k)) delete ledger.sent[k];
    for (const k of Object.keys(ledger.refused)) if (!live.has(k)) delete ledger.refused[k];
    const due = (kind: "a" | "e") => (item: Item): boolean => {
        const k = keyOf(kind, item), fp = fingerprint(item, now);
        if (ledger.sent[k] === fp) return false;
        const no = ledger.refused[k];
        return !no || no.fp !== fp || now - no.at >= REFUSED_RETRY_MS;
    };
    const activities = request.activities.filter(due("a"));
    const entries = request.entries.filter(due("e"));
    const base = { app_version: request.app_version, ...(request.import_workspace_id ? { import_workspace_id: request.import_workspace_id } : {}), time_zone: request.time_zone };
    const out: SyncRequest[] = [];
    for (let i = 0; i < activities.length; i += SYNC_ACTIVITIES_PER_REQUEST) out.push({ ...base, activities: activities.slice(i, i + SYNC_ACTIVITIES_PER_REQUEST), entries: [], deleted_entry_ids: [] });
    for (let i = 0; i < entries.length; i += SYNC_ENTRIES_PER_REQUEST) out.push({ ...base, activities: [], entries: entries.slice(i, i + SYNC_ENTRIES_PER_REQUEST), deleted_entry_ids: [] });
    if (!out.length) out.push({ ...base, activities: [], entries: [], deleted_entry_ids: [] });
    // At most what a request may carry (500); more go with a later sync, since only the acknowledged ones leave the outbox.
    out[0] = { ...out[0], deleted_entry_ids: request.deleted_entry_ids.slice(0, 500) };
    return out;
}

/** A request the destination took: its items are recorded as sent, and are no longer refused. */
export function recordSent(ledger: SyncLedger, body: SyncRequest, now: number): void {
    for (const [kind, list] of [["a", body.activities], ["e", body.entries]] as const) for (const item of list) {
        const k = keyOf(kind, item);
        ledger.sent[k] = fingerprint(item, now);
        delete ledger.refused[k];
    }
}

/** How many sittings and entries a request carries. */
export const itemCount = (body: SyncRequest): number => body.activities.length + body.entries.length;

/** A request the destination would not take, as two of half the size (deletions stay with the first); null when it carries one item or none. */
export function halves(body: SyncRequest): [SyncRequest, SyncRequest] | null {
    if (itemCount(body) < 2) return null;
    const cut = <T,>(list: T[]): [T[], T[]] => [list.slice(0, Math.ceil(list.length / 2)), list.slice(Math.ceil(list.length / 2))];
    // Several sittings: halve them, and any entries go with the second. One sitting and entries: apart. Else halve the entries.
    const [a1, a2] = body.activities.length > 1 ? cut(body.activities) : [body.activities, []];
    const [e1, e2] = body.activities.length ? [[], body.entries] : cut(body.entries);
    return [{ ...body, activities: a1, entries: e1 }, { ...body, activities: a2, entries: e2, deleted_entry_ids: [] }];
}

/** The one item of a request the destination refused on its own: set aside, with why, and what to call it. Null when the request is not one item. */
export function refuse(ledger: SyncLedger, body: SyncRequest, why: string, now: number): string | null {
    if (itemCount(body) !== 1) return null;
    const entry = body.entries[0], activity = body.activities[0];
    const item = entry ?? activity;
    ledger.refused[keyOf(entry ? "e" : "a", item)] = { fp: fingerprint(item, now), at: now, why };
    const day = new Date(item.started_at).toLocaleDateString(undefined, { month: "short", day: "numeric" });
    const name = entry ? entry.description : activity.document_name ?? activity.title ?? activity.app;
    return `${entry ? "the entry" : "the activity"} “${name.length > 60 ? `${name.slice(0, 59)}…` : name}” of ${day}`;
}
