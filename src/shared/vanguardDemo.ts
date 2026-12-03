/* Offline presentation workspace from the Vanguard brief. All people and matters are invented. */
import world from "../../resources/demo/vanguard/world.json";
import { billedHours } from "./billingMode";
import { emptyWorkspace, keepStretch, seconds, validate, type Activity, type Workspace } from "./model";

export const VANGUARD_SEED = "vanguard-visa";
export const VANGUARD_ZONE = "America/Los_Angeles";
/** The day of the demo (world.TODAY). The seeded day is always this one, whenever the app is opened. */
export const VANGUARD_DAY: string = world.today;
export const vanguardEnabled = (env: Record<string, string | undefined>): boolean => env.LAWDIE_VANGUARD_DEMO === "1";

export function vanguardDay(now: number): string {
    return new Intl.DateTimeFormat("en-CA", { timeZone: VANGUARD_ZONE, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

/** Firm wall time, including daylight saving; independent of the presenter's timezone. */
export function vanguardTime(day: string, time: string): number {
    const utc = Date.parse(`${day}T${time}:00Z`);
    const offset = new Intl.DateTimeFormat("en", { timeZone: VANGUARD_ZONE, timeZoneName: "longOffset" })
        .formatToParts(utc).find((p) => p.type === "timeZoneName")!.value.replace("GMT", "");
    return Date.parse(`${day}T${time}:00${offset}`);
}

export function vanguardWorkingDay(day: string, back: number): string {
    const date = new Date(`${day}T12:00:00Z`);
    while (back) { date.setUTCDate(date.getUTCDate() - 1); if (date.getUTCDay() !== 0 && date.getUTCDay() !== 6) back--; }
    return date.toISOString().slice(0, 10);
}

const OUTLOOK = { app: "Microsoft Outlook", owner: "com.microsoft.Outlook" };
const WORD = { app: "Microsoft Word", owner: "com.microsoft.Word" };
const ACROBAT = { app: "Adobe Acrobat", owner: "com.adobe.Acrobat.Pro" };
const BROWSER = { app: "Google Chrome", owner: "com.google.Chrome" };
const PHONE = { app: "RingCentral", owner: "com.ringcentral.glip" };

type Sitting = { start: string; end: string; app: string; owner: string; title: string; note: string; keep?: boolean; document?: boolean };
/** Daniel Okafor's fixed day; the petition is the latest work and leads the review. */
export const VANGUARD_TODAY: readonly Sitting[] = [
    { start: "08:00", end: "08:18", ...OUTLOOK, title: "Inbox - Daniel Okafor - Outlook", note: "Reviewed incoming e-mail and organised follow-ups; choose the matter before keeping." },
    { start: "08:20", end: "09:14", ...WORD, title: "2026-EB1-0118 Zhao - RFE response outline.docx", note: "Outlined evidence of major significance and sustained acclaim; the RFE accepts judging and scholarly articles, with the response due January 29, 2027.", document: true },
    { start: "09:20", end: "09:50", ...OUTLOOK, title: "2026-NIW-0139 Adeyemi - I-140 receipt and priority date", note: "Reviewed receipt IOE0999204417 and explained that the October 20 priority date is not current under December's EB-2 Rest of World Dates for Filing.", document: true, keep: true },
    { start: "10:00", end: "10:30", ...WORD, title: "2026-EB1-0064 Petrov - Post-approval memo.docx", note: "Reviewed the I-485, I-765 and I-131 checklist and the December 9 medical exam; EB-1 Rest of World is current.", document: true, keep: true },
    { start: "10:40", end: "11:28", ...BROWSER, title: "2026-EB1-0147 Raghunathan - USCIS Policy Manual, Volume 6, Part F, Chapter 2", note: "Reviewed the two-step extraordinary ability analysis for the petition's final merits section." },
    { start: "11:30", end: "12:12", ...BROWSER, title: "2026-EB1-0147 Raghunathan - Google Scholar citation record", note: "Cross-checked the November 20 record of 23 papers and 2,140 citations against the CALIBER adoption exhibits." },
    { start: "13:00", end: "14:30", ...WORD, title: "2026-EB1-0147 Raghunathan - Criteria map.docx", note: "Mapped judging, original contributions, scholarly articles and high salary to exhibits; held back critical role and flagged the unsigned Aalto letter and 2024 wage comparison.", document: true },
    { start: "14:40", end: "15:10", ...PHONE, title: "Consultation - Mateus Carvalho - prospective EB-1A client", note: "Discussed EB-1A and a possible parallel NIW with Mateus Carvalho; requested I-94, prior filings and salary evidence. No matter opened." },
    { start: "15:20", end: "16:38", ...WORD, title: "2026-EB1-0147 Raghunathan - Petition letter (draft).docx", note: "Revised original contributions around CALIBER adoption and the first-draft final merits section; noted the unsigned independent letter and current salary survey still needed before December 18 filing.", document: true },
];

/** The server matcher keys on a unique matter number in a title/document. No label-only assignments. */
export function vanguardMatch(w: Workspace, title: string) {
    const hits = w.projects.filter((p) => p.matterNumber && title.includes(p.matterNumber));
    return hits.length === 1 ? hits[0] : undefined;
}

export function vanguardWorkspace(day: string, logo: string): Workspace {
    const w = emptyWorkspace();
    const reviewed = vanguardTime(day, "17:30");
    const initials = world.timekeeper.name.split(/\s+/).map((part) => part[0]).join("");
    w.demo = { seed: VANGUARD_SEED, epoch: 1, stage: "day", day };
    w.profile = { name: world.timekeeper.name, title: world.timekeeper.title, timekeeper: initials, rate: world.timekeeper.rate };
    w.billing = { firm: { name: world.firm, address: world.address }, timekeeper: { name: world.timekeeper.name, title: world.timekeeper.title }, logo };
    Object.assign(w.preferences, { captureEnabled: true, captureTitles: true, captureDocuments: true, suggestMatters: false, importKiwiTime: false, importMeetings: false, crashReports: false, onboardedAt: new Date(reviewed).toISOString() });
    w.projects = world.matters.map((m) => ({ id: `vanguard-${m.key}`, name: m.name, matterNumber: m.number, client: m.client, color: "gold", hourlyRate: world.timekeeper.rate, archived: m.archived }));
    let n = 0;
    const add = (on: string, s: Sitting): void => {
        const p = vanguardMatch(w, s.title);
        const a: Activity = {
            id: `vanguard-${on}-${++n}`, app: s.app, ownerID: s.owner, title: s.title,
            startedAt: new Date(vanguardTime(on, s.start)).toISOString(), endedAt: new Date(vanguardTime(on, s.end)).toISOString(),
            endedBy: "switched", disposition: "pending", description: s.note,
            ...(p ? { matter: p.name, matterBy: "ai", projectID: p.id } : {}),
            ...(s.document ? { document: { name: s.title, path: s.app === OUTLOOK.app ? null : `/Vanguard/${p!.matterNumber}/${s.title}`, excerpt: s.note } } : {}),
        };
        w.activities.push(a);
        if (s.keep) {
            if (!p) throw new Error(`Unmatched Vanguard entry: ${s.title}`);
            const e = keepStretch(w, [a.id], { description: s.note, matter: p.name, projectID: p.id, billable: true, hours: billedHours(seconds(a), 0.1) }, reviewed);
            e.id = `vanguard-entry-${on}-${n}`;
        }
    };
    for (const [key, back, timekeeper, hours, activity, note] of world.capturedTime) {
        if (timekeeper !== world.timekeeper.key) continue;
        const matter = world.matters.find((m) => m.key === key)!;
        const minutes = 9 * 60 + Math.round(Number(hours) * 60);
        const end = `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
        add(vanguardWorkingDay(day, Number(back)), { start: "09:00", end, ...WORD, title: `${matter.number} ${matter.name} - ${activity}.docx`, note: String(note), document: true, keep: true });
    }
    for (const s of VANGUARD_TODAY) add(day, s);
    w.sync = { autoSync: true, targets: [{ product: "crm", serverURL: "https://vanguard-demo.invalid/api", deviceID: "vanguard-offline-device", deviceName: "Vanguard demo computer", accountEmail: world.login, lastSyncedAt: new Date(vanguardTime(day, "08:00")).toISOString(), lastError: null, deletedEntryIDs: [] }] };
    validate(w);
    return w;
}
