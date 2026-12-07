/* Offline presentation workspace for the Fragner Seifert Pace & Mintz demo. All people, clients and matters are invented. */
import world from "../../resources/demo/fragner/world.json";
import { billedHours } from "./billingMode";
import { emptyWorkspace, keepStretch, seconds, validate, type Activity, type Workspace } from "./model";

export const FRAGNER_SEED = "fragner-seifert";
export const FRAGNER_ZONE = "America/Los_Angeles";
export const fragnerEnabled = (env: Record<string, string | undefined>): boolean => env.LAWDIE_FRAGNER_DEMO === "1";

export function fragnerDay(now: number): string {
    return new Intl.DateTimeFormat("en-CA", { timeZone: FRAGNER_ZONE, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

/** The day the demo shows: the launch day in the firm's zone, or the Friday before when that is a weekend.
 *  The demo date is not fixed, so the seeded day follows the day the app is opened. */
export function fragnerSeedDay(now: number): string {
    const day = fragnerDay(now);
    const weekday = new Date(`${day}T12:00:00Z`).getUTCDay();
    return weekday === 0 || weekday === 6 ? fragnerWorkingDay(day, 1) : day;
}

/** Firm wall time, including daylight saving; independent of the presenter's timezone. */
export function fragnerTime(day: string, time: string): number {
    const utc = Date.parse(`${day}T${time}:00Z`);
    const offset = new Intl.DateTimeFormat("en", { timeZone: FRAGNER_ZONE, timeZoneName: "longOffset" })
        .formatToParts(utc).find((p) => p.type === "timeZoneName")!.value.replace("GMT", "");
    return Date.parse(`${day}T${time}:00${offset}`);
}

export function fragnerWorkingDay(day: string, back: number): string {
    const date = new Date(`${day}T12:00:00Z`);
    while (back) { date.setUTCDate(date.getUTCDate() - 1); if (date.getUTCDay() !== 0 && date.getUTCDay() !== 6) back--; }
    return date.toISOString().slice(0, 10);
}

const OUTLOOK = { app: "Microsoft Outlook", owner: "com.microsoft.Outlook" };
const WORD = { app: "Microsoft Word", owner: "com.microsoft.Word" };
const ACROBAT = { app: "Adobe Acrobat", owner: "com.adobe.Acrobat.Pro" };
const PHONE = { app: "RingCentral", owner: "com.ringcentral.glip" };

type Sitting = { start: string; end: string; app: string; owner: string; title: string; note: string; keep?: boolean; document?: boolean };
/** Jonathan Mercer's day, captured without an entry typed. Most of it is e-mail, as a transactional day is: comments in,
 *  a turn of the document, the draft back out. The Arts District purchase leads, with its loan, a joint venture, a retail
 *  lease and a ground lease around it. Notes name no dates, since the seeded day follows the launch day. */
export const FRAGNER_TODAY: readonly Sitting[] = [
    { start: "08:00", end: "08:14", ...OUTLOOK, title: "Inbox - Jonathan Mercer - Outlook", note: "Reviewed overnight e-mail and flagged items for response; choose the matter before keeping." },
    { start: "08:14", end: "08:40", ...OUTLOOK, title: "RE: 2231.004 Alder Creek / Arts District - Seller's comments to PSA", note: "Review e-mail from seller's counsel transmitting comments to purchase and sale agreement; note positions on due diligence period, deposit and seller's representations.", document: true, keep: true },
    { start: "08:44", end: "09:50", ...WORD, title: "2231.004 Alder Creek - Purchase and Sale Agreement v3 (seller comments).docx", note: "Revise purchase and sale agreement in response to seller's comments: 45-day due diligence period, deposit non-refundable after diligence, nine-month survival of representations subject to cap.", document: true },
    { start: "09:52", end: "10:16", ...OUTLOOK, title: "RE: 2231.004 Alder Creek / Arts District - Revised PSA and open points", note: "E-mail to seller's counsel transmitting revised purchase and sale agreement and explaining open points on the representation cap and closing prorations.", document: true },
    { start: "10:20", end: "10:44", ...OUTLOOK, title: "RE: 3107.002 Halcyon / Larchmont - Landlord's response to LOI", note: "Review landlord's response to letter of intent; e-mail to client regarding tenant improvement allowance, free rent and exclusive use.", document: true, keep: true },
    { start: "10:46", end: "11:10", ...OUTLOOK, title: "RE: 2231.006 Alder Creek - Lender's due diligence checklist", note: "Exchange e-mail with lender's counsel regarding closing checklist: entity documents, title commitment, survey and zoning report.", document: true },
    { start: "11:12", end: "11:40", ...OUTLOOK, title: "FW: 2231.004 Alder Creek - Preliminary title report and exception documents", note: "Review preliminary title report and exception documents forwarded by escrow; e-mail to client identifying easement and unrecorded lease exceptions for objection.", document: true },
    { start: "11:42", end: "12:10", ...PHONE, title: "2864.001 - Call with Priya Raman, counsel to Sunvale Capital", note: "Telephone conference with investor's counsel regarding promote hurdles and major decision rights under joint venture agreement.", keep: true },
    { start: "13:00", end: "13:36", ...OUTLOOK, title: "RE: 2864.001 Brightwater / Sunvale JV - Investor comments to LLC agreement", note: "Review investor's comments to operating agreement; e-mail to client summarizing changes to capital call remedies, removal for cause and buy-sell.", document: true },
    { start: "13:40", end: "14:30", ...WORD, title: "2864.001 Brightwater-Sunvale - LLC Agreement v4.docx", note: "Revise operating agreement: dilution remedy for failed capital calls, cause definition for manager removal, buy-sell lockout period.", document: true },
    { start: "14:32", end: "14:50", ...OUTLOOK, title: "RE: Vernon estoppels - two tenants outstanding", note: "E-mail from broker regarding two outstanding tenant estoppel certificates; the subject names no matter, so choose the matter before keeping." },
    { start: "14:52", end: "15:20", ...OUTLOOK, title: "RE: 2975.008 Ridgeline - Ground lease - Leasehold mortgagee protections", note: "E-mail to ground lessor's counsel regarding leasehold mortgagee protections: notice and cure rights, new lease on termination, no merger.", document: true },
    { start: "15:24", end: "15:50", ...ACROBAT, title: "2231.004 Alder Creek - ALTA survey.pdf - Adobe Acrobat", note: "Review ALTA survey against preliminary title report; note encroachment along alley and unplotted utility easement." },
    { start: "15:52", end: "16:30", ...OUTLOOK, title: "RE: 2231.004 Alder Creek / Arts District - Title and survey objections", note: "Draft and send title and survey objection notice to seller's counsel.", document: true },
    { start: "16:34", end: "17:00", ...OUTLOOK, title: "RE: 2231.006 Alder Creek - Loan agreement: comments to recourse carve-out guaranty", note: "Review lender's draft guaranty; e-mail to lender's counsel with comments limiting recourse carve-outs and environmental indemnity.", document: true },
    { start: "17:02", end: "17:24", ...OUTLOOK, title: "RE: 2231.004 Alder Creek - Escrow instructions and closing timeline", note: "E-mail to escrow officer and client regarding escrow instructions and timeline to closing.", document: true },
];

/** The server matcher keys on a unique matter number in a title/document. No label-only assignments. */
export function fragnerMatch(w: Workspace, title: string) {
    const hits = w.projects.filter((p) => p.matterNumber && title.includes(p.matterNumber));
    return hits.length === 1 ? hits[0] : undefined;
}

export function fragnerWorkspace(day: string, logo: string): Workspace {
    const w = emptyWorkspace();
    const reviewed = fragnerTime(day, "17:30");
    const initials = world.timekeeper.name.split(/\s+/).map((part) => part[0]).join("");
    w.demo = { seed: FRAGNER_SEED, epoch: 1, stage: "day", day };
    w.profile = { name: world.timekeeper.name, title: world.timekeeper.title, timekeeper: initials, rate: world.timekeeper.rate };
    w.billing = { firm: { name: world.firm, address: world.address }, timekeeper: { name: world.timekeeper.name, title: world.timekeeper.title }, logo };
    Object.assign(w.preferences, { captureEnabled: true, captureTitles: true, captureDocuments: true, suggestMatters: false, importKiwiTime: false, importMeetings: false, crashReports: false, onboardedAt: new Date(reviewed).toISOString() });
    w.projects = world.matters.map((m) => ({ id: `fragner-${m.key}`, name: m.name, matterNumber: m.number, client: m.client, color: "gold", hourlyRate: world.timekeeper.rate, archived: m.archived }));
    let n = 0;
    const add = (on: string, s: Sitting): void => {
        const p = fragnerMatch(w, s.title);
        const a: Activity = {
            id: `fragner-${on}-${++n}`, app: s.app, ownerID: s.owner, title: s.title,
            startedAt: new Date(fragnerTime(on, s.start)).toISOString(), endedAt: new Date(fragnerTime(on, s.end)).toISOString(),
            endedBy: "switched", disposition: "pending", description: s.note,
            ...(p ? { matter: p.name, matterBy: "ai", projectID: p.id } : {}),
            ...(s.document ? { document: { name: s.title, path: s.app === OUTLOOK.app ? null : `/FSPM/Clients/${p!.matterNumber}/${s.title}`, excerpt: s.note } } : {}),
        };
        w.activities.push(a);
        if (s.keep) {
            if (!p) throw new Error(`Unmatched Fragner entry: ${s.title}`);
            const e = keepStretch(w, [a.id], { description: s.note, matter: p.name, projectID: p.id, billable: true, hours: billedHours(seconds(a), 0.1) }, reviewed);
            e.id = `fragner-entry-${on}-${n}`;
        }
    };
    for (const [key, back, timekeeper, hours, activity, note] of world.capturedTime) {
        if (timekeeper !== world.timekeeper.key) continue;
        const matter = world.matters.find((m) => m.key === key)!;
        const minutes = 9 * 60 + Math.round(Number(hours) * 60);
        const end = `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
        add(fragnerWorkingDay(day, Number(back)), { start: "09:00", end, ...WORD, title: `${matter.number} ${matter.name} - ${activity}.docx`, note: String(note), document: true, keep: true });
    }
    for (const s of FRAGNER_TODAY) add(day, s);
    w.sync = { autoSync: true, targets: [{ product: "kiwi", serverURL: "https://fragner-demo.invalid/api", deviceID: "fragner-offline-device", deviceName: "Fragner demo computer", accountEmail: world.login, lastSyncedAt: new Date(fragnerTime(day, "08:00")).toISOString(), lastError: null, deletedEntryIDs: [] }] };
    validate(w);
    return w;
}
