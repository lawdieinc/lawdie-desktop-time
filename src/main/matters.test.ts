import { beforeEach, describe, expect, it, vi } from "vitest";
import { KiwiFailure } from "@shared/kiwi";
import { joinRequest } from "@shared/feed";
import { draftRequest, matterRequest } from "@shared/matters";
import { report } from "./errors";
import { JOINS_RETRY_MS, MIN_BATCH, Matters } from "./matters";
import type { Screenshots } from "./screenshots";
import type { Store } from "./store";
import type { TokenFile } from "./sync";

// Honeybadger, 0.18.8: Kiwi's /joins hung past the 120 s timeout every round, and since joins came first and
// threw, no sitting was summarised, named or drafted for days, and each round was reported as a bug.

const client = { joins: vi.fn(), summaries: vi.fn(), matters: vi.fn(), drafts: vi.fn(), insights: vi.fn() };
vi.mock("@shared/kiwi", async (orig) => ({ ...(await orig<typeof import("@shared/kiwi")>()), KiwiClient: vi.fn(function () { return client; }) }));
vi.mock("@shared/feed", () => ({ joinRequest: vi.fn(), applyJoins: vi.fn() }));
vi.mock("@shared/summaries", () => ({ SUMMARY_BATCH: 40, summaryRequest: vi.fn(() => null), applySummaries: vi.fn() }));
vi.mock("@shared/matters", () => ({
    MATTER_BATCH: 150, DRAFT_BATCH: 30,
    matterRequest: vi.fn(), applyMatters: vi.fn(),
    draftRequest: vi.fn(() => null), applyDrafts: vi.fn(),
    insightRequest: vi.fn(() => null), applyInsights: vi.fn(),
}));
vi.mock("./errors", () => ({ report: vi.fn() }));

const kiwi = { product: "kiwi", serverURL: "https://kiwi.test", deviceID: "d1" };
let store: Store & { status: (string | null)[] };
const timeout = () => new KiwiFailure("transport", "Could not reach Kiwi: The operation was aborted due to timeout");

function suggestOnce(m: Matters) {
    vi.mocked(matterRequest).mockReturnValueOnce({ body: {}, ids: [] } as never).mockReturnValue(null);
    return m.suggest();
}

beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.mocked(joinRequest).mockReturnValue({ local_matters: [{ id: "p1", name: "Harmon", aliases: [] }], kiwi_matters: [], examples: [] } as never);
    client.matters.mockResolvedValue({ matters: [] });
    const status: (string | null)[] = [];
    store = {
        status, loadFailed: false,
        workspace: { preferences: { suggestMatters: true }, sync: { targets: [kiwi] }, feed: { account: "a" } },
        setMatterStatus: (_running: boolean, error: string | null) => { status.push(error); },
        change: () => true,
    } as never;
});

const matters = () => new Matters(store, { load: () => "token" } as unknown as TokenFile, {} as Screenshots);

describe("the AI round when Kiwi fails on joins", () => {
    it("goes on to name matters, and does not report a timeout", async () => {
        client.joins.mockRejectedValue(timeout());
        await suggestOnce(matters());
        expect(client.matters).toHaveBeenCalledTimes(1);
        expect(report).not.toHaveBeenCalled();
        expect(store.status.at(-1)).toBeNull();
    });

    it("does not ask joins again until JOINS_RETRY_MS has passed", async () => {
        vi.useFakeTimers();
        try {
            client.joins.mockRejectedValue(timeout());
            const m = matters();
            await suggestOnce(m);
            vi.advanceTimersByTime(JOINS_RETRY_MS - 60_000);
            await suggestOnce(m);
            expect(client.joins).toHaveBeenCalledTimes(1);
            expect(client.matters).toHaveBeenCalledTimes(2);
            vi.advanceTimersByTime(120_000);
            await suggestOnce(m);
            expect(client.joins).toHaveBeenCalledTimes(2);
        } finally { vi.useRealTimers(); }
    });

    it("reports a failure that is not the network, and still names matters", async () => {
        client.joins.mockRejectedValue(new KiwiFailure("http", "Kiwi answered with an unexpected status (500).", 500));
        await suggestOnce(matters());
        expect(report).toHaveBeenCalledWith("joins", expect.any(KiwiFailure));
        expect(client.matters).toHaveBeenCalledTimes(1);
    });

    // 2026-12-15, Honeybadger on 0.18.15: Kiwi answered joins with 503 (the client's "migration_pending") and it was
    // reported as a bug here. Kiwi being unavailable is the server's state: logged, joins wait, the round goes on.
    it("logs a Kiwi that is unavailable (503) instead of reporting it, waits to ask again, and still names matters", async () => {
        vi.useFakeTimers();
        try {
            client.joins.mockRejectedValue(new KiwiFailure("migration_pending", "Kiwi is not ready for desktop sync yet (its database migration is pending)."));
            const m = matters();
            await suggestOnce(m);
            expect(report).not.toHaveBeenCalled();
            expect(console.warn).toHaveBeenCalledWith("[joins]", expect.stringContaining("not ready"));
            expect(client.matters).toHaveBeenCalledTimes(1);
            expect(store.status.at(-1)).toBeNull();
            vi.advanceTimersByTime(JOINS_RETRY_MS - 60_000);
            await suggestOnce(m);
            expect(client.joins).toHaveBeenCalledTimes(1);
        } finally { vi.useRealTimers(); }
    });

    it("logs a 503 in a later stage too", async () => {
        client.joins.mockResolvedValue({ joins: [] });
        client.matters.mockRejectedValue(new KiwiFailure("migration_pending", "Kiwi is not ready for desktop sync yet (its database migration is pending)."));
        await suggestOnce(matters());
        expect(report).not.toHaveBeenCalled();
        expect(console.warn).toHaveBeenCalledWith("[matters]", expect.stringContaining("not ready"));
    });

    it("stops the round and tells the person when the computer was disconnected", async () => {
        client.joins.mockRejectedValue(new KiwiFailure("device_revoked", "This computer was disconnected in Kiwi."));
        await suggestOnce(matters());
        expect(client.matters).not.toHaveBeenCalled();
        expect(store.status.at(-1)).toBe("This computer was disconnected in Kiwi.");
    });
});

