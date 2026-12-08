import { describe, expect, it } from "vitest";
import { billDateBounds, firstOf, inDateRange, isDay, lastOf, lineDateSpan, monthOf, periodRange, prevMonth } from "./dateRange";

describe("dateRange", () => {
    it("recognizes valid YYYY-MM-DD strings and derives month boundaries across years and leap years", () => {
        expect(isDay("2026-12-07")).toBe(true);
        expect(isDay("2026-12-7")).toBe(false);
        expect(isDay("not-a-day")).toBe(false);
        expect(monthOf("2026-01-15")).toBe("2026-01");
        expect(firstOf("2026-01")).toBe("2026-01-01");
        expect(prevMonth("2026-01")).toBe("2025-12");
        expect(lastOf("2028-02")).toBe("2028-02-29");
        expect(lastOf("2026-02")).toBe("2026-02-28");
    });

    it("computes bounds for this month, last month, custom, and all", () => {
        expect(periodRange("this", "2026-01-19")).toEqual({ from: "2026-01-01", to: "2026-01-31" });
        expect(periodRange("last", "2026-01-19")).toEqual({ from: "2025-12-01", to: "2025-12-31" });
        expect(periodRange("last", "2028-03-05")).toEqual({ from: "2028-02-01", to: "2028-02-29" });
        expect(periodRange("last", "2026-03-05")).toEqual({ from: "2026-02-01", to: "2026-02-28" });
        expect(periodRange("custom", "2026-03-05", { from: "2026-01-10", to: "2026-02-20" })).toEqual({ from: "2026-01-10", to: "2026-02-20" });
        expect(periodRange("custom", "2026-03-05", { from: "bad", to: null })).toEqual({ from: null, to: null });
        expect(periodRange("all", "2026-03-05", { from: "2026-01-01", to: "2026-01-31" })).toEqual({ from: null, to: null });
    });

    it("filters ISO timestamps and YYYY-MM-DD days inclusively", () => {
        const range = { from: "2026-10-05", to: "2026-10-20" };
        expect(inDateRange("2026-10-05", range)).toBe(true);
        expect(inDateRange("2026-10-20", range)).toBe(true);
        expect(inDateRange("2026-10-04", range)).toBe(false);
        expect(inDateRange("2026-10-21", range)).toBe(false);
        expect(inDateRange(new Date("2026-10-05T12:00:00").toISOString(), range)).toBe(true);
        expect(inDateRange(new Date("2026-10-20T12:00:00").toISOString(), range)).toBe(true);
        expect(inDateRange("2026-10-15", { from: "2026-10-10", to: null })).toBe(true);
        expect(inDateRange("2026-10-09", { from: "2026-10-10", to: null })).toBe(false);
        expect(inDateRange("2026-10-15", { from: null, to: "2026-10-20" })).toBe(true);
        expect(inDateRange("2026-10-21", { from: null, to: "2026-10-20" })).toBe(false);
        expect(inDateRange("2020-01-01", { from: null, to: null })).toBe(true);
    });

    it("derives bill bounds from scope or billed lines across months (ISO or M/D/YYYY)", () => {
        const lines = [{ date: "11/2/2026" }, { date: "9/14/2026" }, { date: "10/20/2026" }];
        expect(billDateBounds(lines, { projectID: "a", from: "2026-10-01", to: "2026-10-31" })).toEqual({ from: "2026-10-01", to: "2026-10-31" });
        expect(billDateBounds(lines, { day: "2026-10-20" })).toEqual({ from: "2026-10-20", to: "2026-10-20" });
        expect(billDateBounds(lines, { projectID: "a", from: null, to: null })).toEqual({ from: "2026-09-14", to: "2026-11-02" });
        expect(billDateBounds([{ date: "2026-11-02" }, { date: "2026-09-14" }], { projectID: "a", from: null, to: null })).toEqual({ from: "2026-09-14", to: "2026-11-02" });
        expect(billDateBounds([], { projectID: "a", from: null, to: null })).toEqual({ from: "", to: "" });
    });

    it("formats line date spans for empty, single-day, and multi-month lines", () => {
        expect(lineDateSpan([])).toBe("");
        expect(lineDateSpan([{ date: "10/26/2026" }, { date: "10/26/2026" }])).toBe("10/26/2026");
        expect(lineDateSpan([{ date: "11/2/2026" }, { date: "9/14/2026" }])).toBe("9/14/2026 to 11/2/2026");
    });
});
