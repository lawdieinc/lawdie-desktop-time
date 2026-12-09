import type { ReactNode } from "react";
import { CLIO_MAX_ENTRIES, clioDifferences, clioReady, clioUndoIDs, type ClioLine, type ClioStored, type ClioValues } from "@shared/clio";
import { hoursText } from "@shared/billingMode";
import { money } from "@shared/invoice";
import type { TimeEntry, Workspace } from "@shared/model";
import type { AppState } from "@shared/state";
import { clock } from "@shared/format";
import { Panel } from "./ui";

/* Write to Clio (src/shared/clio.ts): the two buttons beside Export CSV on the Time page, the tag on an entry that is
   in Clio, and the panel that shows each entry of the last press as it was proposed and as Clio holds it. */

const day = (date: string): string => (/^\d{4}-\d{2}-\d{2}$/.test(date) ? new Date(`${date}T12:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) : date || "no date");
const count = (n: number): string => `${n} ${n === 1 ? "entry" : "entries"}`;

/** Write to Clio, for the kept entries shown; and Undo, only while the last write's entries are still in Clio. Not shown
 *  on a computer that is not set up for Clio. Pressing Write is the approval: nothing is sent before it. */
export function ClioButtons({ w, clio, entries, notify }: { w: Workspace; clio: AppState["clio"]; entries: readonly TimeEntry[]; notify: (text: string, ms?: number) => void }): ReactNode {
    if (!clio.configured) return null;
    const ready = clioReady(w, entries).slice(0, CLIO_MAX_ENTRIES);
    const undo = clioUndoIDs(w).length;
    const say = (report: { message: string }): void => notify(report.message, 9000);
    return (
        <>
            {undo > 0 && (
                <button type="button" className="quiet clio-undo" disabled={clio.busy !== null} title={`Remove the ${count(undo)} this wrote from Clio, and nothing else. The entries here go back to how they were.`}
                    onClick={() => void window.lawdie.clioUndo().then(say)}>{clio.busy === "undo" ? "Removing from Clio…" : "Undo"}</button>
            )}
            <button type="button" className="primary slim clio-write" disabled={clio.busy !== null || ready.length === 0}
                title={ready.length ? `Write the ${count(ready.length)} ready here to Clio as time entries, each on its matter. Nothing is sent until you press this.` : "Nothing here is waiting to go to Clio. An entry needs a matter with a number, a narrative and hours, and goes once."}
                onClick={() => void window.lawdie.clioWrite(ready.map((e) => e.id)).then(say)}>{clio.busy === "write" ? "Writing to Clio…" : ready.length ? `Write to Clio (${ready.length})` : "Write to Clio"}</button>
        </>
    );
}

/** On a kept entry that is in Clio. */
export function ClioTag({ entry }: { entry: TimeEntry }): ReactNode {
    if (!entry.clio) return null;
    return <span className="quiet-tag clio-tag" title={`Written to Clio at ${clock(entry.clio.at)}. Clio record ${entry.clio.id}.`}>In Clio</span>;
}

function Facts({ v, stored }: { v: ClioValues; stored?: ClioStored }): ReactNode {
    return (
        <p className="tiny mono clio-facts">
            <span title="Matter">{v.matter || "no matter"}</span><span title="Date">{day(v.date)}</span><span title="Hours">{hoursText(v.hours)} hr</span><span title="Rate">{money(v.rate)} an hour</span>
            {stored && <span title="The time entry's id in Clio">Clio record {stored.id}</span>}
        </p>
    );
}

function Line({ line }: { line: ClioLine }): ReactNode {
    const s = line.stored;
    const differs = clioDifferences(line);
    return (
        <div className={"clio-line" + (line.removed ? " removed" : s ? "" : " failed")}>
            <div className="clio-side">
                <span className="eyebrow">Proposed</span>
                <Facts v={line.proposed} />
                <p className="small">{line.proposed.note}</p>
            </div>
            <div className="clio-side">
                <span className="eyebrow">{line.removed ? "Was in Clio" : s ? "In Clio now" : "Not in Clio"}</span>
                {s ? <>
                    <Facts v={s} stored={s} />
                    <p className="small">{s.note}</p>
                    {(s.client || s.matterName) && <p className="tiny muted">{[s.client, s.matterName].filter(Boolean).join(" · ")}</p>}
                    {line.removed ? <p className="tiny clio-status removed">Removed from Clio{line.removedAt ? ` at ${clock(line.removedAt)}` : ""}. Record {s.id} is gone, and this entry is as it was before.</p>
                        : line.problem ? <p className="tiny clio-status failed">Still in Clio. {line.problem}</p>
                        : <p className="tiny clio-status ok">{differs.length ? `Clio holds it with a difference: ${differs.join(", ")}.` : "Clio holds it as proposed."}</p>}
                </> : <p className="tiny clio-status failed">{line.problem ?? "Clio did not confirm this entry."}</p>}
            </div>
        </div>
    );
}

/** The last press, entry by entry: what was proposed beside what Clio holds, or that it was removed. */
export function ClioPanel({ w }: { w: Workspace }): ReactNode {
    const run = w.clio;
    if (!run?.lines.length) return null;
    const inClio = run.lines.filter((l) => l.stored && !l.removed).length;
    const removed = run.lines.filter((l) => l.removed).length;
    const failed = run.lines.filter((l) => !l.stored).length;
    const summary = [inClio ? `${count(inClio)} in Clio` : "", removed ? `${count(removed)} removed` : "", failed ? `${count(failed)} not written` : ""].filter(Boolean).join(" · ");
    return (
        <Panel>
            <div className="row between">
                <strong>{run.kind === "undo" ? "Removed from Clio" : "Written to Clio"}</strong>
                <span className="eyebrow">{clock(run.at)} · {summary}</span>
            </div>
            <div className="clio-lines">{run.lines.map((l) => <Line key={l.entryID} line={l} />)}</div>
        </Panel>
    );
}