describe("a timeout elsewhere in the round", () => {
    it("is logged, not reported", async () => {
        client.joins.mockResolvedValue({ joins: [] });
        client.matters.mockRejectedValue(timeout());
        await suggestOnce(matters());
        expect(report).not.toHaveBeenCalled();
        expect(console.warn).toHaveBeenCalled();
    });
});

// 2026-12-04: a person with about 920 rows waiting had many of them blank. One batch Kiwi could not answer ended
// the whole round, the same batch was asked again half an hour later, and nothing behind it was ever reached.
describe("a batch Kiwi cannot answer", () => {
    const row = { id: "r1", activityIDs: ["a1"] };
    beforeEach(() => {
        client.joins.mockResolvedValue({ joins: [] });
        client.drafts.mockResolvedValue({ drafts: [{ id: "r1" }] });
        vi.mocked(draftRequest).mockReturnValueOnce({ rows: [row], body: {} } as never).mockReturnValue(null);
    });

    it("is asked again at half the size, the smaller size stays for the run, and drafting goes on", async () => {
        vi.mocked(matterRequest).mockReturnValueOnce({ body: {}, ids: ["a1"] } as never).mockReturnValueOnce({ body: {}, ids: ["a1"] } as never).mockReturnValue(null);
        client.matters.mockRejectedValueOnce(timeout()).mockResolvedValue({ assignments: [] });
        const m = matters();
        await m.suggest();
        expect(vi.mocked(matterRequest).mock.calls.map((c) => c[1])).toEqual([150, 75, 75]);
        expect(client.matters).toHaveBeenCalledTimes(2);
        expect(client.drafts).toHaveBeenCalledTimes(1);
        expect(report).not.toHaveBeenCalled();
        vi.mocked(matterRequest).mockClear();
        await m.suggest();
        expect(vi.mocked(matterRequest).mock.calls[0][1]).toBe(75);
    });

    it("is set aside for the run once it fails at the smallest size, so the batch after it is asked", async () => {
        const unreadable = new KiwiFailure("http", "Kiwi answered with an unexpected status (502).", 502);
        vi.mocked(matterRequest).mockReturnValue({ body: {}, ids: ["bad"] } as never);
        client.matters.mockRejectedValue(unreadable);
        await matters().suggest();
        // 150 → 75 → 38 → 20, then the batch of 20 fails too and is set aside.
        const calls = vi.mocked(matterRequest).mock.calls;
        expect(calls.map((c) => c[1]).slice(0, 5)).toEqual([150, 75, 38, MIN_BATCH.matters, MIN_BATCH.matters]);
        expect([...(calls.at(-1)![2] as Set<string>)]).toEqual(["bad"]);
        expect(report).toHaveBeenCalledWith("matters", unreadable);
        expect(client.drafts).toHaveBeenCalledTimes(1);
    });

    it("ends only its own stage when the computer is offline", async () => {
        vi.mocked(matterRequest).mockReturnValue({ body: {}, ids: ["a1"] } as never);
        client.matters.mockRejectedValue(new KiwiFailure("transport", "Could not reach Kiwi: fetch failed"));
        await matters().suggest();
        expect(client.matters).toHaveBeenCalledTimes(1);
        expect(client.drafts).toHaveBeenCalledTimes(1);
        expect(report).not.toHaveBeenCalled();
    });

    it("still ends the round when the computer was disconnected", async () => {
        vi.mocked(matterRequest).mockReturnValue({ body: {}, ids: ["a1"] } as never);
        client.matters.mockRejectedValue(new KiwiFailure("invalid_token", "Kiwi did not accept this token."));
        await matters().suggest();
        expect(client.drafts).not.toHaveBeenCalled();
        expect(store.status.at(-1)).toBe("Kiwi did not accept this token.");
    });
});
