import { beforeEach, describe, expect, it, vi } from "vitest";
import { KiwiFailure } from "@shared/kiwi";
import { joinRequest } from "@shared/feed";
import { matterRequest } from "@shared/matters";
import { report } from "./errors";
import { JOINS_RETRY_MS, Matters } from "./matters";
import type { Screenshots } from "./screenshots";
import type { Store } from "./store";
import type { TokenFile } from "./sync";

// Honeybadger, 0.18.8: Kiwi's /joins hung past the 120 s timeout every round, and since joins came first and
// threw, no sitting was summarised, named or drafted for days, and each round was reported as a bug.

const client = { joins: vi.fn(), summaries: vi.fn(), matters: vi.fn(), drafts: vi.fn(), insights: vi.fn() };
vi.mock("@shared/kiwi", async (orig) => ({ ...(await orig<typeof import("@shared/kiwi")>()), KiwiClient: vi.fn(function () { return client; }) }));
vi.mock("@shared/feed", () => ({ joinRequest: vi.fn(), applyJoins: vi.fn() }));
vi.mock("@shared/summaries", () => ({ summaryRequest: vi.fn(() => null), applySummaries: vi.fn() }));
vi.mock("@shared/matters", () => ({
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
