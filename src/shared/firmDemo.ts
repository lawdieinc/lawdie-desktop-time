/* A firm demo: an offline presentation workspace built from one file of facts, resources/demo/<key>/world.json
   (with the firm's logo.png beside it). Adding a firm is adding that folder and a `demo:<key>` script; nothing here
   names a firm. scripts/demo-firm.mjs launches it on a disposable data directory; src/main/firmDemo.ts stands in for
   the services that would reach a server. Pure, like the model. */
import { billedHours } from "./billingMode";
import { addRulebook, saveClientRule, type ClientRuleInput } from "./clientRulebooks";
import { emptyWorkspace, keepStretch, seconds, validate, type Activity, type Workspace } from "./model";

/** The applications a seeded sitting can be in, by the short name world.json uses. */
export const FIRM_DEMO_APPS = {
    outlook: { app: "Microsoft Outlook", owner: "com.microsoft.Outlook" },
    word: { app: "Microsoft Word", owner: "com.microsoft.Word" },
    acrobat: { app: "Adobe Acrobat", owner: "com.adobe.Acrobat.Pro" },
    phone: { app: "RingCentral", owner: "com.ringcentral.glip" },
} as const;

/** One stretch of the seeded day in firm wall time. `keep` makes it an entry already; `document` gives it a document
 *  (an e-mail has no path; a file sits under the world's `documents` folder, by matter number). */
export type FirmSitting = { start: string; end: string; app: keyof typeof FIRM_DEMO_APPS; title: string; note: string; keep?: boolean; document?: boolean };
export type FirmWorld = {
    key: string;
    firm: string;
    address: string[];
    /** The IANA zone of the firm's office: the seeded day and its times are the firm's, wherever the presenter is. */
    zone: string;
    login: string;
    /** The matter number the day is mostly about. */
    hero: string;
    /** Where the firm keeps client files, as a path shown on documents. */
    documents: string;
    timekeeper: { name: string; title: string; rate?: number };
    matters: { key: string; number: string; name: string; client: string; archived?: boolean }[];
    /** Kept entries on the working days before the seeded day: `back` working days ago, one document each. */
    history: { matter: string; back: number; hours: number; activity: string; note: string }[];
    /** The seeded day, captured without an entry typed. Notes name no dates, since the day follows the launch day. */
    today: FirmSitting[];
    /** Billing rules the firm's clients have given it, one rulebook a client, as they would be made on the Client
     *  rules page. The client is one of the matters' clients, so its invoices take its rules. */
    rulebooks?: { client: string; title?: string; effective?: string; rules: ClientRuleInput[] }[];
    /** What every invoice prints: payment terms ("Net 30") and where to pay, as lines. */
    invoice?: { terms?: string; remit?: string[] };
};

const KEY = /^[a-z0-9][a-z0-9-]*$/;
const SEED = "firm:";

/** The demo the launcher asked for, or null. Never on by default: only LAWDIE_FIRM_DEMO=<key> turns it on. */
export const firmDemoKey = (env: Record<string, string | undefined>): string | null => (env.LAWDIE_FIRM_DEMO && KEY.test(env.LAWDIE_FIRM_DEMO) ? env.LAWDIE_FIRM_DEMO : null);
/** The demo's disposable data directory under the checkout; the launcher makes it and the app refuses any other. */
export const firmDataDir = (key: string): string => `.demo-${key}`;
export const isFirmDemo = (w: Workspace): boolean => !!w.demo?.seed.startsWith(SEED);

/** A world file's JSON, checked enough that a bad file fails loudly at launch. */
export function parseFirmWorld(text: string): FirmWorld {
    const w = JSON.parse(text) as FirmWorld;
    const fail = (why: string): never => { throw new Error(`The firm demo's world.json is not usable: ${why}.`); };
    if (!w || typeof w.key !== "string" || !KEY.test(w.key)) fail("no key");
    for (const k of ["firm", "zone", "login", "hero", "documents"] as const) if (typeof w[k] !== "string" || !w[k]) fail(`no ${k}`);
    if (!Array.isArray(w.address) || !w.timekeeper?.name || !Array.isArray(w.matters) || !Array.isArray(w.history) || !Array.isArray(w.today)) fail("a section is missing");
    try { new Intl.DateTimeFormat("en", { timeZone: w.zone }); } catch { fail(`unknown zone ${w.zone}`); }
    if (new Set(w.matters.map((m) => m.number)).size !== w.matters.length) fail("two matters share a number");
    if (!w.matters.some((m) => m.number === w.hero)) fail("the hero matter is not among the matters");
    for (const h of w.history) if (!w.matters.some((m) => m.key === h.matter)) fail(`history names an unknown matter ${h.matter}`);
    for (const s of w.today) if (!FIRM_DEMO_APPS[s.app]) fail(`unknown app ${String(s.app)}`);
    for (const b of w.rulebooks ?? []) if (!b || !Array.isArray(b.rules) || !w.matters.some((m) => m.client === b.client)) fail(`a rulebook is for ${String(b?.client)}, which is no matter's client`);
    return w;
}

