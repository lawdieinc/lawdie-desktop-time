import { describe, expect, it } from "vitest";
import { PROBLEM_DESCRIPTION_MAX, SNIP_MAX_BYTES, dataUrlBytes, problemPayload } from "./problemReport";

const facts = { version: "0.19.0", platform: "darwin", os: "25.2.0", account: "pat@firm.com" };
const png = (bytes: number): string => "data:image/png;base64," + Buffer.alloc(bytes).toString("base64");

describe("a problem report", () => {
    it("carries what the person wrote, the picture and the facts, and nothing else", () => {
        const snip = png(30);
        expect(problemPayload({ category: "bug", description: "  Keep does nothing  ", snip, screen: "activity", extra: "x" }, facts)).toEqual({
            category: "bug",
            description: "Keep does nothing",
            snip,
            context: { version: "0.19.0", platform: "darwin", os: "25.2.0", screen: "activity", account: "pat@firm.com" },
        });
    });

    it("goes without a picture or an account", () => {
        const payload = problemPayload({ category: "question", description: "How?", snip: null, screen: "today" }, { ...facts, account: null });
        expect(payload).not.toHaveProperty("snip");
        expect(payload?.context).not.toHaveProperty("account");
    });

    it("is refused without words, with too many, with an unknown kind or with a picture that is not a small PNG", () => {
        expect(problemPayload({ category: "bug", description: "   ", snip: null, screen: "" }, facts)).toBeNull();
        expect(problemPayload({ category: "bug", description: "x".repeat(PROBLEM_DESCRIPTION_MAX + 1), snip: null, screen: "" }, facts)).toBeNull();
        expect(problemPayload({ category: "wrong_answer", description: "x", snip: null, screen: "" }, facts)).toBeNull();
        expect(problemPayload({ category: "bug", description: "x", snip: "data:image/jpeg;base64,AAAA", screen: "" }, facts)).toBeNull();
        expect(problemPayload({ category: "bug", description: "x", snip: png(SNIP_MAX_BYTES + 1), screen: "" }, facts)).toBeNull();
        expect(problemPayload(null, facts)).toBeNull();
    });

    it("counts a data URL's bytes", () => {
        for (const n of [0, 1, 2, 3, 100]) expect(dataUrlBytes(png(n))).toBe(n);
    });
});
