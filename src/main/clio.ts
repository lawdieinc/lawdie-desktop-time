/* Write to Clio, the network half (the rules are src/shared/clio.ts). The app never holds a Clio sign-in: it posts to
   Lawdie's Clio writer (infra/clio-time-lambda, a Lambda behind a Function URL) with a shared key, and the writer
   signs in to Clio. Nothing is sent until the person presses Write to Clio or Undo.

   Where the writer is comes from the environment, never from the workspace or the repo:
     LAWDIE_CLIO_TIME_URL   the writer's https address
     LAWDIE_CLIO_TIME_KEY   the shared key, sent as the x-lawdie-key header
   `npm run demo:<key>` reads both from the git-ignored .env at the repo root. Without them the buttons are not shown.

   Approve to CMS is the same press for the firm's CMS (target "cms"): the CMS's own time endpoint takes the same
   request and answers in the same shape, and holds the entry under the timekeeper's name sent with it.
     LAWDIE_CMS_TIME_URL    the CMS's time endpoint (https, or http on this computer for a local preview)
     LAWDIE_CMS_TIME_KEY    its key, sent as the x-lawdie-key header */
import { clioUndoIDs, clioWriteRequest, readUndoAnswer, readWriteAnswer, recordClioUndo, recordClioWrite, NOTHING_TO_UNDO, TARGET_NAME, type ClioRequest, type WriteTarget } from "@shared/clio";
import { WorkspaceError } from "@shared/model";
import type { Store } from "./store";

export type ClioConfig = { url: string; key: string };
/** What a press did, in a line for the toast. */
export type ClioReport = { ok: boolean; message: string };

/** The writer's address and key, or null when this computer is not set up for Clio. Only https is ever used. */
export function clioConfig(env: Record<string, string | undefined>, target: WriteTarget = "clio"): ClioConfig | null {
    const name = target === "cms" ? "LAWDIE_CMS_TIME" : "LAWDIE_CLIO_TIME";
    const url = env[`${name}_URL`]?.trim(), key = env[`${name}_KEY`]?.trim();
    if (!url || !key) return null;
    try {
        const at = new URL(url);
        // Plain http only to this computer itself (a local preview of the CMS); anywhere else must be https.
        const here = at.protocol === "http:" && (at.hostname === "127.0.0.1" || at.hostname === "localhost");
        if (at.protocol !== "https:" && !here) return null;
    } catch { return null; }
    return { url, key };
}

const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

export class Clio {
    private busy = false;

    /** `marker` tags what this workspace writes (a firm demo's own mark); without one the writer uses its default. */
    constructor(private readonly store: Store, private readonly config: ClioConfig | null, private readonly clock: () => number = Date.now, private readonly marker?: string, private readonly fetchImpl: typeof fetch = fetch, private readonly timeoutMs = 125_000, private readonly target: WriteTarget = "clio", private readonly user?: string) {
        store[target] = { configured: config !== null, busy: null };
    }

    /** The destination in a sentence ("Clio", "the CMS"), and what answers for it ("the Clio writer", "the CMS"). */
    private get N(): string { return TARGET_NAME[this.target]; }
    private get writer(): string { return this.target === "clio" ? "the Clio writer" : "the CMS"; }
    private cap(text: string): string { return text.charAt(0).toUpperCase() + text.slice(1); }

    private async ask(request: ClioRequest): Promise<unknown> {
        let response: Response;
        try {
            response = await this.fetchImpl(this.config!.url, { method: "POST", headers: { "Content-Type": "application/json", "x-lawdie-key": this.config!.key }, body: JSON.stringify(request), signal: AbortSignal.timeout(this.timeoutMs) });
        } catch {
            throw new WorkspaceError(`Could not reach ${this.writer}. Check the connection, then look in ${this.N} before trying again.`);
        }
        const answer: unknown = await response.json().catch(() => null);
        if (response.status === 401) throw new WorkspaceError(`${this.cap(this.writer)} did not accept this computer's key.`);
        // A refusal with a per-entry answer is read like any other answer; anything else is the writer's own words.
        if (!response.ok && !Array.isArray((answer as { results?: unknown })?.results)) throw new WorkspaceError(typeof (answer as { problem?: unknown })?.problem === "string" ? (answer as { problem: string }).problem : `${this.cap(this.writer)} answered ${response.status}.`);
        return answer;
    }

    private async press(kind: "write" | "undo", work: () => Promise<ClioReport>): Promise<ClioReport> {
        if (!this.config) return { ok: false, message: `This computer is not set up to write to ${this.N}.` };
        if (this.busy) return { ok: false, message: `${this.cap(this.N)} is still being updated. Wait for it to finish.` };
        this.busy = true;
        this.store.setClio({ configured: true, busy: kind }, this.target);
        try {
            return await work();
        } catch (err) {
            if (!(err instanceof WorkspaceError)) this.store.onError?.(this.target, err);
            return { ok: false, message: err instanceof WorkspaceError ? err.message : `${this.cap(this.N)} could not be updated. Nothing was changed here.` };
        } finally {
            this.busy = false;
            this.store.setClio({ configured: true, busy: null }, this.target);
        }
    }

    /** Write these kept entries (by id) to Clio. The press is the approval: nothing was sent before it. */
    write(ids: string[]): Promise<ClioReport> {
        return this.press("write", async () => {
            const request = clioWriteRequest(this.store.workspace, ids, this.marker, this.target, this.user);
            const lines = readWriteAnswer(request, await this.ask(request), this.target);
            let done = { written: 0, failed: lines.length };
            if (!this.store.change((w) => { done = recordClioWrite(w, lines, this.clock(), this.target); })) {
                // Clio was changed and this file was not: say so, with the records, rather than lose them.
                const made = lines.filter((l) => l.stored).map((l) => l.stored!.id);
                return { ok: false, message: made.length ? `${this.cap(this.N)} took ${plural(made.length, "entry", "entries")} (${made.join(", ")}), but they could not be saved here. Remove them in ${this.N}.` : `Nothing was written to ${this.N}.` };
            }
            const first = lines.find((l) => l.problem)?.problem;
            if (!done.written) return { ok: false, message: `Nothing was written to ${this.N}. ${first ?? ""}`.trim() };
            return { ok: done.failed === 0, message: `${plural(done.written, "entry", "entries")} written to ${this.N}.${done.failed ? ` ${plural(done.failed, "entry was", "entries were")} not: ${first}` : ""}` };
        });
    }

    /** Take back the last write: delete exactly the Clio entries it made, and put the entries here back as they were. */
    undo(): Promise<ClioReport> {
        return this.press("undo", async () => {
            const ids = clioUndoIDs(this.store.workspace, this.target);
            if (!ids.length) return { ok: false, message: NOTHING_TO_UNDO[this.target] };
            const { gone, left } = readUndoAnswer(ids, await this.ask({ op: "undo", ...(this.marker ? { marker: this.marker } : {}), ids }), this.target);
            let done = { removed: 0, left: ids.length };
            if (!this.store.change((w) => { done = recordClioUndo(w, gone, left, this.clock(), this.target); })) return { ok: false, message: `${this.cap(this.N)} was updated, but the change could not be saved here.` };
            if (!done.removed) return { ok: false, message: `Nothing was removed from ${this.N}. ${[...left.values()][0] ?? ""}`.trim() };
            return { ok: done.left === 0, message: `${plural(done.removed, "entry", "entries")} removed from ${this.N}.${done.left ? ` ${plural(done.left, "entry is", "entries are")} still there: ${[...left.values()][0]}` : ""}` };
        });
    }
}
