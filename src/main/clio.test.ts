import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { firmWorkspace } from "@shared/firmDemo";
import { Clio, clioConfig } from "./clio";
import { loadFirmWorld } from "./firmDemo";
import { Store } from "./store";
import { WorkspaceFile } from "./workspace";

const DAY = "2026-12-09";
const CONFIG = { url: "https://writer.example/", key: "k-123" };
const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

function demoStore(): Store {
    const dir = mkdtempSync(join(tmpdir(), "clio-test-"));
    dirs.push(dir);
    const store = new Store(new WorkspaceFile(join(dir, "workspace.json")), "0.0.0");
    const world = loadFirmWorld(join(__dirname, "../../resources/demo/crandon"));
    expect(store.change((w) => Object.assign(w, firmWorkspace(world, DAY, "/logo.png")))).toBe(true);
    return store;
}
const today = (store: Store): string[] => store.workspace.entries.filter((e) => e.id.includes(DAY)).map((e) => e.id);

/** A stand-in for the writer: keeps what it is asked to write, as Clio would, and deletes only what it made. */
function writer() {
    const held = new Map<number, { key: string }>();
    const calls: { op: string; headers: Record<string, string>; body: Record<string, unknown> }[] = [];
    let next = 9001;
    const fetchImpl = vi.fn(async (_url: unknown, init?: RequestInit) => {
        const body = JSON.parse(String(init!.body)) as { op: string; entries?: { key: string; matter: string; date: string; hours: number; rate: number; note: string }[]; ids?: number[] };
        calls.push({ op: body.op, headers: init!.headers as Record<string, string>, body });
        if (body.op === "write") return Response.json({ ok: true, results: body.entries!.map((e) => { const id = next++; held.set(id, { key: e.key }); return { key: e.key, ok: true, id, stored: { id, matter: e.matter, date: e.date, hours: e.hours, rate: e.rate, note: e.note, total: e.hours * e.rate } }; }) });
        return Response.json({ ok: true, results: body.ids!.map((id) => ({ id, gone: true, removed: held.delete(id) })) });
    });
    return { held, calls, fetchImpl: fetchImpl as unknown as typeof fetch };
}

it("is set up only by an https address and a key from the environment", () => {
    expect(clioConfig({})).toBeNull();
    expect(clioConfig({ LAWDIE_CLIO_TIME_URL: "https://writer.example/" })).toBeNull();
    expect(clioConfig({ LAWDIE_CLIO_TIME_URL: "http://writer.example/", LAWDIE_CLIO_TIME_KEY: "k" })).toBeNull();
    expect(clioConfig({ LAWDIE_CLIO_TIME_URL: "not a url", LAWDIE_CLIO_TIME_KEY: "k" })).toBeNull();
    expect(clioConfig({ LAWDIE_CLIO_TIME_URL: " https://writer.example/ ", LAWDIE_CLIO_TIME_KEY: " k " })).toEqual({ url: "https://writer.example/", key: "k" });
});

it("finds the CMS's endpoint under its own names, over https or on this computer only", () => {
    expect(clioConfig({ LAWDIE_CLIO_TIME_URL: "https://writer.example/", LAWDIE_CLIO_TIME_KEY: "k" }, "cms")).toBeNull();
    expect(clioConfig({ LAWDIE_CMS_TIME_URL: "https://cms.example/api/time/entries", LAWDIE_CMS_TIME_KEY: "k" }, "cms")).toEqual({ url: "https://cms.example/api/time/entries", key: "k" });
    expect(clioConfig({ LAWDIE_CMS_TIME_URL: "http://127.0.0.1:8799/api/time/entries", LAWDIE_CMS_TIME_KEY: "k" }, "cms")).toEqual({ url: "http://127.0.0.1:8799/api/time/entries", key: "k" });
    expect(clioConfig({ LAWDIE_CMS_TIME_URL: "http://cms.example/api/time/entries", LAWDIE_CMS_TIME_KEY: "k" }, "cms")).toBeNull();
    expect(clioConfig({ LAWDIE_CMS_TIME_URL: "http://127.0.0.1.evil.example/", LAWDIE_CMS_TIME_KEY: "k" }, "cms")).toBeNull();
});

it("sends nothing until a press, and nothing at all when this computer is not set up", async () => {
    const store = demoStore();
    const { fetchImpl } = writer();
    const off = new Clio(store, null, Date.now, undefined, fetchImpl);
    expect(store.snapshot().clio).toEqual({ configured: false, busy: null });
    expect(await off.write(today(store))).toMatchObject({ ok: false, message: expect.stringMatching(/not set up/) });
    expect(await off.undo()).toMatchObject({ ok: false });
    new Clio(store, CONFIG, Date.now, "crandon-law-demo", fetchImpl);
    expect(store.snapshot().clio).toEqual({ configured: true, busy: null });
    expect(fetchImpl).not.toHaveBeenCalled();
});

