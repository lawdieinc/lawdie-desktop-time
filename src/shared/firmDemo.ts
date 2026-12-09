/* A firm demo: an offline presentation workspace built from one file of facts, resources/demo/<key>/world.json
   (with the firm's logo.png beside it). Adding a firm is adding that folder and a `demo:<key>` script; nothing here
   names a firm. scripts/demo-firm.mjs launches it on a disposable data directory; src/main/firmDemo.ts stands in for
   the services that would reach a server. Pure, like the model. */
import { billedHours } from "./billingMode";
import { addRulebook, saveClientRule, type ClientRuleInput } from "./clientRulebooks";
import { ensureFeed } from "./feed";
import { emptyWorkspace, keepStretch, seconds, validate, type Activity, type Workspace } from "./model";

/** The applications a seeded sitting can be in, by the short name world.json uses. */
export const FIRM_DEMO_APPS = {
    outlook: { app: "Microsoft Outlook", owner: "com.microsoft.Outlook" },
    word: { app: "Microsoft Word", owner: "com.microsoft.Word" },
    excel: { app: "Microsoft Excel", owner: "com.microsoft.Excel" },
    acrobat: { app: "Adobe Acrobat", owner: "com.adobe.Acrobat.Pro" },
    phone: { app: "RingCentral", owner: "com.ringcentral.glip" },
    teams: { app: "Microsoft Teams", owner: "com.microsoft.teams2" },
    zoom: { app: "Zoom", owner: "us.zoom.xos" },
    /** A web page. Browsers are never captured: this is browser time as it comes in from the Lawdie extension. */
    browser: { app: "Google Chrome", owner: "import:browser" },
} as const;

/** One stretch of the seeded day in firm wall time. `keep` makes it an entry already; `document` gives it a document
 *  (an e-mail has no path; a file sits under the world's `documents` folder, by matter number). */
