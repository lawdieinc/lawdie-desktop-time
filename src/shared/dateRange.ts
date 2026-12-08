/* Shared calendar date-range helpers for billing periods and Activity review filtering. Pure. */

import { localDay, type BillScope } from "./invoice";

export type PeriodPreset = "all" | "this" | "last" | "custom";
export type DateRange = { from: string | null; to: string | null };

/** True for a calendar date string YYYY-MM-DD. */
export const isDay = (s: unknown): s is string => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s);

/** Normalizes YYYY-MM-DD or M/D/YYYY to YYYY-MM-DD, or returns null. */
export function toDay(s: string): string | null {
    const trimmed = s.trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
    const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(trimmed);
    if (!m) return null;
    return `${m[3]}-${m[1].padStart(2, "0")}-${m[2].padStart(2, "0")}`;
}

/** YYYY-MM from YYYY-MM-DD. */
export const monthOf = (day: string): string => day.slice(0, 7);

/** First day of YYYY-MM as YYYY-MM-DD. */
export const firstOf = (month: string): string => `${month}-01`;

/** Last day of YYYY-MM as YYYY-MM-DD. */
export const lastOf = (month: string): string => {
    const [y, m] = month.split("-").map(Number);
    return `${month}-${String(new Date(y, m, 0).getDate()).padStart(2, "0")}`;
};

/** Previous month of YYYY-MM as YYYY-MM. */
export const prevMonth = (month: string): string => {
    const [y, m] = month.split("-").map(Number);
    const d = new Date(y, m - 2, 1);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
};

/** Inclusive YYYY-MM-DD bounds for a period preset anchored on `today` (YYYY-MM-DD). */
export function periodRange(period: PeriodPreset, today: string, custom?: { from?: string | null; to?: string | null }): DateRange {
    const month = monthOf(today);
    if (period === "this") return { from: firstOf(month), to: lastOf(month) };
    if (period === "last") {
        const prev = prevMonth(month);
        return { from: firstOf(prev), to: lastOf(prev) };
    }
    if (period === "all") return { from: null, to: null };
    return {
        from: isDay(custom?.from) ? custom.from : null,
        to: isDay(custom?.to) ? custom.to : null,
    };
}

/** True when an ISO timestamp or YYYY-MM-DD falls inside `range` (inclusive). */
export function inDateRange(isoOrDay: string, range: DateRange): boolean {
    if (!range.from && !range.to) return true;
    const d = isDay(isoOrDay) ? isoOrDay : localDay(isoOrDay);
    return (!range.from || d >= range.from) && (!range.to || d <= range.to);
}

/** Earliest and latest YYYY-MM-DD date among billed lines (accepting YYYY-MM-DD or M/D/YYYY). */
function minMaxDays(lines: readonly { date: string }[]): { min: string; max: string; minRaw: string; maxRaw: string } {
    let min = "", max = "", minRaw = "", maxRaw = "";
    for (const l of lines) {
        const d = toDay(l.date);
        if (!d) continue;
        if (!min || d < min) { min = d; minRaw = l.date; }
        if (!max || d > max) { max = d; maxRaw = l.date; }
    }
    return { min, max, minRaw, maxRaw };
}

/** Date bounds for an invoice or time sheet: scope bounds when set, else derived from billed lines as YYYY-MM-DD. */
export function billDateBounds(lines: readonly { date: string }[], scope: BillScope): { from: string; to: string } {
    const { min, max } = minMaxDays(lines);
    return {
        from: scope.from ?? scope.day ?? min,
        to: scope.to ?? scope.day ?? max,
    };
}

/** Single date or inclusive "start to end" span across billed lines, preserving their date format. */
export function lineDateSpan(lines: readonly { date: string }[]): string {
    const { min, max, minRaw, maxRaw } = minMaxDays(lines);
    if (!min) return "";
    return min === max ? minRaw : `${minRaw} to ${maxRaw}`;
}