export function firmDay(world: FirmWorld, now: number): string {
    return new Intl.DateTimeFormat("en-CA", { timeZone: world.zone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

export function firmWorkingDay(day: string, back: number): string {
    const date = new Date(`${day}T12:00:00Z`);
    while (back) { date.setUTCDate(date.getUTCDate() - 1); if (date.getUTCDay() !== 0 && date.getUTCDay() !== 6) back--; }
    return date.toISOString().slice(0, 10);
}

/** The day the demo shows: the launch day in the firm's zone, or the Friday before when that is a weekend. */
export function firmSeedDay(world: FirmWorld, now: number): string {
    const day = firmDay(world, now);
    const weekday = new Date(`${day}T12:00:00Z`).getUTCDay();
    return weekday === 0 || weekday === 6 ? firmWorkingDay(day, 1) : day;
}

/** Firm wall time, including daylight saving; independent of the presenter's timezone. */
export function firmTime(world: FirmWorld, day: string, time: string): number {
    const utc = Date.parse(`${day}T${time}:00Z`);
    const offset = new Intl.DateTimeFormat("en", { timeZone: world.zone, timeZoneName: "longOffset" })
        .formatToParts(utc).find((p) => p.type === "timeZoneName")!.value.replace("GMT", "");
    return Date.parse(`${day}T${time}:00${offset || "Z"}`);
}

/** The server's matcher keys on one matter number in a title. A title naming none, or two, is left for the person. */
export function firmMatch(w: Workspace, title: string) {
    const hits = w.projects.filter((p) => p.matterNumber && title.includes(p.matterNumber));
    return hits.length === 1 ? hits[0] : undefined;
}

/** `folder` is where the demo's invoices and time sheets are saved; without one the app asks, as it does for a person. */
export function firmWorkspace(world: FirmWorld, day: string, logo: string, folder: string | null = null): Workspace {
    const w = emptyWorkspace();
    const reviewed = firmTime(world, day, "17:30");
    const rate = world.timekeeper.rate ?? 0;
    const initials = world.timekeeper.name.split(/\s+/).map((part) => part[0]).join("");
    w.demo = { seed: SEED + world.key, epoch: 1, stage: "day", day };
    w.profile = { name: world.timekeeper.name, title: world.timekeeper.title, timekeeper: initials, rate };
    w.billing = { firm: { name: world.firm, address: world.address }, timekeeper: { name: world.timekeeper.name, title: world.timekeeper.title }, logo, ...(folder ? { folder } : {}), ...(world.invoice?.terms ? { terms: world.invoice.terms } : {}), ...(world.invoice?.remit ? { remit: world.invoice.remit } : {}) };
    for (const b of world.rulebooks ?? []) {
        const key = addRulebook(w, { client: b.client, title: b.title, effective: b.effective });
        for (const r of b.rules) saveClientRule(w, key, r);
    }
    Object.assign(w.preferences, { captureEnabled: true, captureTitles: true, captureDocuments: true, suggestMatters: false, importKiwiTime: false, importMeetings: false, followDelegations: false, crashReports: false, onboardedAt: new Date(reviewed).toISOString() });
    w.projects = world.matters.map((m) => ({ id: `${world.key}-${m.key}`, name: m.name, matterNumber: m.number, client: m.client, color: "gold", hourlyRate: rate, archived: m.archived === true }));
    let n = 0;
    const add = (on: string, s: FirmSitting): void => {
        const p = firmMatch(w, s.title);
        const { app, owner } = FIRM_DEMO_APPS[s.app];
        const file = s.document && s.app !== "outlook";
        if (file && !p) throw new Error(`A document on no matter: ${s.title}`);
        const a: Activity = {
            id: `${world.key}-${on}-${++n}`, app, ownerID: owner, title: s.title,
            startedAt: new Date(firmTime(world, on, s.start)).toISOString(), endedAt: new Date(firmTime(world, on, s.end)).toISOString(),
            endedBy: "switched", disposition: "pending", description: s.note,
            ...(p ? { matter: p.name, matterBy: "ai", projectID: p.id } : {}),
            ...(s.document ? { document: { name: s.title, path: file ? `${world.documents}/${p!.matterNumber}/${s.title}` : null, excerpt: s.note } } : {}),
        };
        w.activities.push(a);
        if (s.keep) {
            if (!p) throw new Error(`A kept sitting on no matter: ${s.title}`);
            const e = keepStretch(w, [a.id], { description: s.note, matter: p.name, projectID: p.id, billable: true, hours: billedHours(seconds(a), 0.1) }, reviewed);
            e.id = `${world.key}-entry-${on}-${n}`;
        }
    };
    for (const h of world.history) {
        const matter = world.matters.find((m) => m.key === h.matter)!;
        const minutes = 9 * 60 + Math.round(h.hours * 60);
        const end = `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
        add(firmWorkingDay(day, h.back), { start: "09:00", end, app: "word", title: `${matter.number} ${matter.name} - ${h.activity}.docx`, note: h.note, document: true, keep: true });
    }
    for (const s of world.today) add(day, s);
    w.sync = { autoSync: true, targets: [{ product: "kiwi", serverURL: `https://${world.key}-demo.invalid/api`, deviceID: `${world.key}-offline-device`, deviceName: "Demo computer", accountEmail: world.login, lastSyncedAt: new Date(firmTime(world, day, "08:00")).toISOString(), lastError: null, deletedEntryIDs: [] }] };
    validate(w);
    return w;
}
