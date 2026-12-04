/* LAW-1661: an offline presentation workspace. Facts are a checked-in extract of
   demos-murphy/workflows/murphy-falcon/console/world.py; this module never reads real app data.
   Only the firm's name and logo are real: the timekeeper, clients and matters are invented there. The hourly defense
   client and its matters (world.json "defense") are invented here, since world.py holds only the plaintiff files. */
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
/** Daniel R. Ashworth's day on the demo day, captured without an entry typed. The morning is plaintiff contingency work
 *  (the expert's report and CV arrive in MFM-26-0187 and go into the complaint): hours, never billed. From late morning it
 *  is hourly defense work for the hospital system, about 60% of the day, one task to an entry, written up to bill. */
export const MURPHY_TODAY: readonly Sitting[] = [
    { start: "08:00", end: "08:18", ...OUTLOOK, title: "MFM-26-0187 — From Miriam J. Castellanos, M.D.: report and curriculum vitae", note: "Reviewed e-mail from Dr. Castellanos transmitting her report and curriculum vitae.", document: true, keep: true },
    { start: "08:18", end: "08:30", ...NETDOCUMENTS, title: "MFM-26-0187 Whitaker, Darnell - Experts/Reports - NetDocuments", note: "Filed Dr. Castellanos's report and curriculum vitae to the Experts folders of the matter workspace." },
    { start: "08:35", end: "09:47", ...ACROBAT, title: "MFM-26-0187 2026-12-04 Whitaker - Expert report (Castellanos).pdf - Adobe Acrobat", note: "Reviewed Dr. Castellanos's report on the standard of care and causation against the record chronology.", keep: true },
    { start: "09:50", end: "10:38", ...WORD, title: "MFM-26-0187 Whitaker Complaint DRAFT v2.docx", note: "Revised the draft complaint to add the standard of care and causation allegations from Dr. Castellanos's report.", document: true, keep: true },
    { start: "10:40", end: "11:04", ...OUTLOOK, title: "MFM-25-0412 — From Eleanor M. Hollins: defense expert designations", note: "Correspondence with defense counsel Eleanor Hollins regarding the defense expert designations due January 15, 2027.", document: true, keep: true },
    { start: "11:04", end: "11:16", ...ACROBAT, title: "Chesapeake Court Reporting - Coleman transcript.pdf - Adobe Acrobat", note: "Opened a transcript from Chesapeake Court Reporting that says only Coleman; choose the matter before keeping." },
    { start: "11:20", end: "12:20", ...WORD, title: "4170-0031 Brannigan - Halvorsen deposition preparation outline.docx", note: "Draft outline of anticipated cross-examination topics for deposition preparation of defense emergency medicine expert Dr. Halvorsen.", document: true, keep: true },
    { start: "13:00", end: "13:54", ...PHONE, title: "4170-0031 — Call with Dr. Halvorsen: deposition preparation", note: "Telephone conference with defense expert Dr. Halvorsen to prepare for his December 11, 2026 deposition.", keep: true },
    { start: "13:58", end: "14:40", ...ACROBAT, title: "4170-0023 Okonkwo - Plaintiffs' Designation of Expert Witnesses.pdf - Adobe Acrobat", note: "Review and analyze plaintiffs' designation of expert witnesses for disclosed standard of care and causation opinions.", keep: true },
    { start: "14:42", end: "15:06", ...PHONE, title: "4170-0023 — Call with Marguerite Ostrander, Risk Management", note: "Telephone conference with risk manager M. Ostrander regarding plaintiffs' expert designation and selection of defense obstetrics expert.", keep: true },
    { start: "15:10", end: "16:04", ...ACROBAT, title: "4170-0038 Delacroix - Deposition transcript (Boyle, R.N.).pdf - Adobe Acrobat", note: "Review transcript of deposition of charge nurse T. Boyle and identify testimony for motions in limine." },
    { start: "16:08", end: "16:44", ...WORD, title: "4170-0038 Delacroix - Pre-trial status report to Magothy Ridge.docx", note: "Draft pre-trial status report to client regarding expert discovery, pending motions and trial readiness.", document: true, keep: true },
    { start: "16:48", end: "17:06", ...OUTLOOK, title: "4170-0023 — To Gerald T. Whitcombe: dates for treating physician depositions", note: "Exchange e-mail with plaintiffs' counsel G. Whitcombe regarding dates for depositions of treating physicians.", document: true },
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
    // Plaintiff matters are contingency work: no rate (a matter's rate is required, so it is 0) and kept as not billable,
    // so they show hours and never a fee. The hospital system's defense matters bill by the hour at the partner's rate.
    w.profile = { name: world.timekeeper.name, title: world.timekeeper.title, timekeeper: initials };
    w.billing = { firm: { name: world.firm, address: world.address }, timekeeper: { name: world.timekeeper.name, title: world.timekeeper.title }, logo };
    Object.assign(w.preferences, { captureEnabled: true, captureTitles: true, captureDocuments: true, suggestMatters: false, importKiwiTime: false, importMeetings: false, crashReports: false, onboardedAt: new Date(reviewed).toISOString() });
    w.projects = [
        ...world.matters.map((m) => ({ id: `murphy-${m.key}`, name: m.name, matterNumber: m.number, client: m.client, color: "gold", hourlyRate: 0, archived: m.archived })),
        ...world.defense.matters.map((m) => ({ id: `murphy-${m.key}`, name: m.name, matterNumber: m.number, client: world.defense.client, color: "gold", hourlyRate: world.defense.rate, archived: m.archived })),
    ];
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
            const e = keepStretch(w, [a.id], { description: s.note, matter: p.name, projectID: p.id, billable: p.hourlyRate > 0, hours: billedHours(seconds(a), 0.1) }, reviewed);
            e.id = `murphy-entry-${on}-${n}`;
        }
    };
    for (const back of [2, 1]) {
        const on = murphyWorkingDay(day, back);
        add(on, { start: "09:00", end: back === 1 ? "09:24" : "09:36", ...WORD, title: "4170-0038 Delacroix - Motion in limine DRAFT.docx", note: "Draft motion in limine to exclude undisclosed opinions of plaintiff's nursing expert.", document: true, keep: true });
        add(on, { start: "11:00", end: "11:30", ...WORD, title: "MFM-26-0187 Whitaker Complaint DRAFT v1.docx", note: "Revised the draft complaint: the parties, agency and the facts from the record chronology.", document: true, keep: true });
    }
    for (const s of MURPHY_TODAY) add(day, s);
    w.sync = { autoSync: true, targets: [{ product: "kiwi", serverURL: "https://murphy-demo.invalid/api", deviceID: "murphy-offline-device", deviceName: "Murphy demo computer", accountEmail: world.login, lastSyncedAt: new Date(murphyTime(day, "08:00")).toISOString(), lastError: null, deletedEntryIDs: [] }] };
    validate(w);
    return w;
}
