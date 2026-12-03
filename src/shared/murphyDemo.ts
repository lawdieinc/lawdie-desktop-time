/* LAW-1661: an offline presentation workspace. Facts are a checked-in extract of
   demos-murphy/workflows/murphy-falcon/console/world.py; this module never reads real app data.
   Only the firm's name and logo are real: the timekeeper, clients and matters are invented there. */
import world from "../../resources/demo/murphy/world.json";
import { billedHours } from "./billingMode";
import { emptyWorkspace, keepStretch, seconds, validate, type Activity, type Workspace } from "./model";

export const MURPHY_SEED = "murphy-falcon";
export const MURPHY_ZONE = "America/New_York";
/** The day of the demo (world.TODAY). The seeded day is always this one, whenever the app is opened. */
export const MURPHY_DAY: string = world.today;
export const murphyEnabled = (env: Record<string, string | undefined>): boolean => env.LAWDIE_MURPHY_DEMO === "1";

export function murphyDay(now: number): string {
    return new Intl.DateTimeFormat("en-CA", { timeZone: MURPHY_ZONE, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

/** Firm wall time, including daylight saving; independent of the presenter's timezone. */
export function murphyTime(day: string, time: string): number {
    const utc = Date.parse(`${day}T${time}:00Z`);
    const offset = new Intl.DateTimeFormat("en", { timeZone: MURPHY_ZONE, timeZoneName: "longOffset" })
        .formatToParts(utc).find((p) => p.type === "timeZoneName")!.value.replace("GMT", "");
    return Date.parse(`${day}T${time}:00${offset}`);
}

export function murphyWorkingDay(day: string, back: number): string {
    const date = new Date(`${day}T12:00:00Z`);
    while (back) { date.setUTCDate(date.getUTCDate() - 1); if (date.getUTCDay() !== 0 && date.getUTCDay() !== 6) back--; }
    return date.toISOString().slice(0, 10);
}

const OUTLOOK = { app: "Microsoft Outlook", owner: "com.microsoft.Outlook" };
const WORD = { app: "Microsoft Word", owner: "com.microsoft.Word" };
const ACROBAT = { app: "Adobe Acrobat", owner: "com.adobe.Acrobat.Pro" };
const NETDOCUMENTS = { app: "Google Chrome", owner: "com.google.Chrome" };
const PHONE = { app: "RingCentral", owner: "com.ringcentral.glip" };

type Sitting = { start: string; end: string; app: string; owner: string; title: string; note: string; keep?: boolean; document?: boolean };
/** Daniel R. Ashworth's day on the demo day: after lunch the expert's report and CV arrive in MFM-26-0187 and go into the
 *  complaint. The hero matter is the latest work, so it is the first row to review. */
export const MURPHY_TODAY: readonly Sitting[] = [
    { start: "08:00", end: "08:12", ...OUTLOOK, title: "Inbox - Daniel R. Ashworth - Outlook", note: "Reviewed incoming mail; choose the matter before keeping." },
    { start: "08:15", end: "08:33", ...ACROBAT, title: "Chesapeake Court Reporting - Coleman transcript.pdf - Adobe Acrobat", note: "Opened a transcript from Chesapeake Court Reporting that says only Coleman; choose the matter before keeping." },
    { start: "08:40", end: "10:04", ...ACROBAT, title: "MFM-25-0468 2026-11-19 Coleman - Deposition transcript (Enright).pdf - Adobe Acrobat", note: "Reviewed the transcript of Dr. Enright's deposition and marked testimony on when the bile duct injury was recognized." },
    { start: "10:10", end: "10:34", ...OUTLOOK, title: "MFM-25-0468 — To Russell P. Achterberg: Mr. Coleman's deposition on December 17", note: "Correspondence with defense counsel Russell Achterberg regarding Mr. Coleman's deposition set for December 17, 2026.", document: true },
    { start: "10:40", end: "11:04", ...OUTLOOK, title: "MFM-25-0412 — From Eleanor M. Hollins: defense expert designations", note: "Correspondence with defense counsel Eleanor Hollins regarding the defense expert designations due January 15, 2027.", document: true, keep: true },
    { start: "11:04", end: "11:16", ...NETDOCUMENTS, title: "MFM-25-0412 Fairbanks, Odessa - Correspondence - NetDocuments", note: "Reviewed and filed defense counsel's letter to the Correspondence folder of the matter workspace." },
    { start: "11:20", end: "12:02", ...WORD, title: "MFM-26-0206 Coleman, Bernice - Answers to Interrogatories DRAFT.docx", note: "Drafted answers to the defendants' interrogatories on notice of the broken stair tread.", document: true, keep: true },
    { start: "13:00", end: "13:18", ...OUTLOOK, title: "MFM-26-0187 — From Miriam J. Castellanos, M.D.: report and curriculum vitae", note: "Reviewed e-mail from Dr. Castellanos transmitting her report and curriculum vitae.", document: true, keep: true },
    { start: "13:18", end: "13:30", ...NETDOCUMENTS, title: "MFM-26-0187 Whitaker, Darnell - Experts/Reports - NetDocuments", note: "Filed Dr. Castellanos's report and curriculum vitae to the Experts folders of the matter workspace." },
    { start: "13:35", end: "14:55", ...ACROBAT, title: "MFM-26-0187 2026-12-04 Whitaker - Expert report (Castellanos).pdf - Adobe Acrobat", note: "Reviewed Dr. Castellanos's report on the standard of care and causation against the record chronology." },
    { start: "14:55", end: "15:13", ...ACROBAT, title: "MFM-26-0187 2026-12-04 Whitaker - Expert CV (Castellanos).pdf - Adobe Acrobat", note: "Reviewed Dr. Castellanos's curriculum vitae for board certification and testimony history." },
    { start: "15:20", end: "16:32", ...WORD, title: "MFM-26-0187 Whitaker Complaint DRAFT v2.docx", note: "Revised the draft complaint to add the standard of care and causation allegations from Dr. Castellanos's report.", document: true, keep: true },
    { start: "16:40", end: "17:10", ...PHONE, title: "MFM-26-0187 — Call with Darnell Whitaker", note: "Telephone conference with Mr. Whitaker regarding Dr. Castellanos's report and the filing of the claim.", keep: true },
];

/** The server matcher keys on a unique matter number in a title/document. No label-only assignments. */
export function murphyMatch(w: Workspace, title: string) {
    const hits = w.projects.filter((p) => p.matterNumber && title.includes(p.matterNumber));
    return hits.length === 1 ? hits[0] : undefined;
}

export function murphyWorkspace(day: string, logo: string): Workspace {
    const w = emptyWorkspace();
    const reviewed = murphyTime(day, "17:30");
    const initials = world.timekeeper.name.split(/\s+/).map((part) => part[0]).join("");
    w.demo = { seed: MURPHY_SEED, epoch: 1, stage: "day", day };
    // Plaintiff contingency work: hours and narratives, no hourly rate anywhere (a matter's rate is required, so it is 0).
    w.profile = { name: world.timekeeper.name, title: world.timekeeper.title, timekeeper: initials };
    w.billing = { firm: { name: world.firm, address: world.address }, timekeeper: { name: world.timekeeper.name, title: world.timekeeper.title }, logo };
    Object.assign(w.preferences, { captureEnabled: true, captureTitles: true, captureDocuments: true, suggestMatters: false, importKiwiTime: false, importMeetings: false, crashReports: false, onboardedAt: new Date(reviewed).toISOString() });
    w.projects = world.matters.map((m) => ({ id: `murphy-${m.key}`, name: m.name, matterNumber: m.number, client: m.client, color: "gold", hourlyRate: 0, archived: m.archived }));
    let n = 0;
    const add = (on: string, s: Sitting): void => {
        const p = murphyMatch(w, s.title);
        const a: Activity = {
            id: `murphy-${on}-${++n}`, app: s.app, ownerID: s.owner, title: s.title,
            startedAt: new Date(murphyTime(on, s.start)).toISOString(), endedAt: new Date(murphyTime(on, s.end)).toISOString(),
            endedBy: "switched", disposition: "pending", description: s.note,
            ...(p ? { matter: p.name, matterBy: "ai", projectID: p.id } : {}),
            ...(s.document ? { document: { name: s.title, path: s.app === OUTLOOK.app ? null : `/Murphy/${p!.matterNumber}/${s.title}`, excerpt: s.note } } : {}),
        };
        w.activities.push(a);
        if (s.keep) {
            if (!p) throw new Error(`Unmatched Murphy entry: ${s.title}`);
            const e = keepStretch(w, [a.id], { description: s.note, matter: p.name, projectID: p.id, billable: true, hours: billedHours(seconds(a), 0.1) }, reviewed);
            e.id = `murphy-entry-${on}-${n}`;
        }
    };
    for (const back of [2, 1]) {
        const on = murphyWorkingDay(day, back);
        add(on, { start: "09:00", end: back === 1 ? "09:24" : "09:36", ...WORD, title: "MFM-25-0412 Fairbanks - Summary of Kessler deposition.docx", note: "Revised the summary of Dr. Kessler's deposition testimony on the stroke evaluation.", document: true, keep: true });
        add(on, { start: "11:00", end: "11:30", ...WORD, title: "MFM-26-0187 Whitaker Complaint DRAFT v1.docx", note: "Revised the draft complaint: the parties, agency and the facts from the record chronology.", document: true, keep: true });
    }
    for (const s of MURPHY_TODAY) add(day, s);
    w.sync = { autoSync: true, targets: [{ product: "kiwi", serverURL: "https://murphy-demo.invalid/api", deviceID: "murphy-offline-device", deviceName: "Murphy demo computer", accountEmail: world.login, lastSyncedAt: new Date(murphyTime(day, "08:00")).toISOString(), lastError: null, deletedEntryIDs: [] }] };
    validate(w);
    return w;
}
