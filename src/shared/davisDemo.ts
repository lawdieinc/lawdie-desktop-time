/* LAW-1604: an offline presentation workspace. Facts are a checked-in extract of
   demos-davis/workflows/davis/console/world.py; this module never reads real app data. */
import world from "../../resources/demo/davis/world.json";
import { billedHours } from "./billingMode";
import { emptyWorkspace, keepStretch, seconds, validate, type Activity, type Workspace } from "./model";

export const DAVIS_SEED = "davis-law-group";
export const DAVIS_ZONE = "America/Denver";
export const davisEnabled = (env: Record<string, string | undefined>): boolean => env.LAWDIE_DAVIS_DEMO === "1";

export function davisDay(now: number): string {
    return new Intl.DateTimeFormat("en-CA", { timeZone: DAVIS_ZONE, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

/** Firm wall time, including daylight saving; independent of the presenter's timezone. */
export function davisTime(day: string, time: string): number {
    const utc = Date.parse(`${day}T${time}:00Z`);
    const offset = new Intl.DateTimeFormat("en", { timeZone: DAVIS_ZONE, timeZoneName: "longOffset" })
        .formatToParts(utc).find((p) => p.type === "timeZoneName")!.value.replace("GMT", "");
    return Date.parse(`${day}T${time}:00${offset}`);
}

export function davisWorkingDay(day: string, back: number): string {
    const date = new Date(`${day}T12:00:00Z`);
    while (back) { date.setUTCDate(date.getUTCDate() - 1); if (date.getUTCDay() !== 0 && date.getUTCDay() !== 6) back--; }
    return date.toISOString().slice(0, 10);
}

type Sitting = { start: string; end: string; app: string; owner: string; title: string; note: string; keep?: boolean; document?: boolean };
export const DAVIS_TODAY: readonly Sitting[] = [
    { start: "08:00", end: "08:48", app: "Adobe Acrobat", owner: "com.adobe.Acrobat.Pro", title: "2026-RE-0298 Title Commitment Exception 11.pdf - Adobe Acrobat", note: "Reviewed title commitment exception 11 and the ditch rights not of record.", keep: true },
    { start: "09:00", end: "10:12", app: "Microsoft Word", owner: "com.microsoft.Word", title: "2026-RE-0305 Halloran Easement Agreement v3.docx", note: "Revised the Halloran access and utility easement agreement with the survey exhibit.", document: true, keep: true },
    { start: "10:24", end: "10:42", app: "Microsoft Outlook", owner: "com.microsoft.Outlook", title: "2026-RE-0305 — To Dry Cedar Land & Cattle, LLLP: draft easement agreement", note: "Followed up with Dry Cedar on the easement draft for the partners' December meeting.", document: true, keep: true },
    { start: "11:00", end: "11:30", app: "Microsoft Teams", owner: "com.microsoft.teams2", title: "2026-RE-0298 — Call with Lyle Stenberg: ditch company share certificate", note: "Discussed the ditch company share certificate with Lyle Stenberg before closing.", keep: true },
    { start: "13:00", end: "14:12", app: "Microsoft Word", owner: "com.microsoft.Word", title: "2026-RE-0298 Cottonwood Draw Special Warranty Deed.docx", note: "Reviewed the special warranty deed for the purchase of 14 acres on Orchard Mesa.", document: true },
    { start: "14:24", end: "15:00", app: "Adobe Acrobat", owner: "com.adobe.Acrobat.Pro", title: "2026-RE-0305 Halloran Survey Exhibit.pdf - Adobe Acrobat", note: "Checked the survey exhibit against the Halloran access and utility easement." },
    { start: "15:12", end: "15:36", app: "Microsoft Outlook", owner: "com.microsoft.Outlook", title: "2026-RE-0298 — Cottonwood Draw Holdings: December 12 closing", note: "Updated Cottonwood Draw Holdings on title exception 11 and the closing checklist.", document: true, keep: true },
    { start: "16:00", end: "16:12", app: "Notes", owner: "com.apple.Notes", title: "Follow-up notes", note: "Organised follow-up notes; choose the matter before keeping." },
    { start: "16:24", end: "16:42", app: "Adobe Acrobat", owner: "com.adobe.Acrobat.Pro", title: "Recording checklist.pdf - Adobe Acrobat", note: "Reviewed a recording checklist; choose the matter before keeping." },
];

/** Before the 9 AM demo, firm time: one matched sitting kept, one matched waiting, one with no matter for the review. */
export const DAVIS_THIS_MORNING: readonly Sitting[] = [
    { start: "07:30", end: "07:54", app: "Microsoft Outlook", owner: "com.microsoft.Outlook", title: "2026-RE-0298 — Cottonwood Draw Holdings: title exception 11 cleared?", note: "Answered Cottonwood Draw Holdings on title exception 11 before the December 12 closing.", keep: true },
    { start: "08:00", end: "08:36", app: "Microsoft Word", owner: "com.microsoft.Word", title: "2026-RE-0305 Halloran Easement Agreement v4.docx", note: "Made the Dry Cedar partners' changes to the Halloran easement agreement.", document: true },
    { start: "08:40", end: "08:52", app: "Google Chrome", owner: "com.google.Chrome", title: "Mesa County Assessor - Parcel search", note: "Looked up a parcel on the Mesa County Assessor's site; choose the matter before keeping." },
];

/** The server matcher keys on a unique matter number in a title/document. No label-only assignments. */
export function davisMatch(w: Workspace, title: string) {
    const hits = w.projects.filter((p) => p.matterNumber && title.includes(p.matterNumber));
    return hits.length === 1 ? hits[0] : undefined;
}

export function davisWorkspace(day: string, logo: string): Workspace {
    const w = emptyWorkspace();
    const reviewed = davisTime(day, "17:30");
    w.demo = { seed: DAVIS_SEED, epoch: 1, stage: "day", day };
    w.profile = { name: world.timekeeper.name, title: world.timekeeper.title, timekeeper: "CW", rate: world.timekeeper.rate };
    w.billing = { firm: { name: world.firm, address: ["562 White Ave.", "Grand Junction, CO 81501"] }, timekeeper: { name: world.timekeeper.name, title: world.timekeeper.title }, logo };
    Object.assign(w.preferences, { captureEnabled: true, captureTitles: true, captureDocuments: true, suggestMatters: false, importKiwiTime: false, importMeetings: false, crashReports: false, onboardedAt: new Date(reviewed).toISOString() });
    w.projects = world.matters.map((m) => ({ id: `davis-${m.key}`, name: m.name, matterNumber: m.number, client: m.client, color: "gold", hourlyRate: world.timekeeper.rate, archived: m.archived }));
    let n = 0;
    const add = (on: string, s: Sitting): void => {
        const p = davisMatch(w, s.title);
        const a: Activity = {
            id: `davis-${on}-${++n}`, app: s.app, ownerID: s.owner, title: s.title,
            startedAt: new Date(davisTime(on, s.start)).toISOString(), endedAt: new Date(davisTime(on, s.end)).toISOString(),
            endedBy: "switched", disposition: "pending", description: s.note,
            ...(p ? { matter: p.name, matterBy: "ai", projectID: p.id } : {}),
            ...(s.document ? { document: { name: s.title, path: s.app === "Microsoft Outlook" ? null : `/Davis/${p!.matterNumber}/${s.title}`, excerpt: s.note } } : {}),
        };
        w.activities.push(a);
        if (s.keep) {
            if (!p) throw new Error(`Unmatched Davis entry: ${s.title}`);
            const e = keepStretch(w, [a.id], { description: s.note, matter: p.name, projectID: p.id, billable: true, hours: billedHours(seconds(a), 0.1) }, reviewed);
            e.id = `davis-entry-${on}-${n}`;
        }
    };
    for (const back of [3, 2]) {
        const on = davisWorkingDay(day, back);
        add(on, { start: "09:00", end: back === 2 ? "09:24" : "09:36", app: "Microsoft Word", owner: "com.microsoft.Word", title: "2026-RE-0298 Cottonwood Draw — Ditch share certificate letter.docx", note: world.capturedTime.find((r) => r[0] === "cottonwood_purchase" && r[1] === 2)![5] as string, document: true, keep: true });
        add(on, { start: "11:00", end: "11:30", app: "Microsoft Word", owner: "com.microsoft.Word", title: "2026-RE-0305 Halloran Easement Agreement.docx", note: "Reviewed the Halloran access and utility easement agreement and survey exhibit.", document: true, keep: true });
    }
    // The full day is the last working day: the demo runs at 9 AM firm time, so today holds only the early morning.
    for (const s of DAVIS_TODAY) add(davisWorkingDay(day, 1), s);
    for (const s of DAVIS_THIS_MORNING) add(day, s);
    w.sync = { autoSync: true, targets: [{ product: "crm", serverURL: "https://davis-demo.invalid/api", deviceID: "davis-offline-device", deviceName: "Davis demo computer", accountEmail: world.login, lastSyncedAt: new Date(davisTime(day, "08:00")).toISOString(), lastError: null, deletedEntryIDs: [] }] };
    validate(w);
    return w;
}
