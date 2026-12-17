import type { ReactNode } from "react";
import { CLIO_MAX_ENTRIES, clioDifferences, clioReady, clioUndoIDs, type ClioLine, type ClioStored, type ClioValues, type WriteTarget } from "@shared/clio";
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

/* The same buttons, tag and panel serve both destinations (target): Clio, and the firm's CMS (Approve to CMS). */
const WORDS: Record<WriteTarget, { name: string; short: string; press: string; pressing: string; done: string; record: string }> = {
    clio: { name: "Clio", short: "Clio", press: "Write to Clio", pressing: "Writing to Clio…", done: "Written to Clio", record: "Clio record" },
    cms: { name: "the CMS", short: "CMS", press: "Approve to CMS", pressing: "Approving to the CMS…", done: "Approved to the CMS", record: "CMS entry" },
};
const cap = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

/** Write to Clio, for the kept entries shown; and Undo, only while the last write's entries are still in Clio. Not shown
 *  on a computer that is not set up for Clio. Pressing Write is the approval: nothing is sent before it. */
export function ClioButtons({ w, clio, entries, notify, target = "clio" }: { w: Workspace; clio: AppState["clio"]; entries: readonly TimeEntry[]; notify: (text: string, ms?: number) => void; target?: WriteTarget }): ReactNode {
    if (!clio.configured) return null;
    const T = WORDS[target];
    const ready = clioReady(w, entries, target).slice(0, CLIO_MAX_ENTRIES);
    const undo = clioUndoIDs(w, target).length;
    const write = target === "cms" ? window.lawdie.cmsWrite : window.lawdie.clioWrite;
    const takeBack = target === "cms" ? window.lawdie.cmsUndo : window.lawdie.clioUndo;
    const say = (report: { message: string }): void => notify(report.message, 9000);
    return (
        <>
            {undo > 0 && (
                <button type="button" className={`quiet ${target}-undo`} disabled={clio.busy !== null} title={`Remove the ${count(undo)} this wrote from ${T.name}, and nothing else. The entries here go back to how they were.`}
                    onClick={() => void takeBack().then(say)}>{clio.busy === "undo" ? `Removing from ${T.name}…` : target === "cms" ? "Undo CMS" : "Undo"}</button>
            )}
            <button type="button" className={`primary slim ${target}-write`} disabled={clio.busy !== null || ready.length === 0}
                title={ready.length ? `Write the ${count(ready.length)} ready here to ${T.name} as time entries, each on its matter. Nothing is sent until you press this.` : `Nothing here is waiting to go to ${T.name}. An entry needs a matter with a number, a narrative and hours, and goes once.`}
                onClick={() => void write(ready.map((e) => e.id)).then(say)}>{clio.busy === "write" ? T.pressing : ready.length ? `${T.press} (${ready.length})` : T.press}</button>
        </>
    );
}

/** On a kept entry that is in Clio. */
export function ClioTag({ entry, target = "clio" }: { entry: TimeEntry; target?: WriteTarget }): ReactNode {
    const mark = entry[target];
    if (!mark) return null;
    const T = WORDS[target];
    return <span className={`quiet-tag clio-tag ${target}-tag`} title={`${T.done} at ${clock(mark.at)}. ${T.record} ${mark.id}.`}>In {T.short}</span>;
}

function Facts({ v, stored, target }: { v: ClioValues; stored?: ClioStored; target: WriteTarget }): ReactNode {
    return (
        <p className="tiny mono clio-facts">
            <span title="Matter">{v.matter || "no matter"}</span><span title="Date">{day(v.date)}</span><span title="Hours">{hoursText(v.hours)} hr</span><span title="Rate">{money(v.rate)} an hour</span>
            {stored && <span title={`The time entry's id in ${WORDS[target].name}`}>{WORDS[target].record} {stored.id}</span>}
        </p>
    );
}

function Line({ line, target }: { line: ClioLine; target: WriteTarget }): ReactNode {
    const s = line.stored;
    const T = WORDS[target];
    const differs = clioDifferences(line);
    return (
        <div className={"clio-line" + (line.removed ? " removed" : s ? "" : " failed")}>
            <div className="clio-side">
                <span className="eyebrow">Proposed</span>
                <Facts v={line.proposed} target={target} />
                <p className="small">{line.proposed.note}</p>
            </div>
            <div className="clio-side">
                <span className="eyebrow">{line.removed ? `Was in ${T.name}` : s ? `In ${T.name} now` : `Not in ${T.name}`}</span>
                {s ? <>
                    <Facts v={s} stored={s} target={target} />
                    <p className="small">{s.note}</p>
                    {(s.client || s.matterName) && <p className="tiny muted">{[s.client, s.matterName].filter(Boolean).join(" · ")}</p>}
                    {line.removed ? <p className="tiny clio-status removed">Removed from {T.name}{line.removedAt ? ` at ${clock(line.removedAt)}` : ""}. Record {s.id} is gone, and this entry is as it was before.</p>
                        : line.problem ? <p className="tiny clio-status failed">Still in {T.name}. {line.problem}</p>
                        : <p className="tiny clio-status ok">{differs.length ? `${cap(T.name)} holds it with a difference: ${differs.join(", ")}.` : `${cap(T.name)} holds it as proposed.`}</p>}
                </> : <p className="tiny clio-status failed">{line.problem ?? `${cap(T.name)} did not confirm this entry.`}</p>}
            </div>
        </div>
    );
}

/** The last press, entry by entry: what was proposed beside what Clio holds, or that it was removed. */
export function ClioPanel({ w, target = "clio" }: { w: Workspace; target?: WriteTarget }): ReactNode {
    const run = w[target];
    const T = WORDS[target];
    if (!run?.lines.length) return null;
    const inClio = run.lines.filter((l) => l.stored && !l.removed).length;
    const removed = run.lines.filter((l) => l.removed).length;
    const failed = run.lines.filter((l) => !l.stored).length;
    const summary = [inClio ? `${count(inClio)} in ${T.name}` : "", removed ? `${count(removed)} removed` : "", failed ? `${count(failed)} not written` : ""].filter(Boolean).join(" · ");
    return (
        <Panel>
            <div className="row between">
                <strong>{run.kind === "undo" ? `Removed from ${T.name}` : T.done}</strong>
                <span className="eyebrow">{clock(run.at)} · {summary}</span>
            </div>
            <div className={`clio-lines ${target}-lines`}>{run.lines.map((l) => <Line key={l.entryID} line={l} target={target} />)}</div>
        </Panel>
    );
}
