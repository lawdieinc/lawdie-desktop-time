/* The order matters are listed in, on the Matters page and in a row's Matter menu (2026-12-04: "matter sort order feels
   random"): most recent, A–Z or most used. One choice for both places, kept in preferences. Pure. */

import type { Preferences, Workspace } from "./model";

export type MatterOrder = "recent" | "name" | "used";
export const MATTER_ORDERS: Record<MatterOrder, { label: string; tip: string }> = {
    recent: { label: "Most recent", tip: "The matter you last approved time on first." },
    name: { label: "A–Z", tip: "By name." },
    used: { label: "Most used", tip: "The matter with the most time first." },
};
export const isMatterOrder = (v: unknown): v is MatterOrder => v === "recent" || v === "name" || v === "used";
/** Absent is most recent. */
export const matterOrderOf = (p: Pick<Preferences, "matterOrder">): MatterOrder => (isMatterOrder(p.matterOrder) ? p.matterOrder : "recent");

export type MatterUse = { /** When time was last approved (kept) on it, or it was made, epoch ms; 0 when never. */ last: number; /** Kept and waiting time, seconds. */ seconds: number };

const span = (x: { startedAt: string; endedAt: string }): number => Math.max(0, (Date.parse(x.endedAt) - Date.parse(x.startedAt)) / 1000);

/**
 * What each matter has had, by its name in lower case: kept entries (their worked time), and time still waiting for
 * review under its name. Dismissed time and time already kept (it is in its entry) are not counted twice.
 * "Last" is when time was last approved on the matter (2026-12-16: "most recent should reflect most recently
 * approved"), not when the work was done: an entry's approval is when its sittings were kept (`reviewedAt`), and for
 * an entry with no sitting left to say (typed by hand, or its sittings past retention) the end of its work. Time
 * still waiting has not been approved, so it moves nothing up.
 */
export function matterUse(w: Workspace): Map<string, MatterUse> {
    const use = new Map<string, MatterUse>();
    const add = (name: string | null | undefined, last: number, seconds: number): void => {
        const key = name?.trim().toLowerCase();
        if (!key) return;
        const u = use.get(key) ?? { last: 0, seconds: 0 };
        use.set(key, { last: Math.max(u.last, Number.isFinite(last) ? last : 0), seconds: u.seconds + seconds });
    };
    const names = new Map(w.projects.map((p) => [p.id, p.name]));
    const reviewed = new Map<string, number>();
    for (const a of w.activities) if (a.disposition === "kept" && a.reviewedAt) reviewed.set(a.id, Date.parse(a.reviewedAt));
    const approvedAt = (e: Workspace["entries"][number]): number => {
        const at = Math.max(0, ...(e.activityIDs?.length ? e.activityIDs : e.activityID ? [e.activityID] : []).map((id) => reviewed.get(id) ?? 0).filter(Number.isFinite));
        return at || Date.parse(e.endedAt);
    };
    for (const p of w.projects) add(p.name, p.createdAt ? Date.parse(p.createdAt) : 0, 0);
    for (const e of w.entries) if (e.projectID && e.status !== "dismissed") add(names.get(e.projectID), approvedAt(e), e.sittings?.length ? e.sittings.reduce((n, s) => n + span(s), 0) : span(e));
    for (const a of w.activities) if (a.disposition === "pending") add(a.matter, 0, a.sittings?.length ? a.sittings.reduce((n, i) => n + span(i), 0) : span(a));
    return use;
}

/** The items in the order picked; a tie, and a matter with no time, goes by name. */
export function orderMatters<T>(items: readonly T[], nameOf: (item: T) => string, use: ReadonlyMap<string, MatterUse>, order: MatterOrder): T[] {
    const of = (item: T): MatterUse => use.get(nameOf(item).trim().toLowerCase()) ?? { last: 0, seconds: 0 };
    const byName = (a: T, b: T): number => nameOf(a).localeCompare(nameOf(b), undefined, { sensitivity: "base", numeric: true });
    return [...items].sort((a, b) => (order === "recent" ? of(b).last - of(a).last : order === "used" ? of(b).seconds - of(a).seconds : 0) || byName(a, b));
}
