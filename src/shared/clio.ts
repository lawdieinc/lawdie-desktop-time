/* Write to Clio: kept entries become Clio time entries on the press of a button, and Undo takes out exactly the
   ones that press made. Clio stays the firm's system of record; this writes into it. Pure, like the model: what can
   be written, what is asked of the writer, how its answer is read, and what the workspace remembers. The network is
   src/main/clio.ts; the writer itself is infra/clio-time-lambda (it holds the Clio sign-in, the app never does). */
import { entryHours } from "./billingMode";
import { WorkspaceError, type TimeEntry, type Workspace } from "./model";

/** Where kept entries can be written on a press: Clio (Write to Clio), or the firm's CMS (Approve to CMS). The rules
 *  below are the same for both; each keeps its own mark on the entry (`TimeEntry.clio`, `TimeEntry.cms`) and its own
 *  last run (`Workspace.clio`, `Workspace.cms`), so an entry can be in one, the other or both. */
export type WriteTarget = "clio" | "cms";
/** The destination as it is named in a sentence. */
export const TARGET_NAME: Record<WriteTarget, string> = { clio: "Clio", cms: "the CMS" };
/** What Undo says when there is nothing of this destination's to take back. */
export const NOTHING_TO_UNDO: Record<WriteTarget, string> = { clio: "There is no Clio write to undo.", cms: "There is no CMS approval to undo." };

/** One time entry as it is proposed to Clio, and as Clio is asked to hold it. */
export type ClioValues = {
    /** The matter's number, as Clio shows it. */
    matter: string;
    /** The local day of the work, YYYY-MM-DD. */
    date: string;
    hours: number;
    /** Dollars an hour. */
    rate: number;
    /** The narrative. */
    note: string;
};
/** What Clio holds after the write, read back from Clio. */
export type ClioStored = ClioValues & {
    /** Clio's id of the time entry. */
    id: number;
    matterName?: string;
    client?: string;
    total?: number;
    /** The line the writer adds under the narrative so its entries can be told from anyone else's. */
    mark?: string;
};
/** On an entry that is in Clio: the record and when it was written. */
export type ClioMark = { id: number; at: string; stored: ClioStored };
/** One entry of a run: what was proposed, what Clio holds, and after an Undo that it was removed. */
export type ClioLine = { entryID: string; proposed: ClioValues; stored: ClioStored | null; problem?: string; removed?: boolean; removedAt?: string };
/** The last press: a write, or the Undo of one. */
export type ClioRun = { kind: "write" | "undo"; at: string; lines: ClioLine[] };

export type ClioRequestEntry = ClioValues & { key: string };
export type ClioRequest =
    | { op: "write"; marker?: string; /** The timekeeper's name, for a destination that does not sign in as one. */ user?: string; entries: ClioRequestEntry[] }
    | { op: "undo"; marker?: string; ids: number[] }
    | { op: "state"; marker?: string };

/** The writer takes at most this many entries a press, to stay inside Clio's 50 calls a minute. */
export const CLIO_MAX_ENTRIES = 40;