export type FirmSitting = {
    start: string; end: string; app: keyof typeof FIRM_DEMO_APPS; title: string; note: string; keep?: boolean; document?: boolean;
    /** The matter, by its key, when the title does not carry its number (a file named the firm's own way, a call). */
    matter?: string;
    /** The key of one of the world's `entries`: kept as part of that entry, with the other sittings that name it. */
    entry?: string;
    /** A file's folder inside its matter's folder ("03 Redlines"). */
    folder?: string;
    /** A web page's address (app "browser"). */
    url?: string;
};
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
    /** `folder` is the matter's folder under `documents`, when the firm does not file by matter number alone. */
    matters: { key: string; number: string; name: string; client: string; archived?: boolean; folder?: string }[];
    /** Kept entries on the working days before the seeded day: `back` working days ago, one document each. */
    history: { matter: string; back: number; hours: number; activity: string; note: string }[];
    /** The seeded day, captured without an entry typed. Notes name no dates, since the day follows the launch day. */
    today: FirmSitting[];
    /** Billing rules the firm's clients have given it, one rulebook a client, as they would be made on the Client
     *  rules page. The client is one of the matters' clients, so its invoices take its rules. */
    rulebooks?: { client: string; title?: string; effective?: string; rules: ClientRuleInput[] }[];
    /** What every invoice prints: payment terms ("Net 30") and where to pay, as lines. */
    invoice?: { terms?: string; remit?: string[] };
    /** The tag on every record this demo writes to a live system (Write to Clio), so it can be found and removed. */
    marker?: string;
    /** Kept entries of the seeded day made from several sittings: a sitting names one by `entry`, and the sittings
     *  that share it are kept together under its narrative, each one a source of the entry. */
    entries?: { key: string; narrative: string }[];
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
    for (const s of w.today) if (s.matter && !w.matters.some((m) => m.key === s.matter)) fail(`a sitting names an unknown matter ${s.matter}`);
    for (const s of w.today) if (s.app === "browser" && !/^https:\/\//.test(s.url ?? "")) fail(`a web page has no address: ${s.title}`);
    if (w.entries !== undefined && (!Array.isArray(w.entries) || w.entries.some((e) => !e || typeof e.key !== "string" || !e.key || typeof e.narrative !== "string" || !e.narrative.trim()) || new Set(w.entries.map((e) => e.key)).size !== w.entries.length)) fail("an entry has no key or narrative, or two share a key");
    for (const s of w.today) if (s.entry && !w.entries?.some((e) => e.key === s.entry)) fail(`a sitting names an unknown entry ${s.entry}`);
    for (const e of w.entries ?? []) if (!w.today.some((s) => s.entry === e.key)) fail(`the entry ${e.key} has no sitting`);
    if (w.marker !== undefined && (typeof w.marker !== "string" || !/^[a-z0-9][a-z0-9-]{2,39}$/.test(w.marker))) fail("the marker is not usable");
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

/** A seeded sitting's matter: the one it names by key, else the one whose number its title carries. */
export function firmSittingMatter(world: FirmWorld, w: Workspace, s: FirmSitting) {
    return s.matter ? w.projects.find((p) => p.id === `${world.key}-${s.matter}`) : firmMatch(w, s.title);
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
    // Sittings kept together as one of the world's entries, by its key.
    const grouped = new Map<string, Activity[]>();
    const add = (on: string, s: FirmSitting): void => {
        const p = firmSittingMatter(world, w, s);
        const { app, owner } = FIRM_DEMO_APPS[s.app];
        const file = s.document && s.app !== "outlook";
        if (file && !p) throw new Error(`A document on no matter: ${s.title}`);
        const folder = file ? [world.documents, world.matters.find((m) => `${world.key}-${m.key}` === p!.id)?.folder ?? p!.matterNumber, s.folder].filter(Boolean).join("/") : "";
        const a: Activity = {
            id: `${world.key}-${on}-${++n}`, app, ownerID: owner, title: s.title,
            startedAt: new Date(firmTime(world, on, s.start)).toISOString(), endedAt: new Date(firmTime(world, on, s.end)).toISOString(),
            endedBy: "switched", disposition: "pending", description: s.note,
            ...(p ? { matter: p.name, matterBy: "ai", projectID: p.id } : {}),
            ...(s.document ? { document: { name: s.title, path: file ? `${folder}/${s.title}` : null, excerpt: s.note } } : {}),
        };
        if (s.app === "browser") {
            // As the import makes it (importFeed in feed.ts): a receipt for the source, and the page's address.
            const feed = ensureFeed(w, `${world.key}-demo`);
            feed.workspaceID = `${world.key}-demo-workspace`;
            Object.assign(a, { origin: "browser", sourceKind: "browser", originRef: a.id, originAccount: feed.account, url: s.url, endedBy: "imported", summary: { text: s.note, source: "sample" } });
            feed.receipts[`browser:${a.id}`] = { activityID: a.id, endedAt: a.endedAt, disposition: "pending" };
        }
        w.activities.push(a);
        if (s.entry) {
            if (!p) throw new Error(`A kept sitting on no matter: ${s.title}`);
            grouped.set(s.entry, [...(grouped.get(s.entry) ?? []), a]);
        } else if (s.keep) {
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
    for (const { key, narrative } of world.entries ?? []) {
        const sittings = grouped.get(key)!;
        const p = w.projects.find((x) => x.id === sittings[0].projectID)!;
        if (sittings.some((a) => a.projectID !== p.id)) throw new Error(`The entry ${key} is on more than one matter.`);
        const e = keepStretch(w, sittings.map((a) => a.id), { description: narrative, matter: p.name, projectID: p.id, billable: true, hours: billedHours(sittings.reduce((sum, a) => sum + seconds(a), 0), 0.1) }, reviewed);
        e.id = `${world.key}-entry-${day}-${key}`;
    }
    w.sync = { autoSync: true, targets: [{ product: "kiwi", serverURL: `https://${world.key}-demo.invalid/api`, deviceID: `${world.key}-offline-device`, deviceName: "Demo computer", accountEmail: world.login, lastSyncedAt: new Date(firmTime(world, day, "08:00")).toISOString(), lastError: null, deletedEntryIDs: [] }] };
    validate(w);
    return w;
}