it("writes the day to Clio on the press, then Undo removes exactly those records and restores the entries", async () => {
    const store = demoStore();
    const before = structuredClone(store.workspace.entries);
    const { held, calls, fetchImpl } = writer();
    const clio = new Clio(store, CONFIG, () => Date.parse("2026-12-09T23:00:00Z"), "crandon-law-demo", fetchImpl);
    const seen: (string | null)[] = [];
    store.subscribe((s) => seen.push(s.clio.busy));

    expect(await clio.write(today(store))).toEqual({ ok: true, message: "11 entries written to Clio." });
    expect(calls).toHaveLength(1);
    expect(calls[0].headers["x-lawdie-key"]).toBe("k-123");
    expect(calls[0].body).toMatchObject({ op: "write", marker: "crandon-law-demo" });
    expect(held.size).toBe(11);
    expect(store.workspace.entries.filter((e) => e.clio).map((e) => e.clio!.id).sort()).toEqual([...held.keys()].sort());
    expect(store.workspace.clio).toMatchObject({ kind: "write", at: "2026-12-09T23:00:00.000Z" });
    expect(seen[0]).toBe("write");
    expect(seen.at(-1)).toBeNull();
    // The key never reaches the workspace or the window.
    expect(JSON.stringify(store.snapshot())).not.toMatch(/k-123|writer\.example/);
    // A second press has nothing to write: no duplicate in Clio.
    expect(await clio.write(today(store))).toMatchObject({ ok: false, message: expect.stringMatching(/already in Clio/) });
    expect(calls).toHaveLength(1);

    expect(await clio.undo()).toEqual({ ok: true, message: "11 entries removed from Clio." });
    expect(calls[1].body).toMatchObject({ op: "undo", marker: "crandon-law-demo" });
    expect([...(calls[1].body.ids as number[])].sort()).toEqual(store.workspace.clio!.lines.map((l) => l.stored!.id).sort());
    expect(held.size).toBe(0);
    expect(store.workspace.entries).toEqual(before);
    expect(store.workspace.clio).toMatchObject({ kind: "undo" });
    expect(store.workspace.clio!.lines.every((l) => l.removed)).toBe(true);
    // Undo is over: there is nothing more it would remove.
    expect(await clio.undo()).toMatchObject({ ok: false, message: "There is no Clio write to undo." });
    expect(calls).toHaveLength(2);
});

it("changes nothing here when the writer refuses, cannot be reached, or rejects the key", async () => {
    const store = demoStore();
    const before = JSON.stringify(store.workspace);
    const ids = today(store);
    const refuse = vi.fn(async () => Response.json({ ok: false, written: 0, results: ids.map((key) => ({ key, ok: false, problem: "Clio has no matter numbered 1187.004." })) })) as unknown as typeof fetch;
    expect(await new Clio(store, CONFIG, Date.now, undefined, refuse).write(ids)).toEqual({ ok: false, message: "Nothing was written to Clio. Clio has no matter numbered 1187.004." });
    expect(store.workspace.entries.some((e) => e.clio)).toBe(false);
    expect(store.workspace.clio?.lines.every((l) => l.stored === null)).toBe(true);
    store.change((w) => { delete w.clio; });
    const down = vi.fn(async () => { throw new TypeError("fetch failed"); }) as unknown as typeof fetch;
    expect(await new Clio(store, CONFIG, Date.now, undefined, down).write(ids)).toMatchObject({ ok: false, message: expect.stringMatching(/Could not reach the Clio writer/) });
    const denied = vi.fn(async () => Response.json({ ok: false, problem: "The key is missing or wrong." }, { status: 401 })) as unknown as typeof fetch;
    expect(await new Clio(store, CONFIG, Date.now, undefined, denied).write(ids)).toMatchObject({ ok: false, message: expect.stringMatching(/did not accept this computer's key/) });
    const busy = vi.fn(async () => Response.json({ ok: false, problem: "Clio is busy. Wait a minute and try again." }, { status: 503 })) as unknown as typeof fetch;
    expect(await new Clio(store, CONFIG, Date.now, undefined, busy).write(ids)).toEqual({ ok: false, message: "Clio is busy. Wait a minute and try again." });
    expect(JSON.stringify(store.workspace)).toBe(before);
});

it("takes one press at a time", async () => {
    const store = demoStore();
    let release: (r: Response) => void = () => undefined;
    const slow = vi.fn(() => new Promise<Response>((resolve) => { release = resolve; })) as unknown as typeof fetch;
    const clio = new Clio(store, CONFIG, Date.now, undefined, slow);
    const first = clio.write(today(store));
    expect(await clio.undo()).toMatchObject({ ok: false, message: expect.stringMatching(/still being updated/) });
    release(Response.json({ ok: false, problem: "Clio is busy. Wait a minute and try again." }, { status: 503 }));
    expect(await first).toMatchObject({ ok: false });
    expect(slow).toHaveBeenCalledTimes(1);
});

it("approves the day to the CMS under the timekeeper's name, apart from Clio, and Undo takes back only the CMS's", async () => {
    const store = demoStore();
    const w = writer();
    const cms = new Clio(store, { url: "http://127.0.0.1:8799/api/time/entries", key: "cms-key" }, () => Date.parse("2026-12-09T23:00:00Z"), "crandon-law-demo", w.fetchImpl, 125_000, "cms", "Daniel Whitcombe");
    expect(store.snapshot().cms).toEqual({ configured: true, busy: null });
    expect(store.snapshot().clio).toEqual({ configured: false, busy: null });
    const ids = today(store);
    const report = await cms.write(ids);
    expect(report).toEqual({ ok: true, message: `${ids.length} entries written to the CMS.` });
    expect(w.calls[0].headers["x-lawdie-key"]).toBe("cms-key");
    expect(w.calls[0].body).toMatchObject({ op: "write", user: "Daniel Whitcombe", marker: "crandon-law-demo" });
    expect(store.workspace.entries.filter((e) => e.cms)).toHaveLength(ids.length);
    expect(store.workspace.entries.some((e) => e.clio)).toBe(false);
    expect(store.workspace.clio ?? null).toBeNull();
    expect((await cms.write(ids)).message).toMatch(/already in the CMS/);
    expect(await cms.undo()).toEqual({ ok: true, message: `${ids.length} entries removed from the CMS.` });
    expect(store.workspace.entries.some((e) => e.cms)).toBe(false);
    expect(w.held.size).toBe(0);
    expect((await new Clio(store, null, Date.now, undefined, w.fetchImpl, 125_000, "cms").write(ids)).message).toBe("This computer is not set up to write to the CMS.");
});