const dayOf = (iso: string): string => {
    const d = new Date(iso);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

/** Why an entry cannot be written to Clio as it stands, or null when it is ready. */
export function clioCheck(w: Workspace, e: TimeEntry, target: WriteTarget = "clio"): string | null {
    const N = TARGET_NAME[target];
    if (e[target]) return `It is already in ${N}.`;
    if (e.admin) return "Non-billable admin time stays in your log.";
    if (e.status === "suggested" || e.status === "flagged") return "It is waiting for you to confirm it.";
    if (!e.billable) return "It is not billable.";
    const p = w.projects.find((x) => x.id === e.projectID);
    if (!p) return "It is on no matter.";
    if (!p.matterNumber?.trim()) return `${p.name} has no matter number to find it by in ${N}.`;
    if (!e.description.trim()) return "It has no narrative.";
    if (!(entryHours(e) > 0)) return "It has no hours.";
    return null;
}

/** The entries of `list` that are ready for Clio, in the list's order. */
export const clioReady = (w: Workspace, list: readonly TimeEntry[], target: WriteTarget = "clio"): TimeEntry[] => list.filter((e) => clioCheck(w, e, target) === null);

/** An entry as it is proposed to Clio: its matter's number, its day, the hours it is billed at, its rate and narrative. */
export function clioProposal(w: Workspace, e: TimeEntry, target: WriteTarget = "clio"): ClioValues {
    const why = clioCheck(w, e, target);
    if (why) throw new WorkspaceError(`“${e.description.slice(0, 60)}” was not written to ${TARGET_NAME[target]}. ${why}`);
    return { matter: w.projects.find((p) => p.id === e.projectID)!.matterNumber!.trim(), date: dayOf(e.startedAt), hours: entryHours(e), rate: e.hourlyRate, note: e.description.trim() };
}

/** The write asked of the writer for these entries (by id). Refused when one of them is not ready, so nothing goes half-asked. */
export function clioWriteRequest(w: Workspace, ids: readonly string[], marker?: string, target: WriteTarget = "clio", user?: string): Extract<ClioRequest, { op: "write" }> {
    const N = TARGET_NAME[target];
    const picked = [...new Set(ids)].map((id) => w.entries.find((e) => e.id === id));
    if (!picked.length) throw new WorkspaceError(`No entries are ready for ${N}.`);
    if (picked.some((e) => !e)) throw new WorkspaceError(`An entry is no longer here. Nothing was written to ${N}.`);
    if (picked.length > CLIO_MAX_ENTRIES) throw new WorkspaceError(`Write at most ${CLIO_MAX_ENTRIES} entries to ${N} at once.`);
    return { op: "write", ...(marker ? { marker } : {}), ...(user ? { user } : {}), entries: (picked as TimeEntry[]).map((e) => ({ key: e.id, ...clioProposal(w, e, target) })) };
}

const text = (v: unknown): string | undefined => (typeof v === "string" && v ? v : undefined);
const number = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined);

/** The writer's answer to a write, as one line per entry asked. An entry the answer does not account for is a problem,
 *  never a silent success; a line counts as written only with Clio's id and the values Clio holds. */
export function readWriteAnswer(request: Extract<ClioRequest, { op: "write" }>, answer: unknown, target: WriteTarget = "clio"): ClioLine[] {
    const unconfirmed = `${TARGET_NAME[target].replace(/^t/, "T")} did not confirm this entry.`;
    const results = Array.isArray((answer as { results?: unknown })?.results) ? (answer as { results: unknown[] }).results : [];
    const overall = text((answer as { problem?: unknown })?.problem);
    return request.entries.map(({ key, ...proposed }) => {
        const r = results.find((x) => !!x && typeof x === "object" && (x as { key?: unknown }).key === key) as { ok?: unknown; id?: unknown; stored?: Record<string, unknown>; problem?: unknown } | undefined;
        const s = r?.stored;
        const id = number(r?.id);
        if (!r || r.ok !== true || id === undefined || !s || typeof s !== "object") return { entryID: key, proposed, stored: null, problem: text(r?.problem) ?? overall ?? unconfirmed };
        const stored: ClioStored = {
            id, matter: text(s.matter) ?? "", date: text(s.date) ?? "", hours: number(s.hours) ?? 0, rate: number(s.rate) ?? 0, note: typeof s.note === "string" ? s.note : "",
            ...(text(s.matter_description) ? { matterName: text(s.matter_description) } : {}), ...(text(s.client) ? { client: text(s.client) } : {}),
            ...(number(s.total) !== undefined ? { total: number(s.total) } : {}), ...(text(s.mark) ? { mark: text(s.mark) } : {}),
        };
        return { entryID: key, proposed, stored };
    });
}

/** Remember a write: each entry Clio confirmed is marked with its record, and the run is the one Undo can take back. */
export function recordClioWrite(w: Workspace, lines: ClioLine[], now: number, target: WriteTarget = "clio"): { written: number; failed: number } {
    const at = new Date(now).toISOString();
    for (const line of lines) {
        const e = w.entries.find((x) => x.id === line.entryID);
        if (e && line.stored) e[target] = { id: line.stored.id, at, stored: line.stored };
    }
    w[target] = { kind: "write", at, lines };
    const written = lines.filter((l) => l.stored).length;
    return { written, failed: lines.length - written };
}

/** The Clio records Undo would remove: the ones the last write made that are still there. Nothing else, ever. */
export const clioUndoIDs = (w: Workspace, target: WriteTarget = "clio"): number[] => (w[target]?.lines ?? []).filter((l) => l.stored && !l.removed).map((l) => l.stored!.id);

/** The writer's answer to an undo: the ids Clio confirms are gone, and why any other was left. */
export function readUndoAnswer(ids: readonly number[], answer: unknown, target: WriteTarget = "clio"): { gone: number[]; left: Map<number, string> } {
    const results = Array.isArray((answer as { results?: unknown })?.results) ? (answer as { results: unknown[] }).results : [];
    const overall = text((answer as { problem?: unknown })?.problem);
    const gone: number[] = [];
    const left = new Map<number, string>();
    for (const id of ids) {
        const r = results.find((x) => !!x && typeof x === "object" && (x as { id?: unknown }).id === id) as { gone?: unknown; problem?: unknown } | undefined;
        if (r?.gone === true) gone.push(id); else left.set(id, text(r?.problem) ?? overall ?? `${TARGET_NAME[target].replace(/^t/, "T")} did not confirm that it is gone.`);
    }
    return { gone, left };
}

/** Remember an undo: an entry whose Clio record is gone is as it was before the write, and its line says it was removed. */
export function recordClioUndo(w: Workspace, gone: readonly number[], left: ReadonlyMap<number, string>, now: number, target: WriteTarget = "clio"): { removed: number; left: number } {
    const run = w[target];
    if (!run) throw new WorkspaceError(NOTHING_TO_UNDO[target]);
    const at = new Date(now).toISOString();
    let removed = 0;
    for (const line of run.lines) {
        if (!line.stored || line.removed) continue;
        if (gone.includes(line.stored.id)) {
            line.removed = true; line.removedAt = at; delete line.problem; removed++;
            const e = w.entries.find((x) => x.id === line.entryID);
            if (e?.[target]?.id === line.stored.id) delete e[target];
        } else if (left.has(line.stored.id)) line.problem = left.get(line.stored.id);
    }
    if (removed) { run.kind = "undo"; run.at = at; }
    return { removed, left: clioUndoIDs(w, target).length };
}

/** Where what Clio holds differs from what was proposed, in words ("hours 0.6 → 0.5"); empty when Clio holds it as proposed. */
export function clioDifferences(line: ClioLine): string[] {
    const s = line.stored;
    if (!s) return [];
    const p = line.proposed;
    const out: string[] = [];
    if (s.matter !== p.matter) out.push(`matter ${p.matter} → ${s.matter || "none"}`);
    if (s.date !== p.date) out.push(`date ${p.date} → ${s.date || "none"}`);
    if (Math.abs(s.hours - p.hours) > 0.0001) out.push(`hours ${p.hours} → ${s.hours}`);
    if (Math.abs(s.rate - p.rate) > 0.0001) out.push(`rate ${p.rate} → ${s.rate}`);
    if (s.note.trim() !== p.note.trim()) out.push("the narrative");
    return out;
}

export const clioValid = (w: Workspace): boolean => targetValid(w, "clio") && targetValid(w, "cms");

function targetValid(w: Workspace, target: WriteTarget): boolean {
    const values = (v: unknown): boolean => !!v && typeof v === "object" && typeof (v as ClioValues).matter === "string" && typeof (v as ClioValues).date === "string" && Number.isFinite((v as ClioValues).hours) && Number.isFinite((v as ClioValues).rate) && typeof (v as ClioValues).note === "string";
    const stored = (v: unknown): boolean => values(v) && Number.isInteger((v as ClioStored).id) && (v as ClioStored).id > 0;
    const run = w[target];
    return w.entries.every((e) => { const m = e[target]; return m == null || (typeof m === "object" && Number.isInteger(m.id) && typeof m.at === "string" && stored(m.stored)); })
        && (run == null || ((run.kind === "write" || run.kind === "undo") && typeof run.at === "string" && Array.isArray(run.lines)
            && run.lines.every((l) => !!l && typeof l.entryID === "string" && values(l.proposed) && (l.stored === null || stored(l.stored)))));
}
