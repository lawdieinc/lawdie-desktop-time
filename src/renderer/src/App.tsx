import { createPortal } from "react-dom";
import { createContext, memo, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { createSharer, type AppState } from "@shared/state";
import type { ActivityTrigger, SittingSummary } from "@shared/model";
import { defaultDelegationDescription, type DelegatedChain } from "@shared/delegations";
import { importedRemaining } from "@shared/feed";
import { IDLE_FLAG_SECONDS, MATTER_MAX, NOISE_SECONDS, existingMatter, isPersonal, ADMIN, descriptionOf, draftOf, keptMatch, sameDayEntry, endedText, idleSeconds, PERSONAL, SCREEN_TEXT_MAX, TEXT_SIZES, screenshotTime, STRETCH_GAP_MS, intervals, seconds as entrySeconds, secondsWithin, type Activity, type DraftSource, type Interval, type PrivateStretch, type ClientRulebook, type KeepInput, type Project, type Stretch, type TimeEntry, type Workspace } from "@shared/model";
import { captureHint, describeItem, foldBriefSittings, hasUsefulContext, inboxOf, knownMatters, lineSittings, matterStretch, sittingLine, sittingLines, toReview, type MatterGroup } from "@shared/matters";
import { SUMMARY_MIN_SECONDS } from "@shared/summaries";
import { MATTER_ORDERS, matterOrderOf, matterUse, orderMatters, type MatterOrder } from "@shared/matterOrder";
import { DESTINATION_LABELS, PRODUCTS, destinationLabel, pairHint, productsFor, type Destination, type Product } from "@shared/kiwi";
import { ago, clock, dayLabel, duration, spanLabel, timeBlock } from "@shared/format";
import { viewNow } from "@shared/demo";
import { applyFix, type Fix, type PlanLine } from "@shared/rules";
import { APPROVE_MESSAGES, approveCheck, approveSummary, billedHours, keepPreview, keepStart, singleOf, type ApproveVerdict } from "@shared/keep";
import { EditSheet, EntryRules, RulesCheck, SplitLines } from "./Rules";
import { NarrativeEntry, PrivateRow, SUGGESTED_TIP, flaggedTip, hasNarrative } from "./Narrative";
import { AddEntryForm, ImportedPanel, TypedEntries } from "./Imported";
import { ClientRulesView } from "./ClientRules";
import { Menu, TourStepContext } from "./Menu";
import { ApplyRulesMenu, BillingMenu, BillingSettings, EntryChanges, NEW_RULEBOOK, TotalsLine, inlineNarrative } from "./Billing";
import { rulebooksOf } from "@shared/invoice";
import { applyRules, linesByEntry, type AppliedBill, type AppliedLine } from "@shared/applyRules";
import { money as dollars, longDate, shortName } from "@shared/invoice";
import { firstOf, inDateRange, lastOf, monthOf, periodRange, prevMonth, type PeriodPreset } from "@shared/dateRange";
import wordmark from "../../../resources/brand/lawdie-wordmark.png";

import mark from "../../../resources/brand/lawdie-mark.png";
import { CopyButton, Empty, Heading, Icon, Panel, Setting, SittingsToggle, Toggle, useKept } from "./ui";
import { Tour, Welcome } from "./Onboarding";
import { WhatsNew } from "./WhatsNew";
import { ReportProblem } from "./Report";
import { ExpiringCallout, ExpiringSidebar, pendingDays, retentionLabel } from "./Retention";
import { LATEST_RELEASE, needsWhatsNew } from "@shared/releases";
import { TOUR_STEPS, isTutorialID, needsWelcome, stepAfter, tutorialStretch } from "@shared/onboarding";
import { fold, type SearchTarget } from "@shared/search";
import { SearchBar, reveal } from "./Search";
import { PrivateApps } from "./PrivateApps";
import { AddSitting, AddTimeSheet, HoursEdit, SittingTimes, TimeEdit, timesEditable } from "./Manual";
import { BILLING_MODES, billedHours as billed, billingModeOf, entryHours, hoursText, hoursWithin, hr, incrementOf, sumHours, type BillingMode } from "@shared/billingMode";

/* The window. Four screens (Time, Activity, Matters, Settings) and the Kiwi
   connection. Everything it shows is the main process's AppState; everything it does
   goes back over window.lawdie. */

type Route = "today" | "activity" | "matters" | "settings" | "rules";
/** A search result to open (Search.tsx): the screen shows it, then calls `onFocused` so it is shown once. `n` tells two picks of the same result apart. */
type Focus<R extends SearchTarget["route"]> = Extract<SearchTarget, { route: R }> & { n: number };
const ROUTES: { key: Route; label: string; icon: string; tip: string }[] = [
    { key: "today", label: "Time", icon: "▦", tip: "Show the day's time entries and the bill." },
    { key: "activity", label: "Activity", icon: "∿", tip: "Review captured activity and keep time." },
    { key: "matters", label: "Matters", icon: "§", tip: "See kept time and value for each matter." },
    { key: "settings", label: "Settings", icon: "⚙", tip: "Change capture, privacy and sync settings." },
];

export function App(): ReactNode {
    const [state, setState] = useState<AppState | null>(null);
    const [route, setRoute] = useState<Route>("today");
    const [updateLater, setUpdateLater] = useState(false);
    const [now, setNow] = useState(Date.now());
    // Each page is where it was left: how far down it was scrolled is remembered as it scrolls and put back on return.
    // The client rules page opens over Time, from the top; Back returns to the same place on Time.
    const page = useRef<HTMLDivElement>(null);
    const scrolls = useRef<Partial<Record<Route, number>>>({});
    const [rulesView, setRulesView] = useState<{ book: string | null; rule: string | null }>({ book: null, rule: null });
    // Toasts: a line saying what just happened (a move, a merge, an approval), gone on its own after a few seconds; a long report stays longer.
    const [toasts, setToasts] = useState<{ id: number; text: string }[]>([]);
    // The same function for the life of the window: it is a context value, and a new one each second (the clock
    // below) would draw every screen that says anything again each second.
    const notify = useCallback((text: string, ms = 6000): void => {
        const id = Date.now() + Math.random();
        setToasts((t) => [...t.slice(-2), { id, text }]);
        setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), ms);
    }, []);
    const openRules = (book: string | null, rule: string | null = null): void => {
        setRulesView({ book, rule });
        setRoute("rules");
    };
    useLayoutEffect(() => {
        if (!page.current) return;
        page.current.scrollTop = route === "rules" ? 0 : scrolls.current[route] ?? 0;
    }, [route]);
    // The welcome, once, on a workspace nobody has used (decided when the state first arrives, so finishing it never
    // brings it back); and the tutorial, a step index into TOUR_STEPS, which opens each step's screen itself.
    const [welcome, setWelcome] = useState(false);
    // What's new: once after an update (src/shared/releases.ts), or from Settings and the tray; dismissing marks it seen.
    const [whatsNew, setWhatsNew] = useState(false);
    const dismissWhatsNew = (): void => { setWhatsNew(false); void window.lawdie.setPreference("seenRelease", LATEST_RELEASE.id); };
    // Report a problem (Report.tsx): from the sidebar and the tray.
    const [reporting, setReporting] = useState(false);
    const closeReport = useCallback((): void => setReporting(false), []);
    const decided = useRef(false);
    const [tour, setTour] = useState<number | null>(null);
    const [keepOpen, setKeepOpen] = useState(false);
    // A search result being opened: the screen named takes it and clears it.
    const [focus, setFocus] = useState<(SearchTarget & { n: number }) | null>(null);
    const focused = useCallback((): void => setFocus(null), []);
    const openHit = (t: SearchTarget): void => {
        if (t.route === "rules") { setFocus(null); openRules(t.book, t.rule); return; }
        setFocus({ ...t, n: Date.now() });
        setRoute(t.route);
    };
    const focusOn = <R extends SearchTarget["route"]>(r: R): Focus<R> | null => (focus?.route === r ? focus as Focus<R> : null);
    const startTour = (): void => { setWelcome(false); setKeepOpen(false); setTour(0); };
    const endTour = (): void => { setTour(null); setKeepOpen(false); };
    // Each step opens its screen; the rules step opens the Client rules page (the New rulebook sheet when no client has rules yet).
    useEffect(() => {
        if (tour === null) return;
        const r = TOUR_STEPS[tour].route;
        if (r === "rules") openRules(state && rulebooksOf(state.workspace).length ? null : NEW_RULEBOOK); else setRoute(r);
    }, [tour]); // eslint-disable-line react-hooks/exhaustive-deps
    useEffect(() => { if (tour === null) return; const n = stepAfter(TOUR_STEPS, tour, keepOpen ? "keep-open" : "keep-closed"); if (n !== null) setTour(n); }, [keepOpen]); // eslint-disable-line react-hooks/exhaustive-deps
    const sample = useMemo(() => tutorialStretch(Date.now()), [tour === null]); // eslint-disable-line react-hooks/exhaustive-deps
    const tutorial = useMemo(() => (tour !== null ? { ...sample, onSheet: setKeepOpen } : null), [tour !== null, sample]); // eslint-disable-line react-hooks/exhaustive-deps

    useEffect(() => {
        // Parts of the workspace that did not change stay the objects the screens already have (createSharer).
        const share = createSharer();
        const take = (s: AppState): void => setState(share(s));
        void window.lawdie.getState().then(take);
        const offState = window.lawdie.onState(take);
        const offRoute = window.lawdie.onRoute((r) => {
            if (r === "welcome") setWelcome(true);
            else if (r === "whatsnew") setWhatsNew(true);
            else if (r === "report") setReporting(true);
            else if (r === "tutorial") startTour();
            else if (r === "rules" || ROUTES.some((x) => x.key === r)) setRoute(r as Route);
        });
        const tick = setInterval(() => setNow(Date.now()), 1000);
        return () => { offState(); offRoute(); clearInterval(tick); };
    }, []);
    useEffect(() => {
        if (!state || decided.current) return;
        decided.current = true;
        if (!state.loadFailed && tour === null && needsWelcome(state.workspace)) setWelcome(true);
        else if (!state.loadFailed && tour === null && needsWhatsNew(state.workspace)) setWhatsNew(true);
    }, [state]); // eslint-disable-line react-hooks/exhaustive-deps

    if (!state) return <div className="loading">Opening your workspace…</div>;
    const w = state.workspace;
    const finishWelcome = (takeTour: boolean): void => {
        void window.lawdie.setPreference("onboardedAt", new Date().toISOString());
        void window.lawdie.setPreference("seenRelease", LATEST_RELEASE.id); // a new person has nothing to catch up on
        setWelcome(false);
        if (takeTour) startTour();
    };
    const connected = w.sync !== null;
    const pending = toReview(w.activities) + (w.delegations?.list.filter((d) => d.status === "pending").length ?? 0); // no hook: this sits after the early return above

    return (
        <NoticeContext.Provider value={notify}>
        <TourStepContext.Provider value={tour !== null ? TOUR_STEPS[tour].id : null}>
        <div className="shell">
            <aside className="sidebar">
                <div className="brand">
                    <span className="marks"><img src={mark} alt="" className="brand-mark" draggable={false} /><img src={wordmark} alt="Lawdie" className="wordmark" draggable={false} /></span>
                    <h1 className="display">Time capture</h1>
                </div>
                <p className="eyebrow">Workspace</p>
                <nav data-tour="nav">
                    {ROUTES.map((r) => (
                        <button key={r.key} type="button" className={"nav" + (route === r.key || (route === "rules" && r.key === "today") ? " active" : "")} title={r.tip} onClick={() => setRoute(r.key)} aria-current={route === r.key ? "page" : undefined}>
                            <span className="nav-icon" aria-hidden="true">{r.icon}</span>
                            {r.label}
                            {r.key === "activity" && pending > 0 && <span className="badge">{pending}</span>}
                        </button>
                    ))}
                </nav>
                <div className="capture-card" data-tour="capture">
                    <div className="row"><span className={"dot" + (w.preferences.captureEnabled ? " on" : "")} /> <strong>{w.preferences.captureEnabled ? "Capture is on" : "Capture is paused"}</strong></div>
                    <p className="muted small">{connected ? `Kept time syncs to ${destinationLabel(w.sync?.targets.map((t) => t.product) ?? [])}.` : "Your time. On your machine."}</p>
                    {state.missing.screenRecording && <p className="danger small strong">Window titles are not being captured: macOS needs Screen Recording.</p>}
                    {state.missing.accessibility && <p className="danger small strong">On-screen text is not being read: macOS needs Accessibility.</p>}
                    {!state.loadFailed && <ExpiringSidebar w={w} now={now} onOpen={() => setRoute("activity")} />}
                    <button type="button" className="quiet" disabled={state.loadFailed} title={w.preferences.captureEnabled ? "Stop recording app activity until you start it again." : "Start recording app activity."} onClick={() => void window.lawdie.setCapture(!w.preferences.captureEnabled)}>
                        {w.preferences.captureEnabled ? "Pause capture" : "Enable capture"}
                    </button>
                    {state.updateReady && <button type="button" className="primary" onClick={() => void window.lawdie.installUpdate()}>Install update</button>}
                </div>
                <button type="button" className="link report-link" title="Tell Lawdie about a problem, with a picture of the window if you like." onClick={() => setReporting(true)}>Report a problem</button>
                <div className="account">
                    <span className="avatar">{w.profile ? w.profile.name[0] : "L"}</span>
                    <div><strong className="small">{w.profile ? `${w.profile.name} · ${w.profile.timekeeper}` : "Personal workspace"}</strong><p className="muted tiny">{w.sync?.targets[0]?.accountEmail ?? (connected ? `Synced to ${destinationLabel(w.sync?.targets.map((t) => t.product) ?? [])}` : "Local • No account needed")}</p></div>
                </div>
            </aside>
            <main className="content">
                <header className="topbar">
                    <span className="crumbs"><span className="muted">Workspace</span><span className="muted">›</span><span>{route === "rules" ? "Time › Client rules" : ROUTES.find((r) => r.key === route)?.label}</span></span>
                    {!state.loadFailed && <SearchBar w={w} onOpen={openHit} />}
                    <span className="grow" />
                    <span className={"muted" + (w.sync?.targets.some((t) => t.lastError) ? " danger" : "")} title={w.sync?.targets.find((t) => t.lastError)?.lastError ?? undefined}>{statusLine(state, now)}</span>
                    <span className="divider" />
                    <span className="muted">{new Date(viewNow(w, now)).toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" })}</span>
                </header>
                <div className="page" ref={page} onScroll={(e) => { if (e.target === e.currentTarget) scrolls.current[route] = e.currentTarget.scrollTop; }}>
                    {state.error && <Banner tone="danger" onClose={() => void window.lawdie.dismissMessage()}>{state.error}</Banner>}
                    {state.notice && <Banner onClose={() => void window.lawdie.dismissMessage()}>{state.notice}</Banner>}
                    {state.missing.screenRecording && (
                        <PermissionCallout pane="screen" title={w.preferences.captureScreenshots && !w.preferences.captureTitles ? "Screenshots are not being taken" : w.preferences.captureScreenshots ? "Window titles and screenshots are not being captured" : "Window titles are not being captured"} what={w.preferences.captureTitles ? "macOS is not allowing Screen Recording for this version of Lawdie Time Capture, so your activity has app names only, without the document and email names that tell which matter it was. This often happens after an update." : "macOS is not allowing Screen Recording for this version of Lawdie Time Capture, so no screenshots are being taken. This often happens after an update."} />
                    )}
                    {state.missing.accessibility && (
                        <PermissionCallout pane="accessibility" title="On-screen text is not being read" what="macOS is not allowing Accessibility for this version of Lawdie Time Capture, so text from the window in front is not read and matters are harder to name. This often happens after an update." />
                    )}
                    {state.updateReady && !updateLater && (
                        <section className="callout" role="status">
                            <div className="grow">
                                <p className="callout-title">Version {state.updateReady} is ready to install</p>
                                <p className="muted">You are on {state.appVersion}. Installing restarts the app in a few seconds; nothing you captured is lost.{state.platform === "darwin" ? " If macOS then asks again for Screen Recording or Accessibility, allow it; this window will say so if anything is missing." : ""}</p>
                            </div>
                            <button type="button" className="quiet" onClick={() => setUpdateLater(true)}>Later</button>
                            <button type="button" className="primary" onClick={() => void window.lawdie.installUpdate()}>Install now</button>
                        </section>
                    )}
                    {state.loadFailed ? (
                        <Panel><Empty title="Your workspace needs attention" detail="Time Capture could not read the workspace. The original file is preserved." /></Panel>
                    ) : route === "today" ? <Today w={w} now={viewNow(w, now)} onRules={openRules} tutorial={tour !== null} focus={focusOn("today")} onFocused={focused} /> : route === "rules" ? <ClientRulesView w={w} bookKey={rulesView.book} focusRule={rulesView.rule} day={dayKey(viewNow(w, now))} onBack={() => setRoute("today")} /> : route === "activity" ? <ActivityView w={w} state={state} today={dayKey(viewNow(w, now))} tutorial={tutorial} focus={focusOn("activity")} onFocused={focused} /> : route === "matters" ? <MattersView w={w} now={now} onReview={() => setRoute("activity")} focus={focusOn("matters")} onFocused={focused} /> : <Settings state={state} now={now} onRules={openRules} onTour={startTour} onWelcome={() => setWelcome(true)} onWhatsNew={() => setWhatsNew(true)} />}
                </div>
            </main>
            {toasts.length > 0 && (
                <div className="toasts" role="status" aria-live="polite">
                    {toasts.map((t) => <div key={t.id} className="toast">{t.text}</div>)}
                </div>
            )}
            {welcome && <Welcome state={state} onDone={finishWelcome} />}
            {!welcome && tour !== null && <Tour step={tour} onStep={setTour} onEnd={endTour} />}
            {whatsNew && !welcome && tour === null && <WhatsNew onDismiss={dismissWhatsNew} onOpen={setRoute} />}
            {reporting && <ReportProblem screen={route} onClose={closeReport} onSent={() => { setReporting(false); notify("Thanks. Your report was sent, and we will look into it."); }} />}
        </div>
        </TourStepContext.Provider>
        </NoticeContext.Provider>
    );
}

/** `notify(text)`: a toast from anywhere in the window, for six seconds or the `ms` given. */
type Notify = (text: string, ms?: number) => void;
const NoticeContext = createContext<Notify>(() => undefined);
const useNotify = (): Notify => useContext(NoticeContext);

function statusLine(state: AppState, now: number): string {
    const sync = state.workspace.sync;
    if (!sync) return "Saved on this computer";
    const product = destinationLabel(sync.targets.map((t) => t.product));
    if (state.syncing) return `Syncing to ${product}…`;
    const failed = sync.targets.find((t) => t.lastError);
    // One item set aside while the rest went through (src/shared/syncPlan.ts) is not a failed sync.
    if (failed?.lastError!.startsWith("Everything synced except")) return `Synced to ${PRODUCTS[failed.product].label}, except one item · see Settings`;
    if (failed) return `${PRODUCTS[failed.product].label} sync failed · ${failed.lastError!.slice(0, 60)}`;
    const times = sync.targets.map((t) => t.lastSyncedAt);
    if (times.some((t) => !t)) return `Connected to ${product} · not synced yet`;
    return `Synced to ${product} · ${ago(times.sort()[0]!, now)}`;
}

// ---------------------------------------------------------------------------

type RangeKey = "today" | "week" | "month" | "all" | "custom";
const RANGES: { key: RangeKey; label: string }[] = [
    { key: "today", label: "Today" }, { key: "week", label: "This week" }, { key: "month", label: "This month" }, { key: "all", label: "All time" }, { key: "custom", label: "Custom" },
];
const dayKey = (t: number): string => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
const dayStartOf = (t: number): number => { const d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime(); };
/** The next local midnight after a day's start: 23 or 25 hours on, the days the clocks change. */
const dayEndOf = (dayStart: number): number => { const d = new Date(dayStart); d.setDate(d.getDate() + 1); return d.getTime(); };
/** [start, end) for a range, in local time. Custom takes YYYY-MM-DD from and to, inclusive. */
function rangeBounds(key: RangeKey, now: number, from: string, to: string): { start: number; end: number; label: string } {
    const today = dayStartOf(now);
    if (key === "today") return { start: today, end: dayEndOf(today), label: new Date(now).toLocaleDateString([], { weekday: "long", month: "long", day: "numeric" }) };
    if (key === "week") { const d = new Date(today); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return { start: d.getTime(), end: dayEndOf(today), label: `Week of ${d.toLocaleDateString([], { month: "long", day: "numeric" })}` }; }
    if (key === "month") { const d = new Date(today); d.setDate(1); return { start: d.getTime(), end: dayEndOf(today), label: d.toLocaleDateString([], { month: "long", year: "numeric" }) }; }
    if (key === "all") return { start: 0, end: dayEndOf(today), label: "All time" };
    const f = from ? new Date(`${from}T00:00:00`).getTime() : today, t = to ? dayEndOf(new Date(`${to}T00:00:00`).getTime()) : dayEndOf(today);
    if (t <= dayEndOf(f)) return { start: f, end: dayEndOf(f), label: new Date(f).toLocaleDateString([], { weekday: "long", month: "long", day: "numeric", year: "numeric" }) };
    return { start: f, end: Math.max(t, dayEndOf(f)), label: `${new Date(f).toLocaleDateString([], { month: "short", day: "numeric" })} – ${new Date(t - 1).toLocaleDateString([], { month: "short", day: "numeric" })}` };
}

function Today({ w, now, onRules, tutorial = false, focus = null, onFocused = () => undefined }: { w: Workspace; now: number; onRules: (book: string | null, rule?: string | null) => void; tutorial?: boolean; focus?: Focus<"today"> | null; onFocused?: () => void }): ReactNode {
    const [range, setRange] = useKept<RangeKey>("time.range", "today");
    const [from, setFrom] = useKept("time.from", dayKey(now - 6 * 86_400_000));
    const [to, setTo] = useKept("time.to", dayKey(now));
    // A kept entry found by search: its day, then the entry itself.
    useEffect(() => {
        if (!focus) return;
        if (focus.day === dayKey(now)) setRange("today"); else { setRange("custom"); setFrom(focus.day); setTo(focus.day); }
        onFocused();
        reveal(focus.entry);
    }, [focus?.n]); // eslint-disable-line react-hooks/exhaustive-deps
    const { start, end, label } = rangeBounds(range, now, from, to);
    const entries = w.entries.filter((e) => Date.parse(e.startedAt) < end && Date.parse(e.endedAt) > start).sort((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt));
    const tracked = sumHours(entries, start, end);
    // Billable time is what goes on the bill: kept entries, not a suggestion or a flag still waiting for Rosa.
    const onBill = (e: TimeEntry): boolean => e.billable && (!e.status || e.status === "draft");
    const billable = sumHours(entries.filter(onBill), start, end);
    const pending = toReview(w.activities) + (w.delegations?.list.filter((d) => d.status === "pending").length ?? 0);
    const waiting = entries.filter((e) => e.status === "suggested" || e.status === "flagged").length;
    // Grouped by day, oldest first; a day's figure is only what fell inside the range.
    const days = new Map<string, TimeEntry[]>();
    for (const e of entries) { const k = dayKey(Date.parse(e.startedAt)); if (!days.has(k)) days.set(k, []); days.get(k)!.push(e); }
    const byProject = new Map<string, number>();
    for (const e of entries.filter(onBill)) { const name = w.projects.find((p) => p.id === e.projectID)?.name ?? "No project"; byProject.set(name, (byProject.get(name) ?? 0) + hoursWithin(e, start, end)); }
    const projects = [...byProject.entries()].sort((a, b) => b[1] - a[1]);
    const privates = (w.privateStretches ?? []).filter((x) => Date.parse(x.startedAt) < end && Date.parse(x.endedAt) > start);
    const privatesOf = (k: string): PrivateStretch[] => privates.filter((x) => dayKey(Date.parse(x.startedAt)) === k);
    const [pdfProblem, setPdfProblem] = useState<string | null>(null);
    const [adding, setAdding] = useState(false);
    // Simple entries typed on this page (Add entry) for the days in range; imported rows have their own panel.
    const typedHere = (w.imported ?? []).filter((r) => r.origin === "manual" && (() => { const t = new Date(`${r.date}T12:00:00`).getTime(); return t >= start && t < end; })());
    const imported = (w.imported ?? []).filter((r) => r.origin !== "manual");
    // The bill: the day on screen under the client's rules applied (or generic), from the one function the PDFs and the
    // DOCX print from too. Entry rows show their own lines from it whatever the range.
    const day = dayKey(now);
    const mode = w.billingClient ?? "generic";
    const dayBill = useMemo(() => applyRules(w, day, mode), [w, day, mode]);
    const allBill = useMemo(() => applyRules(w, null, mode), [w, mode]);
    const lines = useMemo(() => (dayBill.book ? linesByEntry(allBill) : null), [allBill, dayBill.book]);
    return (
        <>
            <Heading title={label} />
            <div className="row between wrap">
                <div className="segmented" role="tablist" aria-label="Range">
                    {RANGES.map((r) => <button key={r.key} type="button" role="tab" aria-selected={range === r.key} className={range === r.key ? "active" : ""} title={`Show ${r.label.toLowerCase()}.`} onClick={() => setRange(r.key)}>{r.label}</button>)}
                </div>
                {range === "custom" && (
                    <span className="row gap small">
                        <input type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} aria-label="From" title="First day to show." />
                        <span className="muted">to</span>
                        <input type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} aria-label="To" title="Last day to show." />
                    </span>
                )}
                <span className="grow" />
                <span className="row gap">
                    <span data-tour="client-rules"><ApplyRulesMenu w={w} onRules={onRules} /></span>
                    <span data-tour="entries-menu">
                    <Menu label="Entries" tip="Add a simple entry, or bring in entries typed in another time system." tourStep="import">
                        <button type="button" role="menuitem" title="Type a short note and its hours, such as .9 call w/ client. It shows as typed until you expand it into a narrative." onClick={() => setAdding(true)}>Add entry</button>
                        <button type="button" role="menuitem" title="Import entries typed into iTimeKeep or another time system (.csv or .xlsx). Each one is matched to the work Time Capture saw." onClick={() => void window.lawdie.importEntries()}>Import entries</button>
                    </Menu>
                    </span>
                    {(w.invoice || w.billing) ? <span data-tour="billing-menu"><BillingMenu w={w} bill={dayBill} day={day} onProblem={setPdfProblem} /></span>
                        : tutorial && <span data-tour="billing-menu"><button type="button" className="quiet menu-button" disabled title="Appears once the firm is set up in Settings → Billing: an invoice or a time sheet for one matter over a period.">Billing <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true"><path d="M2 3.5l3 3 3-3" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" /></svg></button></span>}
                </span>
            </div>
            {range === "today" && (w.invoice || w.billing) && <TotalsLine bill={dayBill} onRules={onRules} />}
            {pdfProblem && <p className="danger small">{pdfProblem}</p>}
            <div className="metrics">
                <Metric label={range === "today" ? "Tracked today" : "Tracked"} value={cardTime(tracked)} detail={`${entries.length} ${entries.length === 1 ? "entry" : "entries"}`} />
                <Metric label="Billable time" value={cardTime(billable)} detail={`${tracked ? `${Math.round((billable / tracked) * 100)}% of tracked` : "No time kept yet"}${range === "today" && w.invoice && dayBill.lines.length ? ` · ${dayBill.totals.billedHours.toFixed(1)} h billed` : ""}`} />
                <Metric label="To review" value={String(pending + waiting)} detail={waiting ? `${waiting} ${waiting === 1 ? "entry" : "entries"} to confirm${pending ? `, ${pending} from desktop work` : ""}` : "Matters and stretches of desktop work"} />
            </div>
            {projects.length > 1 && (
                <Panel>
                    <div className="row between"><strong>Billable, by project</strong><span className="eyebrow">{label}</span></div>
                    {projects.map(([name, secs]) => (
                        <div className="row between small" key={name} style={{ padding: "8px 0" }}><span>{name}</span><span className="mono">{hr(Math.round(secs * 100) / 100)}</span></div>
                    ))}
                </Panel>
            )}
            {imported.length > 0 && <ImportedPanel w={w} />}
            <Panel tour="entries">
                <div className="row between">
                    <strong>{range === "today" ? "Your day, in focus" : "Entries"}</strong>
                    <span className="row gap">
                        <span className="eyebrow">{label}</span>
                        <button type="button" className="quiet" disabled={entries.length === 0} title="Project, date, hours and description of each kept entry shown here" onClick={() => void window.lawdie.exportCsv(entries.map((e) => e.id), `Lawdie time ${dayKey(start || Date.parse(entries[0]?.startedAt ?? new Date(now).toISOString()))} to ${dayKey(end - 1)}.csv`)}>Export CSV</button>
                    </span>
                </div>
                {adding && <AddEntryForm w={w} day={dayKey(now)} onClose={() => setAdding(false)} />}
                <TypedEntries w={w} rows={typedHere} />
                {entries.length === 0 ? (typedHere.length || adding ? null :
                    <Empty title={range === "today" ? "A fresh start" : "Nothing in this range"} detail="Enable capture, work in another app, then keep what matters from the Activity inbox. Your time will take shape here." />
                ) : [...days.entries()].map(([k, list]) => (
                    <div key={k}>
                        {range !== "today" && (
                            <DayHead at={list[0].startedAt} now={new Date(now)} total={`${hr(sumHours(list, start, end))} · billable ${hr(sumHours(list.filter(onBill), start, end))}`} />
                        )}
                        {matterGroups(w, list).map((g) => (
                            <section className="entry-group" key={g.key}>
                                <GroupHead title={groupTitle(g)}
                                    tip={g.admin ? ADMIN_GROUP_TIP : g.project ? (g.project.client ? `Billed to ${g.project.client.replace(/\.?$/, ".")}` : "No client is set for this matter.") : "Time Lawdie could not put on a matter. It is not billed until it has one."}
                                    total={hr(sumHours(g.entries, start, end))}
                                    totalTip={g.admin ? "Never billed." : g.project ? billedTip(allBill, g.entries) : "Not billed until it has a matter."} project={g.project} />
                                {g.entries.map((e) => <EntryRow key={e.id} entry={e} w={w} lines={lines?.get(e.id)} book={dayBill.book} onRules={onRules} />)}
                            </section>
                        ))}
                        {privatesOf(k).length > 0 && (
                            <section className="entry-group">
                                <GroupHead title="Personal" tip="Personal time stays on this Mac. It is never billed or synced."
                                    total={duration(privatesOf(k).reduce((s, x) => s + (Date.parse(x.endedAt) - Date.parse(x.startedAt)) / 1000, 0))} totalTip="Not billed." />
                                {[...privatesOf(k)].sort((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt)).map((x) => <PrivateRow key={x.key} item={x} />)}
                            </section>
                        )}
                    </div>
                ))}
            </Panel>
        </>
    );
}

function EntryRow({ entry, w, lines, book = null, onRules = () => undefined }: { entry: TimeEntry; w: Workspace; lines?: AppliedLine[]; book?: ClientRulebook | null; onRules?: (book: string | null, rule?: string | null) => void }): ReactNode {
    const [editing, setEditing] = useState(false);
    const [draft, setDraft] = useState<string | null>(null);
    const narrative = hasNarrative(entry);
    const inline = narrative && entry.status !== "flagged";
    // The matter is the group's title and the time sits in the minutes' tooltip; only a matter rulebook's check stays here.
    // A sent-back entry shows the client's words under it; a flag with no matter says so in its tooltip instead.
    const sentBack = entry.status === "flagged" && entry.projectID && /^Sent back by/.test(entry.why ?? "");
    const meta = <><EntryRules w={w} entry={entry} />{sentBack && <p className="sent-back" title={entry.why}>{entry.why}</p>}</>;
    // Under a client's rules: the narrative as the rules write it, and each change with its rule chip.
    const changes = book && lines ? <EntryChanges lines={lines} book={book} w={w} onRules={onRules} /> : null;
    return (
        <div data-search-id={entry.id} className={"entry" + (narrative ? " with-why" : "") + (entry.status === "flagged" ? " flagged" : entry.status === "suggested" ? " suggested" : "")}>
            <span className="bar" />
            <div className="grow">
                {narrative ? <NarrativeEntry entry={entry} w={w} draft={draft} setDraft={setDraft} onDetails={() => setEditing(true)} meta={meta} override={inlineNarrative(lines, book)} after={changes} />
                    : <><div className="small strong">{entry.description} <AiTag source={entry.drafted} status={entry.status} />{entry.admin ? <span className="quiet-tag" title="Internal and admin time. It stays in your log and is never billed, exported or synced.">Non-billable admin</span> : entry.billable === false && <span className="quiet-tag" title="Kept with the day's time. It is not billed to the client.">Not billable</span>}</div>{meta}{changes}</>}
                <Shots names={entry.screenshots} />
            </div>
            {entry.status === "suggested" && <button type="button" className="fix" title={SUGGESTED_TIP} onClick={() => void window.lawdie.editEntry(entry.id, { confirm: true })}>Confirm</button>}
            {entry.status === "flagged" && <button type="button" className="fix" title={flaggedTip(entry)} onClick={() => setEditing(true)}>{entry.projectID ? "Fix and confirm" : "Assign and edit"}</button>}
            <HoursEdit hours={entryHours(entry)} title={`${timeBlock(entry)}.`} onSave={(h) => { if (h !== null) void window.lawdie.editEntry(entry.id, { hours: h }); }} />
            {/* Under a client's rules the narrative as billed, each line of a split entry on its own line; else the entry as kept. */}
            {/* Non-billable admin has no Copy: it is never pasted into a time system. */}
            {!entry.admin && <CopyButton icon className="quiet icon-btn" text={lines?.length ? lines.map((l) => l.narrative).join("\n") : entry.description} what="this entry's narrative" />}
            <button type="button" className="quiet icon-btn edit" disabled={draft !== null} aria-label="Edit" title={inline ? "Edit this narrative here, in the row." : "Edit: change this entry's narrative, matter, hours, codes or rate."} onClick={() => (inline ? setDraft(entry.description) : setEditing(true))}><Icon name="edit" /></button>
            <button type="button" className="quiet icon-btn delete" aria-label="Delete entry" title="Delete this entry; its activity goes back to review." onClick={() => { if (confirm(`Delete “${entry.description}”?`)) void window.lawdie.deleteEntry(entry.id); }}><Icon name="trash" /></button>
            {editing && <EditSheet w={w} entry={entry} onClose={() => setEditing(false)} />}
        </div>
    );
}

/** A day's entries by matter, in the list's order: each matter in the order its earliest entry appears, then
 *  "No matter yet". Inside a group the entries keep their order. */
function matterGroups(w: Workspace, list: readonly TimeEntry[]): EntryGroup[] {
    const groups = new Map<string, EntryGroup>();
    for (const e of list) {
        const project = w.projects.find((p) => p.id === e.projectID) ?? null;
        const key = project?.id ?? (e.admin ? "admin" : "none");
        if (!groups.has(key)) groups.set(key, { key, project, admin: key === "admin", entries: [] });
        groups.get(key)!.entries.push(e);
    }
    // Matters first, then time on no matter, then non-billable admin.
    const rank = (g: EntryGroup): number => (g.project ? 0 : g.admin ? 2 : 1);
    return [...groups.values()].sort((a, b) => rank(a) - rank(b));
}
type EntryGroup = { key: string; project: Project | null; /** Non-billable admin: its own heading, never billed. */ admin: boolean; entries: TimeEntry[] };
/** A group's heading: the matter, "No matter yet", or "Non-billable admin". */
const groupTitle = (g: EntryGroup): string => g.project?.name ?? (g.admin ? ADMIN : "No matter yet");
const ADMIN_GROUP_TIP = "Internal and admin time. It stays in your log and is never billed, exported or synced.";

/** A list by the day each item started, days and items in the list's order (the Activity tabs, like the Time page). */
function byDay<T>(list: readonly T[], startedAt: (item: T) => string): [string, T[]][] {
    const days = new Map<string, T[]>();
    for (const x of list) { const k = dayKey(Date.parse(startedAt(x))); if (!days.has(k)) days.set(k, []); days.get(k)!.push(x); }
    return [...days.entries()];
}

/** The date break over a day's rows, the same on the Time page, every Activity tab and a matter's page: the day, and what it adds up to. */
function DayHead({ at, now, total }: { at: string; now?: Date; total: string }): ReactNode {
    return (
        <div className="row between day-head">
            <span className="day-label">{dayLabel(at, now)}</span>
            <span className="muted small mono">{total}</span>
        </div>
    );
}

/** "4.4 h billed under Northlake rules": the group's billed hours in the bill on screen (no-charge lines left out). */
function billedTip(bill: AppliedBill, entries: readonly TimeEntry[]): string {
    const ids = new Set(entries.map((e) => e.id));
    const hours = bill.lines.filter((l) => ids.has(l.entryId) && !l.noCharge).reduce((n, l) => n + l.hours, 0);
    return `${hoursText(hours)} h billed ${bill.book ? `under ${shortName(bill.book)} rules` : "at standard rates"}.`;
}

/** A matter's title over its entries, with the group's time on the right. */
function GroupHead({ title, tip, total, totalTip, project }: { title: string; tip: string; total: string; totalTip: string; project?: Project | null }): ReactNode {
    return (
        <div className="group-head">
            <span className="group-title" title={tip}>{title}</span>
            {project && <span className="copy-pair">
                {project.matterNumber && <><span className="matter-number" title="The matter's number, set on its page.">No. {project.matterNumber}</span><CopyButton className="link" text={project.matterNumber} what="the matter number" /></>}
                <CopyButton className="link" text={project.name} what="the matter's name" label={project.matterNumber ? "Copy name" : "Copy"} />
            </span>}
            <span className="group-total mono" title={totalTip}>{total}</span>
        </div>
    );
}

// ---------------------------------------------------------------------------

const SORTS = { oldest: "Oldest first", newest: "Newest first", longest: "Longest first", name: "Name A–Z" } as const;
type SortBy = keyof typeof SORTS;

/** A list in the order picked: chronologically (oldest or newest first), by time, or by name. */
function sortBy<T>(items: readonly T[], by: SortBy, key: (item: T) => { at: string; seconds: number; name: string }): T[] {
    return [...items].sort((x, y) => {
        const a = key(x), b = key(y);
        if (by === "longest") return b.seconds - a.seconds;
        if (by === "name") return a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
        return by === "oldest" ? Date.parse(a.at) - Date.parse(b.at) : Date.parse(b.at) - Date.parse(a.at);
    });
}

/** The tutorial's sample stretch (src/shared/onboarding.ts) while it runs: a row in To review that opens the real Keep sheet and saves nothing. */
type Tutorial = { stretch: Stretch; sittings: Activity[]; onSheet: (open: boolean) => void };

/** How many rows of a list the Activity screen draws at first, and how many more each "Show more" adds. */
const PAGE_ROWS = 50;

/** Drawn again only when what it is given changes, never for the window's once-a-second clock: with thousands of rows that was the window's whole time (2026-11-15). */
const ActivityView = memo(ActivityScreen);

function ActivityScreen({ w, state, today, tutorial = null, focus = null, onFocused = () => undefined }: { w: Workspace; state: AppState; today: string; tutorial?: Tutorial | null; focus?: Focus<"activity"> | null; onFocused?: () => void }): ReactNode {
    const [filter, setFilter] = useKept<"pending" | "delegated" | "kept" | "dismissed" | "all">("activity.filter", "pending");
    const [period, setPeriod] = useKept<PeriodPreset>("activity.period", "all");
    const [from, setFrom] = useKept("activity.from", () => firstOf(prevMonth(monthOf(today))));
    const [to, setTo] = useKept("activity.to", () => lastOf(prevMonth(monthOf(today))));
    const dateRange = useMemo(() => periodRange(period, today, { from, to }), [period, today, from, to]);
    const [sort, setSort] = useKept<SortBy>("activity.sort", "oldest");
    // A list is drawn a page at a time; changing the tab or the order starts again at the first page.
    const [shown, setShown] = useKept("activity.shown", PAGE_ROWS);
    const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
    const setPeriodAndReset = (next: PeriodPreset): void => { setPeriod(next); setShown(PAGE_ROWS); setTicked(new Set()); };
    const more = { onMore: () => setShown((n) => n + PAGE_ROWS), onAll: () => setShown(Number.MAX_SAFE_INTEGER) };
    const [reviewing, setReviewing] = useState<{ stretch: Stretch; matter: string | null; description: string } | null>(null);
    const [addingTime, setAddingTime] = useState(false);
    const notify = useNotify();
    // The sample's sheet: the tutorial follows it opening and closing; ending the tutorial closes it.
    const sampleOpen = !!reviewing && isTutorialID(reviewing.stretch.id);
    useEffect(() => { tutorial?.onSheet(sampleOpen); }, [sampleOpen]); // eslint-disable-line react-hooks/exhaustive-deps
    useEffect(() => { if (!tutorial && sampleOpen) setReviewing(null); }, [tutorial, sampleOpen]);
    // The tutorial's sample is a row in To review, whatever tab was left open.
    useEffect(() => { if (tutorial) setFilter("pending"); }, [!!tutorial]); // eslint-disable-line react-hooks/exhaustive-deps
    const tourStep = useContext(TourStepContext);
    const keepSample = async (): Promise<boolean> => { notify("That was the tutorial's sample: nothing was saved. A real stretch becomes an entry on the Time screen."); return true; };
    const [open, setOpen] = useKept<Record<string, boolean>>("activity.open", {});
    const toggle = (id: string): void => setOpen((o) => ({ ...o, [id]: !o[id] }));
    const { groups, stretches, short, suppressed, personal } = useMemo(() => inboxOf(w.activities), [w.activities]);
    // Time moved onto a matter lands inside that matter's row: the row unfolds so the move can be seen.
    const [moved, setMoved] = useState<string | null>(null);
    useEffect(() => {
        if (!moved) return;
        const g = groups.find((x) => x.activityIDs.includes(moved));
        if (g) { setOpen((o) => ({ ...o, [g.id]: true })); setMoved(null); }
    }, [groups, moved]);
    const onMoved = (ids: string[]): void => setMoved(ids[0] ?? null);
    // Opening the inbox freshens it; the main process skips this when it ran in the last ten minutes.
    useEffect(() => { if (w.preferences.suggestMatters) void window.lawdie.suggestMatters(); }, [w.preferences.suggestMatters]);
    // Matters and stretches are one list, earliest to latest by default whether or not it has a matter yet.
    const allPendingRows = useMemo(() => sortBy([...groups.map((g) => ({ group: g })), ...stretches.map((st) => ({ stretch: st }))], sort,
        (r) => "group" in r ? { at: r.group.startedAt, seconds: r.group.seconds, name: r.group.matter } : { at: r.stretch.startedAt, seconds: r.stretch.seconds, name: r.stretch.name }), [groups, stretches, sort]);
    // A row found by search: To review, the row unfolded, scrolled to.
    useEffect(() => {
        if (!focus) return;
        setFilter("pending");
        setPeriod("all");
        // The row may be past the page drawn so far.
        const at = allPendingRows.findIndex((r) => ("group" in r ? r.group.id : r.stretch.id) === focus.row);
        setShown((n) => Math.max(n, at + 1));
        setOpen((o) => ({ ...o, [focus.row]: true }));
        onFocused();
        reveal(focus.row);
    }, [focus?.n]); // eslint-disable-line react-hooks/exhaustive-deps
    const visibleGroups = useMemo(() => (period === "all" ? groups : groups.filter((g) => inDateRange(g.startedAt, dateRange))), [groups, period, dateRange]);
    const visibleStretches = useMemo(() => (period === "all" ? stretches : stretches.filter((st) => inDateRange(st.startedAt, dateRange))), [stretches, period, dateRange]);
    const visibleShort = useMemo(() => (period === "all" ? short : short.filter((st) => inDateRange(st.startedAt, dateRange))), [short, period, dateRange]);
    const visibleSuppressed = useMemo(() => (period === "all" ? suppressed : suppressed.filter((st) => inDateRange(st.startedAt, dateRange))), [suppressed, period, dateRange]);
    const visiblePersonal = useMemo(() => (period === "all" ? personal : personal.filter((g) => inDateRange(g.startedAt, dateRange))), [personal, period, dateRange]);
    const pendingRows = useMemo(() => (period === "all" ? allPendingRows : allPendingRows.filter((r) => inDateRange("group" in r ? r.group.startedAt : r.stretch.startedAt, dateRange))), [allPendingRows, period, dateRange]);
    /** Each review row that looks like more of a kept entry (by its first activity), and each such entry's waiting rows. */
    const { matches, waiting } = useMemo(() => {
        const matches = new Map<string, TimeEntry>(), waiting = new Map<string, string[][]>();
        for (const [ids, matter] of allPendingRows.map((r): [string[], string | null] => ("group" in r ? [r.group.activityIDs, r.group.matter] : [r.stretch.activityIDs, null]))) {
            // A row on a matter with time kept that day merges at Approve, so it is not asked about (sameDayEntry).
            const m = sameDayEntry(w, ids, matter) ? null : keptMatch(w, ids);
            if (!m) continue;
            matches.set(ids[0], m);
            waiting.set(m.id, [...(waiting.get(m.id) ?? []), ids]);
        }
        return { matches, waiting };
    }, [w.entries, w.activities, w.projects, allPendingRows]); // eslint-disable-line react-hooks/exhaustive-deps
    const kept = useMemo(() => sortBy(w.entries.filter((e) => e.activityID && (period === "all" || inDateRange(e.startedAt, dateRange))), sort, (e) => ({ at: e.startedAt, seconds: entrySeconds(e), name: e.description })), [w.entries, sort, period, dateRange]);
    const raw = useMemo(() => sortBy(w.activities.filter((a) => (filter === "all" || a.disposition === filter) && (period === "all" || inDateRange(a.startedAt, dateRange))), sort, (a) => ({ at: a.startedAt, seconds: (Date.parse(a.endedAt) - Date.parse(a.startedAt)) / 1000, name: a.document?.name || a.title || a.app })), [w.activities, filter, sort, period, dateRange]);
    const byID = useMemo(() => new Map(w.activities.map((a) => [a.id, a])), [w.activities]);
    // What each row would be kept as, and whether Approve can keep it as shown. The main process decides again when asked; this is what the row shows.
    // Only for the rows drawn: Select and Approve selected act on what is on screen.
    const shownRows = useMemo(() => pendingRows.slice(0, shown), [pendingRows, shown]);
    const rows = useMemo(() => { const at = Date.now(), remaining = importedRemaining(w, at); return shownRows.map((r): ReviewRow => {
        const stretch = "group" in r ? matterStretch(r.group) : r.stretch;
        const matter = "group" in r ? r.group.matter : null;
        const sittings = stretch.activityIDs.map((id) => byID.get(id)).filter((a): a is Activity => !!a);
        return { id: stretch.id, stretch, matter, sittings, ...rowFacts(w, stretch, sittings, matter, at, remaining) };
    }); }, [w, shownRows, byID]);
    const rowByID = useMemo(() => new Map(rows.map((r) => [r.id, r])), [rows]);
    // Ticked rows, for Approve selected. A row that can no longer be approved, or is gone, is not counted.
    const selected = rows.filter((r) => ticked.has(r.id) && canSelect(r.verdict));
    const tick = (id: string, on: boolean): void => setTicked((t) => { const next = new Set(t); if (on) next.add(id); else next.delete(id); return next; });
    const [approving, setApproving] = useState(false);
    /** Keep these rows as shown. The report says what was kept and names what was not; rows not kept stay ticked. */
    const approve = async (list: ReviewRow[]): Promise<void> => {
        if (approving || !list.length) return;
        setApproving(true);
        try {
            const report = await window.lawdie.approveRows(list.map((r) => r.stretch.activityIDs));
            if (!report) { notify("That could not be saved, so nothing was kept. Try again, or use Edit… on a row.", 12000); return; }
            const left = new Set(report.skipped.map((x) => x.activityIDs.join("\n")));
            setTicked((t) => new Set([...t].filter((id) => !list.some((r) => r.id === id) || left.has(rowByID.get(id)?.stretch.activityIDs.join("\n") ?? ""))));
            const one = list.length === 1 && report.kept.length === 1 ? report.kept[0] : null;
            if (one?.into) notify(`Merged into “${one.into}”, already kept on ${list[0].matter} that day: ${hoursText(one.total ?? one.hours)} hr now.`, 10000);
            else if (one) notify(`Kept “${one.label}” on ${list[0].matter}: ${hoursText(one.hours)} hr.`);
            else notify(approveSummary(report), 12000);
        } finally { setApproving(false); }
    };
    const edit = (r: ReviewRow, fallback: string): void => setReviewing({ stretch: r.stretch, matter: r.matter, description: descriptionOf(r.sittings)?.text ?? fallback });
    // Delegated emails have a tab of their own (2026-12-31: they cluttered To review), offered once the switch is on or there is one to show.
    const delegations = useMemo(() => (w.delegations?.list ?? []).filter((d) => period === "all" || inDateRange(d.sentAt, dateRange)), [w.delegations, period, dateRange]);
    // In the order picked: by when it was sent, or by who it was delegated to. An email has no length, so "Longest first" leaves them as they came.
    const delegationKey = (d: (typeof delegations)[number]): { at: string; seconds: number; name: string } => ({ at: d.sentAt, seconds: 0, name: d.delegate.name || d.delegate.email });
    const pendingDelegations = useMemo(() => sortBy(delegations.filter((d) => d.status === "pending"), sort, delegationKey), [delegations, sort]); // eslint-disable-line react-hooks/exhaustive-deps
    const answeredDelegations = useMemo(() => sortBy(delegations.filter((d) => d.status !== "pending"), sort, delegationKey), [delegations, sort]); // eslint-disable-line react-hooks/exhaustive-deps
    const hasDelegated = !!w.preferences.followDelegations || (w.delegations?.list.length ?? 0) > 0;
    useEffect(() => { if (filter === "delegated" && !hasDelegated) setFilter("pending"); }, [filter, hasDelegated]); // eslint-disable-line react-hooks/exhaustive-deps
    const current = w.currentActivity;
    const shortSeconds = visibleShort.reduce((n, st) => n + st.seconds, 0);
    const suppressedSeconds = visibleSuppressed.reduce((n, st) => n + st.seconds, 0);
    const gapMinutes = Math.round(STRETCH_GAP_MS / 60_000);
    const count = filter === "pending" ? [visibleGroups.length ? `${visibleGroups.length} ${visibleGroups.length === 1 ? "matter" : "matters"}` : "", visibleStretches.length || !visibleGroups.length ? `${visibleStretches.length} ${visibleStretches.length === 1 ? "stretch" : "stretches"}` : ""].filter(Boolean).join(" · ") : filter === "delegated" ? `${pendingDelegations.length} to answer` : filter === "kept" ? `${kept.length} entries` : `${raw.length} sittings`;
    return (
        <>
            <div className="row between">
                <Heading title="Activity" />
                <span className="grow" />
                <button type="button" className="quiet" disabled={state.loadFailed} title="Add time capture did not see, such as a call or a meeting away from the computer. It lands in To review." onClick={() => setAddingTime(true)}>Add time</button>
                <button type="button" className="primary" disabled={state.loadFailed} title={w.preferences.captureEnabled ? "Stop recording app activity until you start it again." : "Start recording app activity."} onClick={() => void window.lawdie.setCapture(!w.preferences.captureEnabled)}>{w.preferences.captureEnabled ? "Pause capture" : "Enable capture"}</button>
            </div>
            <Panel tour="capture-status">
                <div className="row gap">
                    <span className="big-icon">{w.preferences.captureEnabled ? "∿" : "‖"}</span>
                    <div className="grow">
                        <strong>{w.preferences.captureEnabled ? "Desktop capture is active" : "Capture is paused"}</strong>
                        <p className="muted small">{current ? <>Currently in {current.app} · <Elapsed since={current.startedAt} /></> : w.preferences.captureScreenshots ? "App names and durations, and a screenshot of the window you work in now and then, kept on this computer only. No keystrokes; browsers are left to the browser extension." : w.preferences.captureScreenText ? "App names and durations, and some on-screen text from the apps you work in. No screenshots or keystrokes; browsers are left to the browser extension." : "App names and durations only by default. No screenshots, keystrokes, or page contents."}</p>
                    </div>
                </div>
            </Panel>
            {w.preferences.suggestMatters && (
                <div className="row gap small matter-status">
                    <span className={"dot" + (state.matters.error ? " bad" : state.matters.running ? " on" : "")} />
                    <span className={"grow" + (state.matters.error ? " danger" : " muted")}>{state.matters.running ? "Kiwi's AI is naming matters and drafting descriptions…" : state.matters.error ?? "Kiwi's AI names each stretch of work's matter and drafts its description. Correct either when you keep the time and later suggestions follow you."}</span>
                    <button type="button" className="quiet" disabled={state.matters.running} title={state.matters.running ? "Kiwi is working on the suggestions now." : "Ask Kiwi's AI to name matters and draft descriptions now."} onClick={() => void window.lawdie.suggestMatters(true)}>Suggest now</button>
                </div>
            )}
            <ExpiringCallout w={w} now={Date.now()} onShowOldest={() => { setFilter("pending"); setPeriod("all"); setSort("oldest"); setShown(PAGE_ROWS); }} />
            <div className="row between">
                <div className="segmented" role="tablist">
                    {(["pending", "delegated", "kept", "dismissed", "all"] as const).filter((f) => f !== "delegated" || hasDelegated).map((f) => <button key={f} type="button" role="tab" aria-selected={filter === f} className={filter === f ? "active" : ""} title={{ pending: "Show the activity you have not reviewed yet.", delegated: "Show the emails a colleague sent for you, to keep as time or dismiss.", kept: "Show the time you kept.", dismissed: "Show the activity you dismissed.", all: "Show every captured sitting." }[f]} onClick={() => { setFilter(f); setShown(PAGE_ROWS); }}>{{ pending: "To review", delegated: pendingDelegations.length ? `Delegated · ${pendingDelegations.length}` : "Delegated", kept: "Kept", dismissed: "Dismissed", all: "All" }[f]}</button>)}
                </div>
                <div className="row gap">
                    {filter === "delegated" ? <span className="muted small">{count}</span> : <span className="muted small" title={retentionLabel(w, filter).tip}>{count} · {retentionLabel(w, filter).text}</span>}
                    <select value={sort} onChange={(e) => { setSort(e.target.value as SortBy); setShown(PAGE_ROWS); }} aria-label="Sort" title="Change the order of the list.">{(Object.keys(SORTS) as SortBy[]).map((k) => <option key={k} value={k}>{SORTS[k]}</option>)}</select>
                </div>
            </div>
            <div className="row between wrap gap">
                <div className="segmented" role="radiogroup" aria-label="Period">
                    {([["all", "All"], ["this", "This month"], ["last", "Last month"], ["custom", "Custom"]] as const).map(([k, text]) => (
                        <button key={k} type="button" role="radio" aria-checked={period === k} className={period === k ? "active" : ""}
                            title={k === "all" ? "Show activity from all dates." : `Show activity for ${text.toLowerCase()}.`}
                            onClick={() => setPeriodAndReset(k)}>{text}</button>
                    ))}
                </div>
                {period === "custom" && (
                    <span className="row gap small">
                        <input type="date" value={from} max={to} aria-label="From" title="First day to show." onChange={(e) => { setFrom(e.target.value); setShown(PAGE_ROWS); setTicked(new Set()); }} />
                        <span className="muted">to</span>
                        <input type="date" value={to} min={from} aria-label="To" title="Last day to show." onChange={(e) => { setTo(e.target.value); setShown(PAGE_ROWS); setTicked(new Set()); }} />
                    </span>
                )}
                <span className="grow" />
                {period !== "all" && dateRange.from && dateRange.to && (
                    <span className="muted small">{longDate(dateRange.from)} – {longDate(dateRange.to)}</span>
                )}
            </div>
            <Panel>
                {filter === "pending" ? (
                    <>
                        {rows.length > 0 && <ApproveBar rows={rows} selected={selected} approving={approving} onSelect={(ids) => setTicked(new Set(ids))} onApprove={() => void approve(selected)} />}
                        {tutorial && <SampleRow tutorial={tutorial} open={!!open[tutorial.stretch.id] || tourStep === "row"} onToggle={() => toggle(tutorial.stretch.id)} notify={notify} onKeep={() => setReviewing({ stretch: tutorial.stretch, matter: tutorial.sittings[0].matter ?? null, description: tutorial.stretch.draft?.text ?? tutorial.stretch.name })} />}
                        {!tutorial && visibleGroups.length === 0 && visibleStretches.length === 0 && visibleShort.length === 0 && visiblePersonal.length === 0 && (
                            period === "all"
                                ? <Empty title="You're all caught up." detail="Enable capture, then work in another app. A stretch of work appears here when you switch apps, lock or sleep the computer, or pause capture." />
                                : <Empty title="Nothing in this period." detail="No unreviewed activity falls in this date range. Switch to All to review the rest." />
                        )}
                        {byDay(shownRows, (r) => ("group" in r ? r.group.startedAt : r.stretch.startedAt)).map(([k, list]) => (
                            <div key={k}>
                                <DayHead at={"group" in list[0] ? list[0].group.startedAt : list[0].stretch.startedAt} total={duration(list.reduce((n, r) => n + ("group" in r ? r.group.seconds : r.stretch.seconds), 0))} />
                                {list.map((r) => {
                                    const row = rowByID.get("group" in r ? r.group.id : r.stretch.id);
                                    if (!row) return null;
                                    const common = { w, row, onMoved, match: matches.get(row.stretch.activityIDs[0]) ?? null, merged: row.sittings.some((a) => a.mergeKey), ticked: ticked.has(row.id), onTick: (on: boolean) => tick(row.id, on), approving, onApprove: () => void approve([row]), open: !!open[row.id], onToggle: () => toggle(row.id) };
                                    return "group" in r
                                        ? <MatterRow key={row.id} {...common} group={r.group} onEdit={() => edit(row, r.group.documents.slice(0, 3).map((d) => d.name).join("; "))} />
                                        : <StretchRow key={row.id} {...common} onEdit={() => edit(row, r.stretch.document?.name ?? r.stretch.name)} />;
                                })}
                            </div>
                        ))}
                        <ShowMore shown={shownRows.length} total={pendingRows.length} what="rows" {...more} />
                        {visiblePersonal.length > 0 && <PersonalRow groups={visiblePersonal} open={!!open.personal} onToggle={() => toggle("personal")} />}
                        {visibleShort.length > 0 && (
                            <div className="activity">
                                <span className="app-icon muted">·</span>
                                <div className="grow">
                                    <div className="small strong">{visibleShort.length} brief {visibleShort.length === 1 ? "touch" : "touches"}</div>
                                    <div className="muted tiny">Under {NOISE_SECONDS} seconds each, on a matter or not: app hops and glances, not billable time. Sittings on one document within {gapMinutes} minutes are already grouped above.</div>
                                </div>
                                <span className="mono">{hr(billed(shortSeconds, incrementOf(w.preferences)))}</span>
                                <button type="button" className="quiet" title="Take all the short switches out of review." onClick={() => void window.lawdie.dismissActivity(visibleShort.flatMap((st) => st.activityIDs))}>Dismiss all</button>
                            </div>
                        )}
                        {visibleSuppressed.length > 0 && (
                            <>
                                <div className="activity">
                                    <span className="app-icon muted">·</span>
                                    <div className="grow">
                                        <div className="small strong">{visibleSuppressed.length} hidden without context</div>
                                        <div className="muted tiny">No screenshot, document, or useful window title — suppressed from review.</div>
                                    </div>
                                    <span className="mono">{hr(billed(suppressedSeconds, incrementOf(w.preferences)))}</span>
                                    <SittingsToggle label={open.suppressed ? "Hide" : "Show"} open={!!open.suppressed} what="hidden entries without context" onClick={() => toggle("suppressed")} />
                                    <button type="button" className="quiet" title="Dismiss all hidden entries without context." onClick={() => void window.lawdie.dismissActivity(visibleSuppressed.flatMap((st) => st.activityIDs))}>Dismiss all</button>
                                </div>
                                {open.suppressed && (
                                    <div className="sittings">
                                        {visibleSuppressed.map((st) => {
                                            const shotErr = st.activityIDs.map((id) => byID.get(id)?.shotError).find(Boolean);
                                            return (
                                                <div className="sitting" key={st.id}>
                                                    <span className="sitting-dot muted" aria-hidden="true" />
                                                    <div className="grow item-body">
                                                        <div className="small">{st.name !== st.app ? `${st.app} — ${st.name}` : st.app}</div>
                                                        <div className="tiny muted">{dayLabel(st.startedAt)} {spanLabel(st.startedAt, st.endedAt, st.sittings)}{shotErr ? ` · no screenshot: ${shotErr}` : ""}</div>
                                                    </div>
                                                    <span className="mono small">{duration(st.seconds)}</span>
                                                    <button type="button" className="link sitting-dismiss" title="Open in Edit time to review or keep manually." onClick={() => setReviewing({ stretch: st, matter: null, description: "" })}>Edit…</button>
                                                    <button type="button" className="link sitting-dismiss" title="Dismiss this hidden entry." onClick={() => void window.lawdie.dismissActivity(st.activityIDs)}>Dismiss</button>
                                                </div>
                                            );
                                        })}
                                    </div>
                                )}
                            </>
                        )}
                    </>
                ) : filter === "delegated" ? (
                    <>
                        {delegations.length === 0 && (
                            period === "all"
                                ? <Empty title="No delegated emails." detail="When a colleague sends an email for you with you CC'd, it appears here to keep as time or dismiss." />
                                : <Empty title="Nothing in this period." detail="No delegated emails fall in this date range. Switch to All to see the rest." />
                        )}
                        {pendingDelegations.map((d) => <DelegationRow key={d.id} w={w} chain={d} byID={byID} />)}
                        {answeredDelegations.slice(0, shown).map((d) => (
                            <div className="activity" key={d.id}>
                                <span className="app-icon muted" aria-hidden="true">↪</span>
                                <div className="grow">
                                    <div className="small strong">{d.subject}</div>
                                    <div className="muted tiny">{d.delegate.name || d.delegate.email} · {dayLabel(d.sentAt)} {clock(d.sentAt)}</div>
                                </div>
                                <span className={"muted small status " + d.status}>{d.status === "kept" ? "Kept" : "Dismissed"}</span>
                            </div>
                        ))}
                        <ShowMore shown={Math.min(shown, answeredDelegations.length)} total={answeredDelegations.length} what="answered emails" {...more} />
                    </>
                ) : filter === "kept" ? (
                    kept.length === 0 ? (
                        period === "all"
                            ? <Empty title="Nothing kept yet." detail="Keep a stretch from To review and it appears here as the entry it became." />
                            : <Empty title="Nothing in this period." detail="No kept entries fall in this date range. Switch to All to see the rest." />
                    ) : <>{byDay(kept.slice(0, shown), (e) => e.startedAt).map(([k, list]) => (
                        <div key={k}>
                            <DayHead at={list[0].startedAt} total={`${hr(sumHours(list))} · billable ${hr(sumHours(list.filter((e) => e.billable)))}`} />
                            {matterGroups(w, list).map((g) => (
                                <section className="entry-group" key={g.key}>
                                    <GroupHead title={groupTitle(g)}
                                        tip={g.admin ? ADMIN_GROUP_TIP : g.project ? (g.project.client ? `Billed to ${g.project.client.replace(/\.?$/, ".")}` : "No client is set for this matter.") : "Time Lawdie could not put on a matter. It is not billed until it has one."}
                                        total={hr(sumHours(g.entries))} totalTip={g.admin ? "Never billed." : g.project ? "The hours kept on this matter this day." : "Not billed until it has a matter."} project={g.project} />
                                    {g.entries.map((e) => {
                                    const spans = intervals(e);
                                    const lines = sittingLines(spans);
                                    const first = byID.get(e.activityID as string);
                                    return (
                                        <div key={e.id}>
                                            <div className="activity">
                                                <span className="app-icon">▭</span>
                                                <div className="grow">
                                                    <div className="small strong">{e.description} <AiTag source={e.drafted} /></div>
                                                    <Shots names={e.screenshots} />
                                                    <div className="muted tiny meta">
                                                        <span>{first ? `${first.app} · ` : ""}{clock(e.startedAt)}–{clock(e.endedAt)}{e.admin ? " · non-billable admin, never billed" : e.billable ? " · billable" : " · not billable"}</span>
                                                        {lines.length > 0 && spans.length > 1 && <SittingsToggle label={`${spans.length} sittings`} open={!!open[e.id]} onClick={() => toggle(e.id)} />}
                                                    </div>
                                                </div>
                                                <HoursEdit hours={entryHours(e)} title={`${timeBlock(e)}.`} onSave={(h) => { if (h !== null) void window.lawdie.editEntry(e.id, { hours: h }); }} />
                                                <span className="muted small status kept">Kept</span>
                                                {!e.admin && <CopyButton icon className="quiet icon-btn" text={e.description} what="this entry's narrative" />}
                                                <button type="button" className="quiet icon-btn delete" aria-label="Delete entry" title="Delete this entry. Its sittings go back to review." onClick={() => { if (confirm(`Delete “${e.description}”? Its sittings go back to review.`)) void window.lawdie.deleteEntry(e.id); }}><Icon name="trash" /></button>
                                            </div>
                                            {open[e.id] && lines.length > 0 && spans.length > 1 && <Sittings items={lines} />}
                                            {waiting.get(e.id) && <NewSince rows={waiting.get(e.id)!} entry={e} byID={byID} increment={incrementOf(w.preferences)} />}
                                        </div>
                                    );
                                    })}
                                </section>
                            ))}
                        </div>
                    ))}<ShowMore shown={Math.min(shown, kept.length)} total={kept.length} what="entries" {...more} /></>
                ) : raw.length === 0 ? (
                    period === "all"
                        ? <Empty title="No activities here yet." detail="Each sitting, one stay in one app, is listed here once reviewed." />
                        : <Empty title="Nothing in this period." detail="No activities fall in this date range. Switch to All to see the rest." />
                ) : <>{byDay(raw.slice(0, shown), (a) => a.startedAt).map(([k, list]) => (
                    <div key={k}>
                    <DayHead at={list[0].startedAt} total={duration(list.reduce((n, a) => n + (Date.parse(a.endedAt) - Date.parse(a.startedAt)) / 1000, 0))} />
                    {list.map((a) => (
                    <div className="activity" key={a.id}>
                        <span className="app-icon">▭</span>
                        <div className="grow">
                            <div className="small strong">{a.document?.name || a.title || a.app} <TriggerTags triggers={a.triggers} /></div>
                            <div className="muted tiny"><MatterLabel name={a.matter} /> · {a.app} · {clock(a.startedAt)} · {endedText(a, w.activities)}{a.document?.path ? ` · ${a.document.path}` : ""}<IdleTag seconds={idleSeconds([a])} /></div>
                            <Shots names={a.screenshots} />
                            {w.preferences.captureScreenshots && !(a.screenshots?.length) && a.shotError && <div className="tiny muted">No screenshot: {a.shotError}</div>}
                            {(a.screenText || a.document?.excerpt) && <div className="tiny screen-text" title="What was read from the window">{(a.screenText ?? a.document?.excerpt ?? "").replace(/\n/g, " · ").slice(0, 220)}</div>}
                        </div>
                        <span className="mono">{duration((Date.parse(a.endedAt) - Date.parse(a.startedAt)) / 1000)}</span>
                        <span
                            className={"muted small status " + (a.disposition === "pending" && (a.mailReadOnly || !hasUsefulContext(a)) ? "readonly" : a.disposition)}
                            title={a.disposition === "pending" ? (a.mailReadOnly ? "Read-only email: kept in your log for visibility, not surfaced for billing approval." : !hasUsefulContext(a) ? "No screenshot or useful context captured — hidden from To review." : undefined) : undefined}
                        >{a.disposition === "kept" ? "Kept" : a.disposition === "dismissed" ? "Dismissed" : a.mailReadOnly ? "Read-only" : !hasUsefulContext(a) ? "No context" : "To review"}</span>
                    </div>
                    ))}
                    </div>
                ))}<ShowMore shown={Math.min(shown, raw.length)} total={raw.length} what="sittings" {...more} /></>}
            </Panel>
            {reviewing && <KeepSheet key={reviewing.stretch.id} w={w} stretch={reviewing.stretch} matter={reviewing.matter} initialDescription={reviewing.description} projects={w.projects.filter((p) => !p.archived).map((p) => p.name)} sittings={sampleOpen && tutorial ? tutorial.sittings : reviewing.stretch.activityIDs.map((id) => byID.get(id)).filter((a): a is Activity => !!a)} keep={sampleOpen ? keepSample : undefined} sample={sampleOpen} onClose={() => setReviewing(null)} />}
            {addingTime && <AddTimeSheet w={w} now={Date.now()} notify={notify} onClose={() => { setAddingTime(false); setFilter("pending"); }} />}
        </>
    );
}

/** The time since a moment, counted on its own clock so nothing around it is drawn again each second. */
function Elapsed({ since }: { since: string }): ReactNode {
    const [now, setNow] = useState(Date.now());
    useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, []);
    return <>{duration(Math.max(0, now - Date.parse(since)) / 1000)}</>;
}

/** The end of a list drawn a page at a time: how much of it is shown, and the rest on request. */
function ShowMore({ shown, total, what, onMore, onAll }: { shown: number; total: number; what: string; onMore: () => void; onAll: () => void }): ReactNode {
    if (total <= shown) return null;
    const next = Math.min(PAGE_ROWS, total - shown);
    return (
        <div className="activity show-more">
            <span className="grow muted small">Showing {shown.toLocaleString()} of {total.toLocaleString()} {what}. Change the order above, or search, to reach the rest sooner.</span>
            <button type="button" className="quiet" title={`Show the next ${next} ${what}.`} onClick={onMore}>Show {next} more</button>
            {total - shown > PAGE_ROWS && <button type="button" className="quiet" title={`Show all ${total.toLocaleString()} ${what}. With thousands, the screen takes longer to answer.`} onClick={onAll}>Show all</button>}
        </div>
    );
}

/** What a review row would be kept as (src/shared/keep.ts): whether Approve can keep it as shown, its billed hours, its matter's project, and under a client's rules the client and the codes. */
type RowFacts = { verdict: ApproveVerdict; hours: number; project: Project | undefined; client: string | null; codes: string; /** The entry kept the same day on this matter that Approve merges this into. */ joins: TimeEntry | null };
/** A row of To review: a matter's day or a stretch on no matter, with its activities and what it would be kept as. */
type ReviewRow = RowFacts & { id: string; stretch: Stretch; matter: string | null; sittings: Activity[] };

function rowFacts(w: Workspace, stretch: Stretch, sittings: Activity[], matter: string | null, now: number, remaining?: Map<string, Interval[]>): RowFacts {
    const start = keepStart(w, stretch, sittings, matter, stretch.name);
    const p = keepPreview(w, stretch, sittings, start, start.single);
    return { verdict: approveCheck(w, stretch, sittings, matter, now, remaining), hours: p.hours, project: p.project, client: p.rc.book?.client ?? null, codes: p.rc.book ? [p.input.taskCode, p.input.activityCode].filter(Boolean).join(" / ") : "", joins: sameDayEntry(w, stretch.activityIDs, matter) };
}

/** A row can be ticked when Approve is not disabled on it. One that needs the Keep sheet can be: the report names it and leaves it. */
const canSelect = (v: ApproveVerdict): boolean => v.ok || v.opensSheet;
const possessiveOf = (name: string): string => (name.endsWith("s") ? `${name}'` : `${name}'s`);
const SELECT_ROW_TIP = "Select this row to approve it with others.";

/** Above the rows: select all, select by day, what is selected, and Approve selected. */
function ApproveBar({ rows, selected, approving, onSelect, onApprove }: { rows: ReviewRow[]; selected: ReviewRow[]; approving: boolean; onSelect: (ids: string[]) => void; onApprove: () => void }): ReactNode {
    const can = rows.filter((r) => canSelect(r.verdict));
    const all = can.length > 0 && selected.length === can.length;
    const box = useRef<HTMLInputElement>(null);
    useEffect(() => { if (box.current) box.current.indeterminate = selected.length > 0 && !all; }, [selected.length, all]);
    // The days the rows are from, oldest first, each with its rows.
    const days = new Map<string, ReviewRow[]>();
    for (const r of [...can].sort((a, b) => Date.parse(a.stretch.startedAt) - Date.parse(b.stretch.startedAt))) { const k = dayKey(Date.parse(r.stretch.startedAt)); days.set(k, [...(days.get(k) ?? []), r]); }
    const dayName = (r: ReviewRow): string => { const d = dayLabel(r.stretch.startedAt); return d === "Today" || d === "Yesterday" ? d.toLowerCase() : d; };
    const hours = selected.reduce((n, r) => n + r.hours, 0);
    const allTip = can.length ? "Select every row you can approve, or clear the selection." : "No row can be approved yet. Each row's Approve button says what it needs.";
    const goTip = approving ? "Keeping the selected rows now." : selected.length ? "Keep the selected rows as shown. Rows that need the Keep sheet are named and left for you." : "Select rows first.";
    return (
        <div className="approve-bar row gap">
            <span className="row-check-wrap" title={allTip}><input ref={box} type="checkbox" className="row-check" checked={all} disabled={!can.length} aria-label="Select all" title={allTip} onChange={() => onSelect(all ? [] : can.map((r) => r.id))} /></span>
            <Menu label="Select" tip="Choose which rows to select.">
                <button type="button" role="menuitem" disabled={!can.length} title="Select every row that can be approved." onClick={() => onSelect(can.map((r) => r.id))}>Every row</button>
                {[...days.values()].map((list) => <button key={list[0].id} type="button" role="menuitem" title={`Select only the rows from ${dayName(list[0])}.`} onClick={() => onSelect(list.map((r) => r.id))}>Rows from {dayName(list[0])} ({list.length})</button>)}
                <span className="menu-sep" aria-hidden="true" />
                <button type="button" role="menuitem" disabled={!selected.length} title="Untick every row." onClick={() => onSelect([])}>Clear selection</button>
            </Menu>
            <span className="grow muted small">{selected.length ? `${selected.length} selected · ${hoursText(hours)} hr` : "Approve keeps a row as it reads. Tick rows to approve several at once."}</span>
            <span title={goTip}><button type="button" className="primary approve-selected" disabled={!selected.length || approving} title={goTip} onClick={onApprove}>Approve selected ({selected.length})</button></span>
        </div>
    );
}

/** A row's tick box. Disabled, with the reason, when the row cannot be approved as shown. */
function RowCheck({ verdict, ticked, onTick }: { verdict: ApproveVerdict; ticked: boolean; onTick: (on: boolean) => void }): ReactNode {
    const can = canSelect(verdict);
    const tip = verdict.ok || can ? SELECT_ROW_TIP : verdict.message;
    return <span className="row-check-wrap" title={tip}><input type="checkbox" className="row-check" checked={ticked && can} disabled={!can} aria-label="Select this row" title={tip} onChange={(e) => onTick(e.target.checked)} /></span>;
}

/**
 * A row's headline: the narrative it would be kept as, the person's or a draft (marked ✦), with the pencil; "Add a
 * description" when there is none. A draft written for sittings that have since left the row is not shown: the row says
 * it is being written again (with AI suggestions on). The person's own words stay, with how many of the sittings they
 * were written for are gone, and a way to have the row drafted instead.
 */
function Narrative({ w, ids, sittings }: { w: Workspace; ids: string[]; sittings: readonly Activity[] }): ReactNode {
    const described = descriptionOf(sittings);
    // Only said where Kiwi can write it: with AI suggestions off, or no Kiwi connected, the row asks for a description instead.
    const updating = !described && w.preferences.suggestMatters && !!w.sync?.targets.some((t) => t.product === "kiwi") && draftOf(sittings).stale;
    const left = described?.left ?? 0;
    return (
        <>
            <Editable multiline initial={described?.text ?? ""} placeholder="Describe this work" title="Describe this work: the narrative it is kept as" onSave={(text) => void window.lawdie.describeActivities(ids, text)}>
                {described ? <div className="narrative">{described.text}{described.by !== "person" && <> <DraftMark source={described.by} /></>}</div>
                    : updating ? <div className="narrative muted" title="Sittings left this row or joined it, so Kiwi's AI is writing its description again. Click to write your own.">Updating description…</div> : null}
            </Editable>
            {left > 0 && (
                <div className="tiny muted stale-note">
                    {left} {left === 1 ? "sitting is" : "sittings are"} no longer in this row since you wrote this.
                    {w.preferences.suggestMatters && <> <button type="button" className="link" title="Remove your description and have Kiwi's AI draft one for the sittings here now." onClick={() => void window.lawdie.describeActivities(ids, "").then(() => window.lawdie.suggestMatters(true))}>Redraft</button></>}
                </div>
            )}
        </>
    );
}

/** Under the headline: the matter (given as children), its number and client, whether the AI suggested it, and the codes a client's rules give the entry. */
function MatterLine({ row, children }: { row: Pick<ReviewRow, "matter" | "sittings" | "project" | "client" | "codes">; children: ReactNode }): ReactNode {
    const p = row.project;
    const suggested = !!row.matter && row.sittings.length > 0 && row.sittings.every((a) => a.matterBy === "ai");
    return (
        <div className="matter-line tiny">
            {children}
            {p?.matterNumber && <span className="matter-number" title="The matter's number, set on its page.">No. {p.matterNumber}</span>}
            {p?.client && <span className="muted" title="The matter's client, set on its page.">{p.client}</span>}
            {suggested && <span className="suggested" title="Kiwi's AI suggested this matter; approving keeps the time on it.">✦ suggested</span>}
            {row.client && row.codes && <span className="codes mono" title={`UTBMS task and activity codes ${possessiveOf(row.client)} rules give this entry.`}>{row.codes}</span>}
        </div>
    );
}

/** A row's time, as the hours it bills as: the billing mode's increment, or the client's own under its rules. */
function RowTime({ hours, client, mode, sittings }: { hours: number; client: string | null; mode: BillingMode; sittings?: readonly Activity[] }): ReactNode {
    const set = !!sittings?.some((a) => a.billHours != null);
    const tip = set ? `Billed as ${hoursText(hours)} hours.` : `Billed as ${hoursText(hours)} hours: captured time rounded up${client ? `, as ${possessiveOf(client)} rules require` : ` to the ${BILLING_MODES[mode].unit}`}.`;
    return (
        <span className="row-time">
            {sittings ? <HoursEdit hours={hours} set={set} title={tip} onSave={(h) => void window.lawdie.setRowHours(sittings.map((a) => a.id), h)} />
                : <span className="mono billed" title={tip}>{hr(hours)}</span>}
        </span>
    );
}

const EDIT_TIP = "Open the Keep sheet to change the matter, description, times, hours or codes before keeping.";

/** Approve: keeps the row as shown; opens the Keep sheet when the row needs it; disabled, saying why, when something on the row must change first. */
function ApproveButton({ row, approving, onApprove, onEdit }: { row: Pick<ReviewRow, "verdict" | "hours" | "matter">; approving: boolean; onApprove: () => void; onEdit: () => void }): ReactNode {
    const v = row.verdict;
    if (v.ok) return <button type="button" className="primary approve" disabled={approving} title={`Keep this as shown: ${hoursText(row.hours)} hr on ${row.matter}, billable.`} onClick={onApprove}>Approve</button>;
    if (v.opensSheet) return <button type="button" className="primary approve" title={`Opens the Keep sheet: ${v.message}`} onClick={onEdit}>Approve</button>;
    return <span title={v.message}><button type="button" className="primary approve" disabled title={v.message}>Approve</button></span>;
}

const ADMIN_TIP = "Internal or admin time, not for a client: kept in your log, never billed, exported or synced.";
/** Keeps a row as non-billable admin and says so; the row's button, in place of Personal's (2026-12-04), which is in the Matter menu. */
function AdminButton({ ids }: { ids: string[] }): ReactNode {
    const notify = useNotify();
    const [busy, setBusy] = useState(false);
    const keep = async (): Promise<void> => {
        setBusy(true);
        const hours = await window.lawdie.keepAdmin(ids);
        setBusy(false);
        notify(hours === null ? "That could not be kept as non-billable admin. It may overlap time you already kept: use Edit… to trim it." : `Kept as non-billable admin, ${hr(hours)}. It stays in your log and is never billed, exported or synced.`, 8000);
    };
    return <button type="button" className="quiet admin" disabled={busy} title={ADMIN_TIP} onClick={() => void keep()}>{ADMIN}</button>;
}

/** A row's buttons: Matter, Non-billable admin and Dismiss, then the kept-entry question while it is open, else Edit… and Approve. */
function RowActions({ w, row, match, what, dismissTip, approving, onMoved, onApprove, onEdit }: { w: Workspace; row: ReviewRow; match: TimeEntry | null; what: string; dismissTip: string; approving: boolean; onMoved: (ids: string[]) => void; onApprove: () => void; onEdit: () => void }): ReactNode {
    const ids = row.stretch.activityIDs;
    return (
        <span className="row-actions">
            <MatterMenu w={w} ids={ids} current={row.matter} what={what} onMoved={onMoved} />
            <AdminButton ids={ids} />
            <button type="button" className="quiet icon-btn dismiss" title={`Dismiss: ${dismissTip}`} aria-label="Dismiss" onClick={() => void window.lawdie.dismissActivity(ids)}><Icon name="dismiss" /></button>
            {match ? <MergeButtons ids={ids} match={match} /> : <>
                <button type="button" className="quiet icon-btn edit" title={`Edit… ${EDIT_TIP}`} aria-label="Edit…" onClick={onEdit}><Icon name="edit" /></button>
                <ApproveButton row={row} approving={approving} onApprove={onApprove} onEdit={onEdit} />
            </>}
        </span>
    );
}

/**
 * The tutorial's sample stretch, laid out like a matter's row so the tutorial can point at its parts.
 * Its buttons say what the real ones do; only Edit… opens anything, and that sheet saves nothing. Approve is disabled: the sample is never kept.
 */
function SampleRow({ tutorial: { stretch: st, sittings }, open, onToggle, notify, onKeep }: { tutorial: Tutorial; open: boolean; onToggle: () => void; notify: (text: string) => void; onKeep: () => void }): ReactNode {
    const idle = idleSeconds(sittings);
    const explain = (what: string): void => notify(`On a real row, ${what}. This sample row stays until the tutorial ends.`);
    const never = APPROVE_MESSAGES.tutorial;
    return (
        <div data-tour="review-row">
            <div className="activity">
                <span className="row-check-wrap" title={never}><input type="checkbox" className="row-check" checked={false} disabled readOnly aria-label="Select this row" title={never} /></span>
                <span className="app-icon matter-icon" aria-hidden="true">§</span>
                <div className="grow">
                    <div className="narrative">{st.draft?.text ?? st.name}{st.draft && <> <DraftMark source={st.draft.source} /></>} <span className="sample-tag" title="A sample the tutorial shows. It is not in your workspace and nothing done to it is saved.">Sample</span></div>
                    <MatterLine row={{ matter: sittings[0].matter ?? null, sittings, project: undefined, client: null, codes: "" }}><span className="matter-label">{sittings[0].matter}</span></MatterLine>
                    <div className="muted tiny meta">
                        <span>{st.app} · {dayLabel(st.startedAt)} {spanLabel(st.startedAt, st.endedAt, st.sittings)} · {st.sittings} sittings<IdleTag seconds={idle} /></span>
                        <SittingsToggle label="1 item" open={open} what="the documents in this matter" onClick={onToggle} />
                    </div>
                </div>
                <RowTime hours={billedHours(st.seconds)} client={null} mode="tenths" />
                <span className="row-actions" data-tour="review-actions">
                    <button type="button" className="quiet menu-button" title="Move this time to another matter, off any matter, or to a new one." onClick={() => explain("Matter moves this time to another matter, off any matter, or to a new one you name in place")}>Matter <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true"><path d="M2 3.5l3 3 3-3" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" /></svg></button>
                    <button type="button" className="quiet admin" title={ADMIN_TIP} onClick={() => explain(`${ADMIN} keeps internal time in your log without ever billing, exporting or syncing it`)}>{ADMIN}</button>
                    <button type="button" className="quiet icon-btn dismiss" title="Dismiss: take this stretch out of review without keeping time." aria-label="Dismiss" onClick={() => explain("Dismiss takes the stretch out of review without keeping time")}><Icon name="dismiss" /></button>
                    <button type="button" className="quiet icon-btn edit" title={`Edit… ${EDIT_TIP} The sample saves nothing.`} aria-label="Edit…" onClick={onKeep}><Icon name="edit" /></button>
                    <span title={never}><button type="button" className="primary approve" disabled title={never}>Approve</button></span>
                </span>
            </div>
            {open && (
                <div className="sittings">
                    <div className="sitting">
                        <span className="sitting-dot" aria-hidden="true" />
                        <div className="grow item-body">
                            <div><span className="small">{st.name}</span> <span className="tiny muted">{st.app} · {st.sittings} sittings</span></div>
                            <div className="tiny muted">{describeItem(sittings, sittings).facts}</div>
                        </div>
                        <span className="mono small">{duration(st.seconds)}</span>
                    </div>
                </div>
            )}
        </div>
    );
}

/** Under a review row that looks like more of a kept entry: the question, naming the entry. The row's buttons become Separate / Add to entry. Once merged: that it must be kept again. */
function MergeLine({ match, merged, joins }: { match: TimeEntry | null; merged: boolean; joins: TimeEntry | null }): ReactNode {
    if (merged) return <div className="merge-note tiny">↺ Added to a kept entry · keep it again to put it back on your timesheet</div>;
    if (joins) return <div className="merge-note tiny" title="Time on one matter on one day is kept as one entry.">↔ Approve merges this into <strong>“{joins.description}”</strong>, kept on this matter the same day ({clock(joins.startedAt)}–{clock(joins.endedAt)}, {hr(entryHours(joins))})</div>;
    if (!match) return null;
    return <div className="merge-note tiny">↔ Add this to your kept entry <strong>“{match.description}”</strong> ({clock(match.startedAt)}–{clock(match.endedAt)}, {hr(entryHours(match))})?</div>;
}

/**
 * Under a kept entry: the new activity since, that looks like more of it, each with Add (the
 * entry comes back to review with it, to be kept again as one) and Separate.
 */
function NewSince({ rows, entry, byID, increment }: { rows: string[][]; entry: TimeEntry; byID: Map<string, Activity>; increment: number }): ReactNode {
    const addToEntry = useAddToEntry();
    return (
        <div className="new-since">
            <div className="eyebrow">New since</div>
            {rows.map((ids) => {
                const acts = ids.map((id) => byID.get(id)).filter((a): a is Activity => !!a).sort((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt));
                if (!acts.length) return null;
                const first = acts[0], last = acts[acts.length - 1];
                const apps = [...new Set(acts.map((a) => a.app))].join(", ");
                const name = first.description ?? first.document?.name ?? first.title ?? first.app;
                return (
                    <div className="sitting" key={ids[0]}>
                        <span className="sitting-dot new" aria-hidden="true" />
                        <span className="grow"><span className="small">{name}</span> <span className="tiny muted">· {apps} · {dayLabel(first.startedAt)} {spanLabel(first.startedAt, last.endedAt, acts.length)}</span></span>
                        <span className="mono small">{hr(billed(acts.reduce((n, a) => n + entrySeconds(a), 0), increment))}</span>
                        <button type="button" className="link sitting-dismiss" title="The new time is other work: it stays in review on its own" onClick={() => void window.lawdie.keepSeparate(ids, entry.id)}>Separate</button>
                        <button type="button" className="link sitting-dismiss add" title="This entry comes back to review with the new time, to be kept again as one" onClick={() => void addToEntry(ids, entry)}>Add to entry</button>
                    </div>
                );
            })}
        </div>
    );
}

/** Add to entry, never silently: the kept entry leaves the Kept list and comes back to review with the new time, and the toast says so. */
function useAddToEntry(): (ids: string[], entry: TimeEntry) => Promise<void> {
    const notify = useNotify();
    return async (ids, entry) => {
        const ok = await window.lawdie.mergeIntoEntry(ids, entry.id);
        notify(ok ? `Merged into “${entry.description}”. The entry is back in To review with the new time: approve it to keep them as one.` : "That could not be merged. The entry may have changed; try again.", 10000);
    };
}

/** The row's buttons while its kept-entry question is open. */
function MergeButtons({ ids, match }: { ids: string[]; match: TimeEntry }): ReactNode {
    const addToEntry = useAddToEntry();
    return (
        <>
            <button type="button" className="quiet" title="This is other work: review it on its own, and never suggest this entry for it again" onClick={() => void window.lawdie.keepSeparate(ids, match.id)}>Keep separate</button>
            <button type="button" className="primary" title="The kept entry comes back to review with this time, to be kept again as one" onClick={() => void addToEntry(ids, match)}>Add to entry</button>
        </>
    );
}

/** "· 14m idle" after a row whose time includes flagged idle time; nothing otherwise. */
function IdleTag({ seconds }: { seconds: number }): ReactNode {
    return seconds >= 60 ? <span className="idle-tag" title={`No mouse or keyboard input for ${IDLE_FLAG_SECONDS / 60} minutes or more. Counted unless you leave it out when keeping.`}> · {duration(seconds)} idle</span> : null;
}

/** Screenshots of a row's time, oldest first: at most `max`, spread evenly; one opens full size in the system's viewer. */
function Shots({ names, max = 6 }: { names: string[] | undefined; max?: number }): ReactNode {
    const [viewing, setViewing] = useState<number | null>(null);
    if (!names?.length) return null;
    const sorted = [...names].sort((a, b) => screenshotTime(a) - screenshotTime(b));
    const shown = sorted.length <= max ? sorted : Array.from({ length: max }, (_, i) => sorted[Math.round((i * (sorted.length - 1)) / (max - 1))]);
    const at = (n: string): string => clock(new Date(screenshotTime(n)).toISOString());
    return (
        <div className="shots">
            {shown.map((n) => (
                <button key={n} type="button" className="shot" title={`Screenshot at ${at(n)}. Click to see it large`} onClick={() => setViewing(sorted.indexOf(n))}>
                    <img src={`lawdie-shot://shot/${n}`} alt={`Screenshot at ${at(n)}`} loading="lazy" draggable={false} />
                </button>
            ))}
            {sorted.length > shown.length && <button type="button" className="link tiny" title="See every screenshot of this, large" onClick={() => setViewing(0)}>{sorted.length} screenshots</button>}
            {viewing !== null && <ShotViewer names={sorted} start={viewing} onClose={() => setViewing(null)} />}
        </div>
    );
}

/** A screenshot large, inside the app (2026-11-22: "no way to view the underlying screenshot"): ← and → step through the others of the same time, Escape or a click outside closes. */
function ShotViewer({ names, start, onClose }: { names: string[]; start: number; onClose: () => void }): ReactNode {
    const [n, setN] = useState(start);
    const go = useCallback((step: number): void => setN((x) => Math.min(names.length - 1, Math.max(0, x + step))), [names.length]);
    useEffect(() => {
        const key = (e: globalThis.KeyboardEvent): void => {
            if (e.key === "Escape") { e.stopPropagation(); onClose(); }
            else if (e.key === "ArrowLeft") go(-1);
            else if (e.key === "ArrowRight") go(1);
        };
        document.addEventListener("keydown", key, true);
        return () => document.removeEventListener("keydown", key, true);
    }, [go, onClose]);
    const name = names[n];
    const when = clock(new Date(screenshotTime(name)).toISOString());
    return createPortal(
        <div className="scrim shot-viewer" onClick={onClose}>
            <figure onClick={(e) => e.stopPropagation()}>
                <img src={`lawdie-shot://shot/${name}`} alt={`Screenshot at ${when}`} draggable={false} />
                <figcaption className="row between">
                    <button type="button" className="quiet" disabled={n === 0} title="The screenshot before (←)" onClick={() => go(-1)}>‹ Before</button>
                    <span className="small muted">Screenshot {n + 1} of {names.length} · {when}</span>
                    <span className="row gap">
                        <button type="button" className="quiet" title="Open this screenshot in your computer's image viewer" onClick={() => void window.lawdie.openScreenshot(name)}>Open in viewer</button>
                        <button type="button" className="quiet" disabled={n === names.length - 1} title="The screenshot after (→)" onClick={() => go(1)}>After ›</button>
                        <button type="button" className="primary" title="Close (Escape)" onClick={onClose}>Close</button>
                    </span>
                </figcaption>
            </figure>
        </div>,
        document.body,
    );
}

/**
 * Text with a pencil beside it: the pencil (or a click on the text) turns it into a field;
 * Enter or leaving the field saves, Escape cancels. Saving the text unchanged saves nothing.
 * With no text yet (a matter row without a description or draft), a full line says what to
 * add, in the draft line's place, so it reads as the field it is and not a stray pencil.
 */
function Editable({ initial, placeholder, title = "Rename: the description this is kept as", label = "Description", maxLength = 500, multiline = false, onSave, children }: { initial: string; placeholder?: string; title?: string; label?: string; maxLength?: number; multiline?: boolean; onSave: (text: string) => void; children: ReactNode }): ReactNode {
    const [editing, setEditing] = useState(false);
    const [text, setText] = useState(initial);
    const begin = (): void => { setText(initial); setEditing(true); };
    const finish = (save: boolean): void => { setEditing(false); if (save && text.trim() !== initial.trim()) onSave(text.trim()); };
    const keys = (e: ReactKeyboardEvent): void => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); finish(true); } else if (e.key === "Escape") { e.preventDefault(); finish(false); } };
    // A description is a paragraph: the box grows to show all of it, the cursor at its end. A matter's name stays one line.
    const grow = (el: HTMLTextAreaElement | null): void => { if (el) { el.style.height = "auto"; el.style.height = `${el.scrollHeight + 2}px`; } };
    if (editing) return multiline ? (
        <textarea className="inline-edit inline-edit-long" autoFocus rows={2} value={text} placeholder={placeholder} maxLength={maxLength} aria-label={label} title="Enter saves, Escape cancels."
            ref={grow} onFocus={(e) => { const n = e.target.value.length; e.target.setSelectionRange(n, n); }}
            onChange={(e) => { setText(e.target.value.replace(/\n/g, " ")); grow(e.target); }} onBlur={() => finish(true)} onKeyDown={keys} />
    ) : (
        <input className="inline-edit" autoFocus value={text} placeholder={placeholder} maxLength={maxLength} aria-label={label} title="Enter saves, Escape cancels."
            onChange={(e) => setText(e.target.value)} onBlur={() => finish(true)} onKeyDown={keys} />
    );
    return (
        <div className="editable">
            {children && <div className="editable-text" onClick={begin}>{children}</div>}
            {children ? <button type="button" className="pencil" title={title} aria-label={title} onClick={begin}>✎</button>
                : <button type="button" className="pencil describe" title={title} onClick={begin}><span aria-hidden="true">✎</span> Add a description</button>}
        </div>
    );
}

/** "✦" after a row's narrative that is a draft, not the person's words: who wrote it, and that Approve keeps it as it reads. */
function DraftMark({ source }: { source: DraftSource }): ReactNode {
    const from = source === "sample" ? "Sample draft, not generated from your data." : source === "capture" ? "Written from the captured apps, documents and people." : "Drafted by AI from what was captured.";
    return <span className="draft-mark" title={`${from} Approve keeps it as written; the pencil changes it.`}>✦</span>;
}

/** "✦ AI" after a description that is an AI draft kept as written. */
function AiTag({ source, status }: { source: DraftSource | undefined; status?: TimeEntry["status"] }): ReactNode {
    const waiting = status === "suggested" ? ` ${SUGGESTED_TIP}` : "";
    if (source === "capture") return <span className="ai-tag" title={`Written from the captured activity, kept as written.${waiting}`}>✦ From capture</span>;
    return source ? <span className="ai-tag" title={`${source === "sample" ? "Sample draft, not generated from your data." : "Drafted by AI, kept as written."}${waiting}`}>✦ AI{source === "sample" ? " · sample" : ""}</span> : null;
}

/** The matter something is on, in small type; "No matter" when it is on none. */
function MatterLabel({ name }: { name: string | null | undefined }): ReactNode {
    return name ? <span className="matter-label">{name}</span> : <span className="matter-label none">No matter</span>;
}

/**
 * Puts activity on a matter, or off any, and says what happened in a toast. A name that is already a
 * matter's joins that matter, spelt its way. The person's choice
 * (`setMatter`, `matterBy: "person"`) is never suggested over. Shared by the Matter menu and the pencil
 * on a row with no matter.
 */
function useMoveToMatter(w: Workspace, ids: string[], current: string | null, what: string, onMoved?: (ids: string[]) => void): (matter: string | null) => void {
    const notify = useNotify();
    return (matter: string | null): void => {
        const known = matter ? existingMatter(w, matter) : null;
        const target = known ?? (matter?.trim() || null);
        void window.lawdie.setMatter(ids, target).then((ok) => {
            if (!ok) return;
            if (!target) notify(`${what} is back in review on its own.`);
            else if (known) notify(`${what} added to “${known}”${current ? `, from “${current}”` : ""}.`);
            else notify(`${what} put on a new matter, “${target}”. It is made when you keep the time.`);
            if (target) onMoved?.(ids);
        });
    };
}

/**
 * "Matter ▾" on a review row or a document inside a matter: moves that activity to a matter the app
 * knows (open projects and names on pending activity), off any matter, or to a new one named right
 * here. The person's choice (`setMatter`, `matterBy: "person"`) is never suggested over.
 */
function MatterMenu({ w, ids, current, what, label = "Matter", className, onMoved }: { w: Workspace; ids: string[]; current: string | null; what: string; label?: string; className?: string; onMoved?: (ids: string[]) => void }): ReactNode {
    const move = useMoveToMatter(w, ids, current, what, onMoved);
    const names = knownMatters(w).filter((n) => n.toLowerCase() !== current?.toLowerCase() && n.toLowerCase() !== PERSONAL.toLowerCase());
    return (
        <Menu label={label} className={className} tip={current ? "Move this time to another matter, or off any matter." : "Put this time on one of your matters."}>
            <MatterSearch w={w} names={names} onPick={move} />
            {current && <><span className="menu-sep" aria-hidden="true" /><button type="button" role="menuitem" title="Take this time off the matter; it goes back to review on its own." onClick={() => move(null)}>No matter</button></>}
        </Menu>
    );
}

/**
 * The Matter menu's list: a search box over every matter to switch to (2026-11-22: "just show all the options to switch
 * to … replaced with a basic search"; New matter… left it, a new name is given with the row's pencil). Every word typed
 * must appear, case and accents ignored; Enter picks the first match. No tooltips inside it: a bubble hangs under its
 * control, so the search box's covered the first result and a result's covered the next one (2026-12-04).
 */
function MatterSearch({ w, names, onPick }: { w: Workspace; names: string[]; onPick: (name: string) => void }): ReactNode {
    const [query, setQuery] = useState("");
    const words = fold(query).split(" ").filter(Boolean);
    // The order picked here or on the Matters page (one preference); worked out only while a menu is open.
    const order = matterOrderOf(w.preferences);
    const ordered = useMemo(() => orderMatters(names, (n) => n, matterUse(w), order), [w, names.join("\n"), order]); // eslint-disable-line react-hooks/exhaustive-deps
    const shown = ordered.filter((n) => words.every((x) => fold(n).includes(x)));
    const list = useRef<HTMLSpanElement>(null);
    return (
        <>
            {names.length > 0 && <input className="menu-search" type="search" autoFocus value={query} placeholder="Search matters" aria-label="Search matters: type to find a matter, Enter picks the first one"
                onClick={(e) => e.stopPropagation()} onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); list.current?.querySelector("button")?.click(); } }} />}
            {names.length > 1 && <MatterOrderPicker order={order} className="menu-order" />}
            <span className="menu-scroll" ref={list}>
                {shown.map((n) => <button key={n} type="button" role="menuitem" onClick={() => onPick(n)}>{n}</button>)}
                {!names.length ? <span className="menu-empty">No other matters yet. Name one with the pencil on the row.</span>
                    : !shown.length && <span className="menu-empty">No matter matches “{query.trim()}”.</span>}
            </span>
        </>
    );
}

/** Most recent / A–Z / Most used: the order matters are listed in, here and wherever else they are listed. A click stays inside a menu. */
function MatterOrderPicker({ order, className = "" }: { order: MatterOrder; className?: string }): ReactNode {
    return (
        <span className={"segmented " + className} role="group" aria-label="Order of matters" onClick={(e) => e.stopPropagation()}>
            {(Object.keys(MATTER_ORDERS) as MatterOrder[]).map((k) => <button key={k} type="button" aria-pressed={order === k} className={order === k ? "active" : ""} aria-label={`${MATTER_ORDERS[k].label}: ${MATTER_ORDERS[k].tip}`} onClick={() => void window.lawdie.setPreference("matterOrder", k)}>{MATTER_ORDERS[k].label}</button>)}
        </span>
    );
}

/** Matters → New matter: a matter made before any time is kept on it. Its page opens next, for the bill-to and the rest. */
function NewMatterSheet({ onClose, onMade }: { onClose: () => void; onMade: (id: string) => void }): ReactNode {
    const notify = useNotify();
    const [name, setName] = useState("");
    const [client, setClient] = useState("");
    const [rate, setRate] = useState("");
    const [number, setNumber] = useState("");
    const [problem, setProblem] = useState<string | null>(null);
    const sending = useRef(false);
    const add = async (): Promise<void> => { if (sending.current) return; sending.current = true; try { await send(); } finally { sending.current = false; } };
    const send = async (): Promise<void> => {
        if (!name.trim()) return;
        const hourlyRate = rate.trim() ? Number(rate) : 0;
        if (!Number.isFinite(hourlyRate) || hourlyRate < 0) { setProblem("Enter the rate as a number, or leave it empty."); return; }
        const id = await window.lawdie.addProject({ name, client, hourlyRate, matterNumber: number });
        if (!id) { setProblem(isPersonal(name) ? "Personal is not a matter. Dismiss time that is not work, or keep internal time as non-billable admin." : `That could not be added. There may already be a matter called “${name.trim()}”.`); return; }
        notify(`Matter “${name.trim()}” added. It is in the Matter menu on every row to review.`);
        onMade(id);
    };
    return createPortal(
        <div className="scrim" onClick={onClose}>
            <form className="sheet" onClick={(e) => e.stopPropagation()} onSubmit={(e) => { e.preventDefault(); void add(); }}>
                <div className="heading"><p className="eyebrow">Matters</p><h2 className="display">New matter</h2><p className="muted small">Only the name is needed. The rate applies to time kept on it from now on; everything here can be changed on the matter's page.</p></div>
                <label className="field"><span className="eyebrow">Name</span><input autoFocus value={name} maxLength={MATTER_MAX} placeholder="Harmon v. Delta" onChange={(e) => { setName(e.target.value); setProblem(null); }} /></label>
                <label className="field"><span className="eyebrow">Client</span><input value={client} maxLength={200} placeholder="Optional" onChange={(e) => setClient(e.target.value)} /></label>
                <div className="row gap">
                    <label className="field"><span className="eyebrow">Hourly rate</span><input type="number" min="0" step="1" value={rate} placeholder="0" onChange={(e) => setRate(e.target.value)} /></label>
                    <label className="field"><span className="eyebrow">Matter number</span><input value={number} maxLength={60} placeholder="Optional" onChange={(e) => setNumber(e.target.value)} /></label>
                </div>
                {problem && <p className="danger small">{problem}</p>}
                <div className="row between">
                    <span />
                    <span className="row gap"><button type="button" className="quiet" onClick={onClose}>Cancel</button><button type="submit" className="primary add-matter" disabled={!name.trim()}>Add matter</button></span>
                </div>
            </form>
        </div>,
        document.body,
    );
}

/** What every review row is given: the row and what it would be kept as, its kept-entry question, its tick, and Approve and Edit…. */
type RowProps = { w: Workspace; row: ReviewRow; onMoved: (ids: string[]) => void; match: TimeEntry | null; merged: boolean; ticked: boolean; onTick: (on: boolean) => void; approving: boolean; onApprove: () => void; onEdit: () => void; open: boolean; onToggle: () => void };

/** One matter's day: every app and document it was in, as one row that reads as the entry it would be: its narrative, its matter, its time and billed hours. */
function MatterRow({ w, row, onMoved, group: g, match, merged, ticked, onTick, approving, onApprove, onEdit, open, onToggle }: RowProps & { group: MatterGroup }): ReactNode {
    const notify = useNotify();
    return (
        <div data-search-id={row.id}>
            <div className="activity">
                <RowCheck verdict={row.verdict} ticked={ticked} onTick={onTick} />
                <span className="app-icon matter-icon" aria-hidden="true">§</span>
                <div className="grow">
                    <Narrative w={w} ids={g.activityIDs} sittings={row.sittings} />
                    <MatterLine row={row}>
                        <Editable initial={g.matter} title="Rename this matter, everywhere it appears; another matter's name merges the two" onSave={(name) => {
                            if (!name) return;
                            // Renaming into another matter says nothing; Approve says what it merged (2026-11-21).
                            void window.lawdie.renameMatter(g.matter, name);
                        }}>
                            <span className="matter-label">{g.matter}</span>
                        </Editable>
                    </MatterLine>
                    <Shots names={row.sittings.flatMap((a) => a.screenshots ?? [])} />
                    <div className="muted tiny meta">
                        <span>{g.apps.join(", ")} · {dayLabel(g.startedAt)} {spanLabel(g.startedAt, g.endedAt, g.sittings)} · {g.sittings} {g.sittings === 1 ? "sitting" : "sittings"}<IdleTag seconds={idleSeconds(row.sittings)} /></span>
                        <SittingsToggle label={`${g.documents.length} ${g.documents.length === 1 ? "item" : "items"}`} open={open} what="the documents in this matter" onClick={onToggle} />
                    </div>
                    <MergeLine match={match} merged={merged} joins={row.joins} />
                </div>
                <RowTime hours={row.hours} client={row.client} mode={billingModeOf(w.preferences)} sittings={row.sittings} />
                <RowActions w={w} row={row} match={match} what={`${g.matter}'s time`} dismissTip="Take this matter's activity out of review without keeping time." approving={approving} onMoved={onMoved} onApprove={onApprove} onEdit={onEdit} />
            </div>
            {open && (
                <div className="sittings">
                    {g.documents.map((d) => (
                        <div className="sitting" key={`${d.app}\n${d.name}`}>
                            <span className="sitting-dot" aria-hidden="true" />
                            {((acts) => (
                                <div className="grow item-body">
                                    <SittingLine items={acts} w={w} />
                                    {((item, line) => <>
                                        <div className="tiny muted">{[d.name !== d.app ? d.name : "", d.activityIDs.length > 1 ? `${d.activityIDs.length} sittings` : "", item.facts].filter(Boolean).join(" · ")} <TriggerTags triggers={[...new Set(acts.flatMap((a) => a.triggers ?? []))]} /></div>
                                        <SittingTimes acts={row.sittings.filter((a) => d.activityIDs.includes(a.id))} notify={notify} />
                                        {item.text && !line.fromText && <div className="tiny muted item-text">{item.text}</div>}
                                    </>)(describeItem(acts, w.activities, { noSpan: row.sittings.some((a) => d.activityIDs.includes(a.id) && timesEditable(a)) }), sittingLine(acts))}
                                    <Shots names={acts.flatMap((a) => a.screenshots ?? [])} max={4} />
                                    {w.preferences.captureScreenshots && !acts.some((a) => a.screenshots?.length) && acts.find((a) => a.shotError)?.shotError && <div className="tiny muted">No screenshot: {acts.find((a) => a.shotError)!.shotError}</div>}
                                </div>
                            ))(w.activities.filter((a) => d.activityIDs.includes(a.id)))}
                            <span className="mono small">{duration(d.seconds)}</span>
                            <MatterMenu w={w} ids={d.activityIDs} current={g.matter} what={d.name} label="Move…" className="link sitting-dismiss" onMoved={onMoved} />
                            <button type="button" className="link sitting-dismiss" title={`Dismiss ${d.activityIDs.length === 1 ? "this sitting" : `these ${d.activityIDs.length} sittings`}; the rest of the matter stays to review`} onClick={() => void window.lawdie.dismissActivity(d.activityIDs)}>Dismiss</button>
                        </div>
                    ))}
                    {<div className="sitting"><span className="sitting-dot new" aria-hidden="true" /><AddSitting like={g.activityIDs[0]} day={g.startedAt} notify={notify} /></div>}
                </div>
            )}
        </div>
    );
}

/** A stretch of work on no matter yet: the sittings on one document, as one row. Approve waits for a matter; Edit… keeps it with or without one. */
function StretchRow({ w, row, onMoved, match, merged, ticked, onTick, approving, onApprove, onEdit, open, onToggle }: RowProps): ReactNode {
    const st = row.stretch;
    const own = descriptionOf(row.sittings);
    const notify = useNotify();
    const setMatter = useMoveToMatter(w, st.activityIDs, null, own?.text ?? st.name, onMoved);
    return (
        <div data-search-id={row.id}>
            <div className="activity">
                <RowCheck verdict={row.verdict} ticked={ticked} onTick={onTick} />
                <span className="app-icon">▭</span>
                <div className="grow">
                    <Narrative w={w} ids={st.activityIDs} sittings={row.sittings} />
                    <MatterLine row={row}>
                        <Editable initial="" placeholder="Name the matter" label="Matter" maxLength={MATTER_MAX} title="Name the matter for this time; a matter's name you already use puts it on that matter" onSave={(name) => { if (name) setMatter(name); }}>
                            <MatterLabel name={null} />
                        </Editable>
                    </MatterLine>
                    {st.sittings === 1 && <SittingLine items={row.sittings} w={w} />}
                    <Shots names={row.sittings.flatMap((a) => a.screenshots ?? [])} />
                    {w.preferences.captureScreenshots && st.sittings === 1 && !row.sittings[0]?.screenshots?.length && row.sittings[0]?.shotError && <div className="tiny muted">No screenshot: {row.sittings[0].shotError}</div>}
                    <div className="muted tiny meta">
                        <span>{st.app}{st.name !== st.app ? ` · ${st.name}` : ""} · {dayLabel(st.startedAt)} {st.sittings > 1 ? spanLabel(st.startedAt, st.endedAt, st.sittings) : ((ended) => `${clock(st.startedAt)}${ended && !ended.startsWith("switched to ") ? ` · ${ended}` : ""}`)(endedText(st, w.activities))}{meetingWith(row.sittings[0])}{st.document?.path ? ` · ${st.document.path}` : ""}<IdleTag seconds={idleSeconds(row.sittings)} /></span>
                        <TriggerTags triggers={[...new Set(row.sittings.flatMap((a) => a.triggers ?? []))]} />
                        {st.sittings > 1 && <SittingsToggle label={`${st.sittings} sittings`} open={open} onClick={onToggle} />}
                    </div>
                    {st.sittings === 1 && <SittingTimes acts={row.sittings} notify={notify} />}
                    <MergeLine match={match} merged={merged} joins={row.joins} />
                </div>
                <RowTime hours={row.hours} client={row.client} mode={billingModeOf(w.preferences)} sittings={row.sittings} />
                <RowActions w={w} row={row} match={match} what={own?.text ?? st.name} dismissTip="Take this stretch out of review without keeping time." approving={approving} onMoved={onMoved} onApprove={onApprove} onEdit={onEdit} />
            </div>
            {open && st.sittings > 1 && (
                <Sittings all={w.activities} prefs={w.preferences} items={row.sittings} onDismiss={(id) => void window.lawdie.dismissActivity(id)} notify={notify} />
            )}
        </div>
    );
}

/**
 * A delegated email completion prompt: a same-domain colleague emailed an external recipient with the user CC'd.
 * Never starts a clock or bills automatically; links back to earlier preliminary work and asks for judgment.
 */
function DelegationRow({ w, chain, byID }: { w: Workspace; chain: DelegatedChain; byID: Map<string, Activity> }): ReactNode {
    const notify = useNotify();
    const linked = useMemo(
        () => chain.linkedActivityIDs.map((id) => byID.get(id)).filter((a): a is Activity => !!a && a.disposition === "pending"),
        [chain.linkedActivityIDs, byID],
    );
    const linkedSecs = linked.reduce((n, a) => n + entrySeconds(a), 0);
    const defaultMatter = linked.find((a) => a.matter)?.matter ?? "";
    const defaultHours = linkedSecs > 0 ? billed(linkedSecs, incrementOf(w.preferences)) : 0.5;
    const [description, setDescription] = useState(() => defaultDelegationDescription(chain));
    const [matter, setMatter] = useState(defaultMatter);
    const [hours, setHours] = useState(String(defaultHours));
    const [billable, setBillable] = useState(true);
    const [includeLinked, setIncludeLinked] = useState(true);
    const [busy, setBusy] = useState(false);
    const delegateName = chain.delegate.name || chain.delegate.email;
    const recipientsText = chain.recipients.map((r) => r.name || r.email).join(", ");
    const openProjects = w.projects.filter((p) => !p.archived).map((p) => p.name);
    const listId = `delegation-matters-${chain.id}`;

    const keep = async (): Promise<void> => {
        const h = Number(hours);
        if (!description.trim() || !Number.isFinite(h) || h <= 0 || h > 24) {
            notify("Enter a description and valid hours between 0 and 24.");
            return;
        }
        setBusy(true);
        const ok = await window.lawdie.keepDelegation(chain.id, {
            description: description.trim(),
            matter: matter.trim() || null,
            hours: h,
            billable,
            includeLinked: linked.length > 0 && includeLinked,
        });
        setBusy(false);
        if (ok) notify(`Kept ${hoursText(h)} hr${matter.trim() ? ` on ${matter.trim()}` : ""}.`);
        else notify("That entry could not be saved. Try adjusting the hours or matter.");
    };

    const dismiss = async (): Promise<void> => {
        setBusy(true);
        await window.lawdie.dismissDelegation(chain.id);
        setBusy(false);
        notify("Delegated email dismissed as not billable.");
    };

    return (
        <div className="activity delegation-row">
            <span className="app-icon matter-icon" aria-hidden="true">↪</span>
            <div className="grow">
                <div className="row gap wrap">
                    <span className="quiet-tag" title="Same-domain colleague CC completion prompt">Delegated · completed</span>
                    <span className="small strong">{delegateName} sent “{chain.subject}” to {recipientsText}</span>
                    <span className="tiny muted">(you were CC’d) · {dayLabel(chain.sentAt)} {clock(chain.sentAt)}</span>
                    {chain.webLink && <button type="button" className="link tiny" title="Open this email in Outlook." onClick={() => void window.lawdie.openExternal(chain.webLink!)}>Open email</button>}
                </div>
                {chain.preview && <p className="muted tiny delegation-preview">{chain.preview}</p>}
                <div className="tiny muted delegation-links">
                    {chain.instruction && <span>Your instructions: “{chain.instruction.subject}” ({dayLabel(chain.instruction.sentAt)} {clock(chain.instruction.sentAt)}) · </span>}
                    {linked.length > 0 ? (
                        <label className="row gap check" style={{ display: "inline-flex" }} title="Include your earlier captured preliminary sittings in this kept entry.">
                            <input type="checkbox" checked={includeLinked} onChange={(e) => setIncludeLinked(e.target.checked)} />
                            <span>Linked to {linked.length} earlier {linked.length === 1 ? "sitting" : "sittings"} ({duration(linkedSecs)} captured)</span>
                        </label>
                    ) : (
                        <span>No captured sittings matched — enter your time for this work.</span>
                    )}
                </div>
                <div className="delegation-form">
                    <input className="delegation-desc" value={description} placeholder="Describe the work" aria-label="Description" title="Narrative for this entry." onChange={(e) => setDescription(e.target.value)} />
                    <input className="delegation-matter" list={listId} value={matter} placeholder="Matter" aria-label="Matter" title="Matter name or number." onChange={(e) => setMatter(e.target.value)} />
                    <datalist id={listId}>{openProjects.map((n) => <option key={n} value={n} />)}</datalist>
                    <input className="delegation-hours mono" type="number" min="0.05" max="24" step={incrementOf(w.preferences)} value={hours} aria-label="Hours" title="Hours to bill (not copied from your colleague's time)." onChange={(e) => setHours(e.target.value)} />
                    <label className="row gap check tiny" title="Bill this entry to the client."><input type="checkbox" checked={billable} onChange={(e) => setBillable(e.target.checked)} /> Billable</label>
                </div>
            </div>
            <span className="row-actions">
                <button type="button" className="quiet" disabled={busy} title="Dismiss as not billable (such as a routine payment handoff)." onClick={() => void dismiss()}>Not billable</button>
                <button type="button" className="primary" disabled={busy || !description.trim()} title="Keep this entry with your chosen hours and narrative." onClick={() => void keep()}>Keep entry</button>
            </span>
        </div>
    );
}

/** Time the AI or the person called personal, every day of it in one row: dismissed in one go, or an item sent back to review. Never kept. */
function PersonalRow({ groups, open, onToggle }: { groups: MatterGroup[]; open: boolean; onToggle: () => void }): ReactNode {
    const items = groups.flatMap((g) => g.documents.map((d) => ({ ...d, day: g.startedAt })));
    const seconds = groups.reduce((n, g) => n + g.seconds, 0);
    return (
        <div>
            <div className="activity">
                <span className="app-icon muted" aria-hidden="true">⌂</span>
                <div className="grow">
                    <div className="small strong">{PERSONAL}</div>
                    <div className="muted tiny meta">
                        <span>Not work: never kept, billed or synced.</span>
                        <SittingsToggle label={`${items.length} ${items.length === 1 ? "item" : "items"}`} open={open} onClick={onToggle} />
                    </div>
                </div>
                <span className="mono">{duration(seconds)}</span>
                <button type="button" className="quiet" title="Take all the personal time out of review. It is never kept." onClick={() => void window.lawdie.dismissActivity(groups.flatMap((g) => g.activityIDs))}>Dismiss all</button>
            </div>
            {open && (
                <div className="sittings">
                    {items.map((d) => (
                        <div className="sitting" key={`${d.day}\n${d.app}\n${d.name}`}>
                            <span className="sitting-dot" aria-hidden="true" />
                            <span className="small">{d.name}</span>
                            <span className="tiny muted">{d.app} · {dayLabel(d.day)}</span>
                            <span className="grow" />
                            <span className="mono small">{duration(d.seconds)}</span>
                            <button type="button" className="link sitting-dismiss" title="It is work: back to review" onClick={() => void window.lawdie.setMatter(d.activityIDs, null)}>Not personal</button>
                        </div>
                    ))}
                </div>
            )}
        </div>
    );
}

const summaryTitle = (x: SittingSummary): string => `What this sitting was: Kiwi's AI read ${x.screenshot ? "what was captured and a screenshot of it" : "what was captured"}.`;

/** Kiwi's one-line summaries of the sittings under an item or row (src/shared/summaries.ts), each distinct one once. */
/**
 * A sitting's line (2026-11-22): "Switched to Excel — what it was", the summary (✦, Kiwi's) or else the text capture read
 * of it; with nothing to say, which switches in Settings → Capture would have said it. `w` or `prefs` gives the switches.
 */
function SittingLine({ items, w, prefs = w?.preferences }: { items: readonly Activity[]; w?: Workspace; prefs?: Workspace["preferences"] }): ReactNode {
    const line = sittingLine(items);
    if (!line.lead) return null;
    const hint = prefs ? captureHint(prefs, items) : [];
    const shot = items.some((a) => a.summary?.screenshot);
    const tip = line.fromText ? "What capture read on the screen of this sitting." : summaryTitle({ text: line.what[0] ?? "", source: "kiwi", ...(shot ? { screenshot: true as const } : {}) });
    return (
        <>
            {line.what.length ? line.what.map((t, n) => (
                <div key={t} className="small sitting-line" title={tip}>{n === 0 && <strong>{line.lead}</strong>}<span className={line.fromText ? "sitting-text" : "sitting-what"}>{n === 0 ? " — " : "— "}{!line.fromText && <span className="ai-mark" aria-hidden="true">✦ </span>}{t}</span></div>
            )) : <div className="small sitting-line"><strong>{line.lead}</strong></div>}
            {hint.length > 0 && <div className="tiny muted capture-hint" title="Settings → Capture">Turn on {hint.join(", ").replace(/, ([^,]*)$/, " and $1")} in Settings → Capture to see what this was.</div>}
        </>
    );
}


const TRIGGER_LABELS: Record<ActivityTrigger, { label: string; tip: string }> = {
    saved: { label: "Saved", tip: "A document save happened during this sitting." },
    composed: { label: "Composed", tip: "You were composing or replying to an email." },
    sent: { label: "Sent", tip: "This composed email was sent." },
};

function TriggerTags({ triggers }: { triggers?: readonly ActivityTrigger[] }): ReactNode {
    if (!triggers?.length) return null;
    return <>{triggers.map((t) => <span key={t} className="quiet-tag" title={TRIGGER_LABELS[t].tip}>{TRIGGER_LABELS[t].label}</span>)}</>;
}

/** The sittings inside a stretch or a kept entry as a timeline: each sitting on the rail,
 *  the time away between two of them named, consecutive brief glances folded into one line,
 *  and, while a stretch is still under review, a Dismiss on each that drops it from the stretch. */
function Sittings({ items, all, prefs, onDismiss, notify }: { items: (Interval & { id?: string; endedBy?: string; endedTo?: string; seconds?: number })[]; all?: readonly Activity[]; prefs?: Workspace["preferences"]; onDismiss?: (id: string) => void; notify?: (text: string) => void }): ReactNode {
    const [expandedBrief, setExpandedBrief] = useState<Record<number, boolean>>({});
    const byID = useMemo(() => new Map((all ?? []).map((a) => [a.id, a])), [all]);
    const folded = useMemo(() => foldBriefSittings(items, (item) => {
        const a = item.id ? byID.get(item.id) : undefined;
        const secs = (Date.parse(item.endedAt) - Date.parse(item.startedAt)) / 1000;
        return !!a && secs < SUMMARY_MIN_SECONDS && !a.summary && !(a.screenshots?.length) && !(a.triggers?.length);
    }), [items, byID]);
    const renderItem = (i: Interval & { id?: string; endedBy?: string; endedTo?: string; seconds?: number }, prev: (Interval & { id?: string; endedBy?: string; endedTo?: string }) | undefined, key: string | number): ReactNode => {
        const away = prev ? (Date.parse(i.startedAt) - Date.parse(prev.endedAt)) / 1000 : 0;
        const a = i.id ? byID.get(i.id) : undefined;
        const ended = i.endedBy ? endedText(i, all) : "";
        return (
            <div key={key}>
                {prev && away >= 30 && <div className="sitting-gap"><span className="sitting-rail" aria-hidden="true" /><span className="tiny muted">{duration(away)} away</span></div>}
                <div className="sitting">
                    <span className="sitting-dot" aria-hidden="true" />
                    {a && notify ? <TimeEdit a={a} notify={notify} /> : <span className="small">{clock(i.startedAt)}–{clock(i.endedAt)}</span>}
                    {a ? (
                        <span className="grow item-body">
                            <SittingLine items={[a]} prefs={prefs} />
                            {a.triggers?.length ? <div><TriggerTags triggers={a.triggers} /></div> : null}
                            {ended && !ended.startsWith("switched to ") && <span className="tiny muted">{ended}</span>}
                            <Shots names={a.screenshots} max={3} />
                            {prefs?.captureScreenshots && !(a.screenshots?.length) && a.shotError && <div className="tiny muted">No screenshot: {a.shotError}</div>}
                        </span>
                    ) : <>{ended && <span className="tiny muted">{ended}</span>}<span className="grow" /></>}
                    <span className="mono small">{duration(i.seconds ?? (Date.parse(i.endedAt) - Date.parse(i.startedAt)) / 1000)}</span>
                    {onDismiss && i.id && <button type="button" className="link sitting-dismiss" title="Drop this sitting from the stretch." onClick={() => onDismiss(i.id as string)}>Dismiss</button>}
                </div>
            </div>
        );
    };
    const lastOf = (entry: (typeof folded)[number] | undefined): (Interval & { id?: string; endedBy?: string; endedTo?: string }) | undefined =>
        !entry ? undefined : entry.kind === "item" ? entry.item : entry.items[entry.items.length - 1];
    return (
        <div className="sittings">
            {folded.map((entry, n) => {
                const prev = lastOf(folded[n - 1]);
                if (entry.kind === "item") return renderItem(entry.item, prev, entry.item.id ?? n);
                const open = !!expandedBrief[n];
                const first = entry.items[0];
                const last = entry.items[entry.items.length - 1];
                const away = prev ? (Date.parse(first.startedAt) - Date.parse(prev.endedAt)) / 1000 : 0;
                return (
                    <div key={`brief-${first.id ?? n}`}>
                        {!open && prev && away >= 30 && <div className="sitting-gap"><span className="sitting-rail" aria-hidden="true" /><span className="tiny muted">{duration(away)} away</span></div>}
                        {!open ? (
                            <div className="sitting brief-fold">
                                <span className="sitting-dot muted" aria-hidden="true" />
                                <button type="button" className="link small grow" title="Show each brief look in this group." onClick={() => setExpandedBrief((s) => ({ ...s, [n]: true }))}>{entry.items.length} brief looks · {clock(first.startedAt)}–{clock(last.endedAt)} ▸</button>
                                <span className="mono small">{duration(entry.seconds)}</span>
                            </div>
                        ) : (
                            <>
                                <div className="sitting brief-fold">
                                    <span className="sitting-dot muted" aria-hidden="true" />
                                    <button type="button" className="link small grow" title="Collapse these brief looks." onClick={() => setExpandedBrief((s) => ({ ...s, [n]: false }))}>Hide {entry.items.length} brief looks ▾</button>
                                </div>
                                {entry.items.map((item, k) => renderItem(item, k === 0 ? prev : entry.items[k - 1], item.id ?? `${n}-${k}`))}
                            </>
                        )}
                    </div>
                );
            })}
        </div>
    );
}

/** "HH:MM" in local time, and back onto the stretch's day (an end before the start rolls to the next day). */

function KeepSheet({ w, stretch, matter: suggested, initialDescription, projects, sittings, keep = (ids, input) => window.lawdie.keepActivity(ids, input), sample = false, onClose }: { w: Workspace; stretch: Stretch; matter: string | null; initialDescription: string; projects: string[]; sittings: Activity[]; keep?: (ids: string[], input: KeepInput) => Promise<boolean>; sample?: boolean; onClose: () => void }): ReactNode {
    const notify = useNotify();
    // What the sheet opens with and what it derives are src/shared/keep.ts, which Approve keeps from too.
    const [opening] = useState(() => keepStart(w, stretch, sittings, suggested, initialDescription));
    const [matter, setMatter] = useState(opening.matter);
    // The client's rules want one task per entry: when this stretch is one captured task, its narrative and codes from capture.
    const single = useMemo(() => singleOf(w, stretch, sittings, matter), [w, stretch, sittings, matter]);
    const [description, setDescription] = useState(opening.description);
    const [billable, setBillable] = useState(opening.billable);
    const [startText, setStartText] = useState(opening.startText);
    const [endText, setEndText] = useState(opening.endText);
    const [hoursSet, setHoursSet] = useState<number | null>(opening.hoursSet);
    // What is in the Hours box while it is being typed in, so it can be emptied on the way to a new figure.
    const [hoursTyping, setHoursTyping] = useState<string | null>(null);
    const [codes, setCodes] = useState<{ taskCode?: string; activityCode?: string }>(opening.codes);
    const [rate, setRate] = useState<number | null>(opening.rate);
    const [lines, setLines] = useState<PlanLine[] | null>(null);
    const [foldTarget, setFoldTarget] = useState<string | null>(null);
    const [problem, setProblem] = useState<string | null>(null);
    const [leaveOutIdle, setLeaveOutIdle] = useState(opening.leaveOutIdle);
    // A cleared time box is "" (the browser's time input): `missingTime` says so, rather than show 0s.
    const { rc, missingTime, imported, span, idle, left, alreadyKept, preview, previewSeconds, hours, plan, draft, sameDay, check, asDrafted, input, start, end, changed } = keepPreview(w, stretch, sittings, { matter, description, billable, startText, endText, leaveOutIdle, hoursSet, codes, rate }, single);
    // The entry kept the same day on this matter that Approve merges this time into (keepOrMerge), if any.
    const mergeInto = sample ? null : sameDayEntry(w, stretch.activityIDs, matter.trim() || null);
    const onFix = (fix: Fix): void => {
        if (fix.split) { setLines(plan); return; }
        if (fix.foldInto) setFoldTarget(fix.foldInto);
        const next = applyFix(draft, fix);
        setDescription(next.description); setHoursSet(next.hours); setCodes({ taskCode: next.taskCode, activityCode: next.activityCode }); setBillable(next.billable); setRate(next.hourlyRate);
    };
    const drafted = (text: string, from: string | undefined): { drafted?: DraftSource } => (from && text.trim() === from ? { drafted: "capture" } : {});
    // The times that make up this row, folded away until asked for (2026-12-31: four lines of them filled the sheet). A line
    // that is some of the row's sittings, whole, can be dismissed from here; the row is then another row, so the sheet closes.
    const [timesOpen, setTimesOpen] = useState(false);
    const times = sittingLines(intervals(preview ?? { startedAt: stretch.startedAt, endedAt: stretch.endedAt })).map((t, n) => {
        const ids = sample ? null : lineSittings(t, sittings);
        return ids && ids.length < stretch.activityIDs.length ? { ...t, id: String(n), ids } : t;
    });
    const listsTimes = (stretch.sittings > 1 || (left?.length ?? 0) > 1 || alreadyKept > 0) && !rc.book && times.length > 0;
    const dismissLine = async (n: string): Promise<void> => {
        const t = times[Number(n)];
        if (!t || !("ids" in t)) return;
        if (await window.lawdie.dismissActivity(t.ids)) { notify(`Dismissed ${clock(t.startedAt)}–${clock(t.endedAt)}. The rest of the row is still in To review.`); onClose(); }
        else setProblem("That time could not be dismissed. Try again.");
    };
    /** Delete (2026-12-31: "a Delete option" for time that should not be there at all): the whole row is dismissed, as its Dismiss does. */
    const remove = async (): Promise<void> => {
        if (sample) { notify("On a real row, Delete takes this time out of review without keeping it. The sample deletes nothing."); onClose(); return; }
        if (!confirm("Delete this time? It leaves To review and is not kept.")) return;
        if (await window.lawdie.dismissActivity(stretch.activityIDs)) { notify("Deleted. It is listed under Activity → Dismissed."); onClose(); }
        else setProblem("That time could not be deleted. Try again.");
    };
    /**
     * Save (2026-11-18: "edit should just save the changes", not keep): what was changed goes back onto the row, which
     * stays in To review. A row carries its matter, description, typed hours and, for one sitting, its times; what only
     * an entry can hold (billable, idle left out, codes, a rate, trimming several sittings) applies only at Approve, and
     * the toast says so.
     */
    const saveRow = async (): Promise<void> => {
        if (sample) { notify("On a real row, Save puts your changes on the row and leaves it in To review. The sample saves nothing."); onClose(); return; }
        const ids = stretch.activityIDs;
        const named = matter.trim();
        const matterChanged = named !== opening.matter.trim();
        const timesHere = changed && !missingTime && sittings.length === 1 && !imported && !sittings[0].ownerID.startsWith("calendar:");
        const later = [
            ...(changed && !timesHere && !missingTime ? ["the times"] : []),
            ...(billable !== opening.billable ? ["billable"] : []),
            ...(leaveOutIdle !== opening.leaveOutIdle ? ["leaving out idle"] : []),
            ...((codes.taskCode ?? "") !== (opening.codes.taskCode ?? "") || (codes.activityCode ?? "") !== (opening.codes.activityCode ?? "") ? ["the codes"] : []),
            ...(rate !== opening.rate ? ["the rate"] : []),
        ];
        if (hoursSet !== null && !(hoursSet > 0)) { setProblem("Enter hours above 0, or empty the Hours box to use the captured time."); return; }
        let ok = true;
        if (description.trim() && description.trim() !== opening.description.trim()) ok = (await window.lawdie.describeActivities(ids, description.trim())) && ok;
        if (hoursSet !== opening.hoursSet) ok = (await window.lawdie.setRowHours(ids, hoursSet)) && ok;
        if (timesHere) ok = (await window.lawdie.editActivityTime(sittings[0].id, new Date(start).toISOString(), new Date(end).toISOString())) && ok;
        if (matterChanged) {
            const target = !named ? null : existingMatter(w, named) ?? named;
            ok = (await window.lawdie.setMatter(ids, target)) && ok;
        }
        if (!ok) { setProblem("Some of that could not be saved. Check the times, then try again."); return; }
        notify(later.length ? `Saved to the row. ${later.join(", ").replace(/, ([^,]*)$/, " and $1").replace(/^./, (c) => c.toUpperCase())} ${later.length === 1 ? "applies" : "apply"} only when you approve.` : "Saved to the row. It stays in To review until you approve it.");
        onClose();
    };
    // One keep per press: a double click or a second Enter never sends it twice.
    const sending = useRef(false);
    const save = async (): Promise<void> => { if (sending.current) return; sending.current = true; try { await send(); } finally { sending.current = false; } };
    const send = async (): Promise<void> => {
        if (missingTime && !lines) return;
        if (lines) {
            if (lines.some((l) => !l.draft.description.trim())) { setProblem("Add a narrative to every line."); return; }
            const ok = await window.lawdie.keepLines(lines.map((l, n) => ({ activityIDs: l.activityIDs, input: { description: l.draft.description, projectID: null, matter: matter.trim() || null, sittings: l.sittings, leaveOutIdle, billable: l.draft.billable, hours: l.draft.hours, taskCode: l.draft.taskCode, activityCode: l.draft.activityCode, hourlyRate: l.draft.hourlyRate, ...drafted(l.draft.description, plan[n]?.draft.description) }, foldInto: l.foldInto ?? null })));
            if (ok) {
                const folded = lines.filter((l) => l.foldInto).map((l) => w.entries.find((e) => e.id === l.foldInto)?.description).filter((d): d is string => !!d);
                const rest = lines.length - folded.length;
                if (folded.length) notify(`Merged into your kept entry ${folded.map((d) => `“${d}”`).join(" and ")}.${rest ? ` ${rest === 1 ? "The other line was" : `The other ${rest} lines were`} kept as ${rest === 1 ? "its own entry" : "their own entries"}.` : ""}`, 10000);
                onClose();
            } else setProblem("Those entries could not be saved. They may overlap time you already kept.");
            return;
        }
        // Merging into a kept entry needs no description: left empty, the entry keeps its own.
        if (!description.trim() && !foldTarget && !mergeInto) { setProblem("Add a description."); return; }
        if (!preview) { setProblem(alreadyKept > 0 ? "All of this time is already kept. Dismiss it instead." : span ? "All of this time was idle. Dismiss it instead." : "No captured time falls between those times."); return; }
        // Folded into the day's email entry: the sittings join that entry, which takes the summed hours.
        // Time on a matter that already has an entry kept that day merges into it (keepOrMerge in the main process); the toast says so.
        const joins = foldTarget ? null : mergeInto;
        const ok = foldTarget ? await window.lawdie.keepLines([{ activityIDs: stretch.activityIDs, input, foldInto: foldTarget }]) : await keep(stretch.activityIDs, input);
        if (ok && joins) notify(`Merged into “${joins.description}”, already kept on ${input.matter ?? "this matter"} that day.`, 10000);
        if (ok && foldTarget) notify(`Merged into your kept entry “${w.entries.find((e) => e.id === foldTarget)?.description ?? "for the day"}”. Its hours now include this time.`, 10000);
        if (ok) onClose();
        else setProblem("That could not be saved. It may overlap time you already kept.");
    };
    return (
        <div className="scrim" onClick={onClose}>
            <form className={"sheet" + (lines || rc.book ? " wide" : "")} data-tour="keep-sheet" onClick={(e) => e.stopPropagation()} onSubmit={(e) => { e.preventDefault(); void save(); }}>
                <Heading eyebrow={imported ? "From captured activity" : "From desktop activity"} title={lines ? `Keep ${lines.length} entries` : "Edit time"} subtitle={lines ? `${matter}: one entry per task, each with its captured time.` : suggested ? `${stretch.sittings} ${stretch.sittings === 1 ? "sitting" : "sittings"} on ${suggested}, in ${stretch.app}.` : stretch.sittings > 1 ? `${stretch.sittings} sittings on one document, kept as one entry.` : "Review this activity and choose where it belongs."} />
                {lines ? (
                    <>
                        <SplitLines lines={lines} setLines={setLines} c={{ ...rc, sameDay }} sameDay={sameDay} />
                        {problem && <p className="danger small">{problem}</p>}
                        <div className="row between">
                            <span className="mono accent big">{hoursText(lines.reduce((n, l) => n + l.draft.hours, 0))} h</span>
                            <span className="row gap"><button type="button" className="quiet" title="Go back to one entry for the whole stretch." onClick={() => setLines(null)}>Back</button><button type="submit" className="primary" title="Save each line as its own time entry.">Keep {lines.length} entries</button></span>
                        </div>
                    </>
                ) : (
                    <>
                        <label className="field"><span className="eyebrow">Matter{suggested ? " · suggested" : ""}</span><input list="matter-names" value={matter} placeholder="Which matter is this? Leave empty for none." title="The matter this time is billed to." onChange={(e) => setMatter(e.target.value)} /></label>
                        <datalist id="matter-names">{projects.map((p) => <option key={p} value={p} />)}</datalist>
                        <label className="field"><span className="eyebrow">Description{asDrafted ? (stretch.draft?.source === "capture" || single ? " · drafted from capture" : ` · drafted by AI${stretch.draft!.source === "sample" ? " (sample)" : ""}`) : ""}</span><input autoFocus value={description} placeholder={mergeInto ? `Leave empty to keep “${mergeInto.description}”, or add what this time was.` : undefined} title={mergeInto ? "This time merges into the entry kept on this matter the same day. What you write here is added to its description; left empty, the description stays as it is." : "The narrative the client sees; the rules check it as you type."} onChange={(e) => setDescription(e.target.value)} /></label>
                        <div className="row gap">
                            <label className="field"><span className="eyebrow">Start · {dayLabel(stretch.startedAt)}</span><input type="time" value={startText} title="When the work started." onChange={(e) => setStartText(e.target.value)} /></label>
                            <label className="field"><span className="eyebrow">End</span><input type="time" value={endText} title="When the work ended." onChange={(e) => setEndText(e.target.value)} /></label>
                            {/* Always offered (2026-11-18: "I'd rather put in what I want to bill than do time math"): typed hours are kept as typed; emptied, the captured time rounded up again. */}
                            <label className="field"><span className="eyebrow">Hours{hoursSet !== null ? " · yours" : ""}</span><input type="number" step={incrementOf(w.preferences)} min="0" value={hoursTyping ?? String(hoursSet ?? hours)} onBlur={() => setHoursTyping(null)} title={hoursSet !== null ? "The hours you typed are what is billed. Empty the box to go back to the captured time, rounded up." : `Billed hours: the captured time rounded up to the ${rc.book ? "client's increment" : BILLING_MODES[billingModeOf(w.preferences)].unit}. Type the hours you want to bill instead.`} onChange={(e) => { const v = e.target.value; setHoursTyping(v); setHoursSet(v === "" || !Number.isFinite(Number(v)) || Number(v) < 0 ? null : Number(v)); }} /></label>
                            {rc.book && <label className="field"><span className="eyebrow">Task</span><input value={codes.taskCode ?? ""} placeholder="P500" title="UTBMS task code for this entry." onChange={(e) => setCodes({ ...codes, taskCode: e.target.value.toUpperCase() })} /></label>}
                            {rc.book && <label className="field"><span className="eyebrow">Activity</span><input value={codes.activityCode ?? ""} placeholder="A103" title="UTBMS activity code for this entry." onChange={(e) => setCodes({ ...codes, activityCode: e.target.value.toUpperCase() })} /></label>}
                            <label className="row gap check" title="Bill this time to the client."><input type="checkbox" checked={billable} title="Bill this time to the client." onChange={(e) => setBillable(e.target.checked)} /> Billable</label>
                        </div>
                        {idle >= 60 && <label className="row gap check" title="Keep this time without the stretches that had no mouse or keyboard input."><input type="checkbox" checked={leaveOutIdle} title="Keep this time without the stretches that had no mouse or keyboard input." onChange={(e) => setLeaveOutIdle(e.target.checked)} /> Leave out {duration(idle)} idle (no mouse or keyboard for {IDLE_FLAG_SECONDS / 60} minutes or more)</label>}
                        {alreadyKept > 0 && preview && <p className="small">{duration(alreadyKept)} of this is already in time you kept or under the running timer. It is left out; the rest is kept.</p>}
                        <RulesCheck draft={draft} c={check} onFix={onFix} />
                        {listsTimes && <div><SittingsToggle label={`${times.length} ${times.length === 1 ? "time" : "times"}`} open={timesOpen} what="the times in this row" onClick={() => setTimesOpen((o) => !o)} /></div>}
                        {listsTimes && timesOpen && <Sittings items={times} onDismiss={(n) => void dismissLine(n)} />}
                        {!rc.book && <p className="muted tiny">{stretch.sittings > 1 ? "Only the sittings count; narrowing the times trims them, and time in other apps between them stays free to keep on its own." : imported ? "Imported time stays within the captured intervals. Any portion you leave out is treated as reviewed." : "Change the times if the work ran longer than what was captured."}</p>}
                        {problem && <p className="danger small">{problem}</p>}
                        {missingTime && <p className="danger small">Enter a {!startText ? "start" : "end"} time.</p>}
                        <div className="row between">
                            <span className="mono accent big">{missingTime ? "—" : hr(hours)}</span>
                            <span className="row gap"><button type="button" className="quiet danger" title="Take this time out of review without keeping it." onClick={() => void remove()}>Delete</button><button type="button" className="quiet" title="Close without saving anything." onClick={onClose}>Cancel</button><button type="button" className="quiet save-row" title="Put these changes on the row and leave it in To review." onClick={() => void saveRow()}>Save</button><button type="submit" className="primary" disabled={missingTime} title={missingTime ? "Enter both times first." : "Keep this as one time entry: it leaves To review."}>Approve</button></span>
                        </div>
                    </>
                )}
            </form>
        </div>
    );
}

// ---------------------------------------------------------------------------

const money = (n: number): string => n.toLocaleString([], { style: "currency", currency: "USD", maximumFractionDigits: 0 });
/** `tracked` and `billable` are billed hours: the sum of the entries' own. */
type MatterStats = { tracked: number; billable: number; value: number; entries: TimeEntry[] };
/** An entry that goes on the bill: kept as billable, not a suggestion, a flag or a dismissal still waiting for Rosa. */
const onBill = (e: TimeEntry): boolean => e.billable && (!e.status || e.status === "draft");
/** What a matter's kept time came to inside [start, end): all its time, the time that goes on the bill, and that
 *  time's value as the bill prices it at standard rates (`amounts`, from applyRules), so it agrees with the Time page. */
function statsFor(w: Workspace, projectID: string | null, start: number, end: number, amounts: ReadonlyMap<string, number>, admin = false): MatterStats {
    // Non-billable admin is on no matter but is not "No matter": it has its own line (`admin`).
    const entries = w.entries.filter((e) => (admin ? !!e.admin : e.projectID === projectID && !e.admin) && Date.parse(e.startedAt) < end && Date.parse(e.endedAt) > start).sort((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt));
    let tracked = 0, billable = 0, value = 0;
    for (const e of entries) {
        const hours = hoursWithin(e, start, end);
        tracked += hours;
        if (onBill(e)) { billable += hours; value += amounts.get(e.id) ?? 0; }
    }
    return { tracked: Math.round(tracked * 100) / 100, billable: Math.round(billable * 100) / 100, value: Math.round(value * 100) / 100, entries };
}
const MATTER_RANGES = RANGES.filter((r) => r.key !== "custom");

function MatterLinks({ w }: { w: Workspace }): ReactNode {
    const [localID, setLocalID] = useState("");
    const [remoteID, setRemoteID] = useState("");
    if (!w.feed?.matters.length) return null;
    const names = [...w.projects.filter((p) => !p.archived).map((p) => ({ id: p.id, name: p.name })), ...[...new Set(w.activities.filter((a) => a.disposition === "pending" && a.matter && a.matter !== PERSONAL && !a.kiwiProjectID && !w.projects.some((p) => p.name === a.matter)).map((a) => a.matter!))].map((name) => ({ id: `name:${name}`, name }))];
    return <Panel><h3>Kiwi matter links</h3>
        {w.feed.joins.filter((j) => j.status !== "declined").map((j) => {
            const remote = w.feed!.matters.find((m) => m.id === j.kiwi_project_id);
            const local = names.find((p) => p.id === j.local_id)?.name ?? j.before?.name ?? j.local_id.replace(/^name:/, "");
            return <div key={j.local_id} className="row between wrap gap" style={{ marginBottom: 12 }}>
                <div><p className="small">{local} {j.status === "joined" ? "is linked to" : "— same as"} {remote?.name ?? "a Kiwi matter"}{j.status ? "" : "?"}</p>{j.reason && <p className="muted tiny">{j.reason}</p>}</div>
                {j.status === "joined" ? <button className="quiet" type="button" onClick={() => void window.lawdie.undoJoin(j.local_id)}>Undo join</button> : <span className="row gap"><button className="quiet" type="button" onClick={() => void window.lawdie.declineJoin(j.local_id)}>Keep separate</button><button className="primary" type="button" onClick={() => void window.lawdie.joinMatter(j.local_id, j.kiwi_project_id)}>Join</button></span>}
            </div>;
        })}
        <div className="row gap wrap">
            <label className="field"><span className="eyebrow">Local matter</span><select value={localID} onChange={(e) => setLocalID(e.target.value)}><option value="">Choose a matter</option>{names.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
            <label className="field"><span className="eyebrow">Same as Kiwi matter</span><select value={remoteID} onChange={(e) => setRemoteID(e.target.value)}><option value="">Choose a Kiwi matter</option>{w.feed.matters.map((m) => <option key={m.id} value={m.id}>{m.name}{m.cm_number ? ` · ${m.cm_number}` : ""}</option>)}</select></label>
            <button className="quiet" type="button" disabled={!localID || !remoteID} onClick={() => void window.lawdie.joinMatter(localID, remoteID)}>Join matters</button>
        </div><p className="muted tiny">High-confidence matches join automatically. Other matches wait for your choice. Your chosen names are kept.</p>
    </Panel>;
}

function MattersView({ w, now, onReview, focus = null, onFocused = () => undefined }: { w: Workspace; now: number; onReview: () => void; focus?: Focus<"matters"> | null; onFocused?: () => void }): ReactNode {
    const [range, setRange] = useKept<RangeKey>("matters.range", "week");
    const [selected, setSelected] = useKept<string | null>("matters.selected", null);
    // A matter found by search (or an invoice's matter): its page, from the top.
    useEffect(() => {
        if (!focus) return;
        setSelected(focus.project);
        onFocused();
        document.querySelector(".page")?.scrollTo(0, 0);
    }, [focus?.n]); // eslint-disable-line react-hooks/exhaustive-deps
    const [showArchived, setShowArchived] = useKept("matters.archived", false);
    const { start, end, label } = rangeBounds(range, now, "", "");
    const { groups } = useMemo(() => inboxOf(w.activities), [w.activities]);
    const waiting = (name: string): MatterGroup[] => groups.filter((g) => g.matter.toLowerCase() === name.trim().toLowerCase());
    // Every settled entry's amount on the bill at standard rates: what the Time page's Generic total adds up.
    const amounts = useMemo(() => {
        const m = new Map<string, number>();
        for (const l of applyRules(w, null, "generic").lines) m.set(l.entryId, (m.get(l.entryId) ?? 0) + l.amount);
        return m;
    }, [w]);
    const rows = w.projects.map((p) => ({ p, stats: statsFor(w, p.id, start, end, amounts), waiting: waiting(p.name) }));
    // The order picked (also the Matter menu's): most recently approved, by name, or most time. On this page "most used" is
    // the time in the range shown first, so the list agrees with its Tracked column, then all time.
    const order = matterOrderOf(w.preferences);
    const use = useMemo(() => matterUse(w), [w]);
    const [adding, setAdding] = useState(false);
    const sorted = orderMatters(rows.filter((r) => !r.p.archived), (r) => r.p.name, use, order);
    const open = order === "used" ? sorted.sort((a, b) => b.stats.tracked - a.stats.tracked) : sorted;
    const archived = rows.filter((r) => r.p.archived).sort((a, b) => a.p.name.localeCompare(b.p.name));
    const none = statsFor(w, null, start, end, amounts);
    const admin = statsFor(w, null, start, end, amounts, true);
    const total = open.reduce((n, r) => n + r.stats.value, 0);
    const billable = open.reduce((n, r) => n + r.stats.billable, 0);
    const chosen = selected === "none" ? null : w.projects.find((p) => p.id === selected);
    const rangeTabs = (
        <div className="segmented" role="tablist" aria-label="Range">
            {MATTER_RANGES.map((r) => <button key={r.key} type="button" role="tab" aria-selected={range === r.key} className={range === r.key ? "active" : ""} title={`Show matters for ${r.label.toLowerCase()}.`} onClick={() => setRange(r.key)}>{r.label}</button>)}
        </div>
    );
    if (selected && (chosen || selected === "none")) {
        return <MatterDetail key={selected} w={w} project={chosen ?? null} stats={chosen ? statsFor(w, chosen.id, start, end, amounts) : none} waiting={chosen ? waiting(chosen.name) : []} label={label} rangeTabs={rangeTabs} now={now} onBack={() => setSelected(null)} onReview={onReview} />;
    }
    const row = ({ p, stats, waiting: list }: (typeof rows)[number]) => (
        <button type="button" key={p.id} className={"matter-row" + (p.archived ? " archived" : "")} title="Open this matter's time, rate and settings." onClick={() => setSelected(p.id)}>
            <span className="app-icon matter-icon" aria-hidden="true">§</span>
            <span className="matter-name">
                <span className="small strong">{p.name}</span>
                <span className="muted tiny">{p.client || "No client"} · {p.hourlyRate ? `${money(p.hourlyRate)}/h` : "No rate set"}</span>
            </span>
            <span className="mono small">{hr(stats.tracked)}</span>
            <span className="mono small">{hr(stats.billable)}</span>
            <span className="mono small">{dollars(stats.value)}</span>
            <span className="tiny">{list.length ? <span className="waiting">{list.length} to review</span> : null}</span>
        </button>
    );
    return (
        <>
            <Heading eyebrow={label} title="Your matters." />
            <MatterLinks w={w} />
            <div className="row between wrap gap">{rangeTabs}<span className="row gap wrap">{open.length > 1 && <MatterOrderPicker order={order} />}<button type="button" className="primary new-matter" title="Add a matter before any time is kept on it." onClick={() => setAdding(true)}>New matter</button></span></div>
            {adding && <NewMatterSheet onClose={() => setAdding(false)} onMade={(id) => { setAdding(false); setSelected(id); }} />}
            <div className="metrics">
                <Metric label="Billable value" value={dollars(total)} detail={((n) => `${hr(Math.round(billable * 100) / 100)} billable across ${n} ${n === 1 ? "matter" : "matters"}`)(open.filter((r) => r.stats.tracked > 0).length)} />
                <Metric label="Open matters" value={String(open.length)} detail={archived.length ? `${archived.length} archived` : "Made here, or when you keep time on a matter"} />
                <Metric label="No matter" value={cardTime(none.tracked)} detail={none.entries.length ? `${none.entries.length} ${none.entries.length === 1 ? "entry" : "entries"} kept without one` : "Everything kept is on a matter"} />
            </div>
            <Panel tour="matters">
                <div className="matter-row head eyebrow" aria-hidden="true"><span /><span>Matter</span><span>Tracked</span><span>Billable</span><span>Value</span><span>Review</span></div>
                {open.length === 0 && <Empty title="No matters yet." detail="Add one with New matter, or keep time from the Activity inbox with a matter named, and it appears here with its time and rate." />}
                {open.map(row)}
                {none.entries.length > 0 && (
                    <button type="button" className="matter-row" title="Open the time kept without a matter." onClick={() => setSelected("none")}>
                        <span className="app-icon muted" aria-hidden="true">·</span>
                        <span className="matter-name"><span className="small strong muted">No matter</span><span className="muted tiny">Kept without a matter</span></span>
                        <span className="mono small">{hr(none.tracked)}</span>
                        <span className="mono small">{hr(none.billable)}</span>
                        <span className="mono small">{dollars(none.value)}</span>
                        <span />
                    </button>
                )}
                {admin.entries.length > 0 && (
                    <div className="matter-row admin-row" title={ADMIN_GROUP_TIP}>
                        <span className="app-icon muted" aria-hidden="true">·</span>
                        <span className="matter-name"><span className="small strong muted">{ADMIN}</span><span className="muted tiny">Internal time · never billed, exported or synced</span></span>
                        <span className="mono small">{hr(admin.tracked)}</span>
                        <span className="mono small">{hr(0)}</span>
                        <span className="mono small">{dollars(0)}</span>
                        <span />
                    </div>
                )}
                {archived.length > 0 && <button type="button" className="link" title={showArchived ? "Hide the archived matters." : "Show the archived matters."} onClick={() => setShowArchived(!showArchived)}>{showArchived ? "▾" : "▸"} {archived.length} archived</button>}
                {showArchived && archived.map(row)}
            </Panel>
        </>
    );
}

function MatterDetail({ w, project: p, stats, waiting, label, rangeTabs, now, onBack, onReview }: { w: Workspace; project: Project | null; stats: MatterStats; waiting: MatterGroup[]; label: string; rangeTabs: ReactNode; now: number; onBack: () => void; onReview: () => void }): ReactNode {
    const [name, setName] = useState(p?.name ?? "");
    const [client, setClient] = useState(p?.client ?? "");
    const [rate, setRate] = useState(p ? String(p.hourlyRate) : "");
    const [number, setNumber] = useState(p?.matterNumber ?? "");
    const [billTo, setBillTo] = useState(p?.billTo?.join("\n") ?? "");
    const [codeSet, setCodeSet] = useState<string>(p?.codeSet ?? "");
    const [into, setInto] = useState("");
    const billToLines = billTo.split("\n").map((l) => l.trim()).filter(Boolean);
    const changed = !!p && (name !== p.name || client !== p.client || Number(rate) !== p.hourlyRate || number.trim() !== (p.matterNumber ?? "") || billToLines.join("\n") !== (p.billTo ?? []).join("\n") || codeSet !== (p.codeSet ?? ""));
    const others = w.projects.filter((x) => p && x.id !== p.id && !x.archived).sort((a, b) => a.name.localeCompare(b.name));
    const days = new Map<string, TimeEntry[]>();
    for (const e of stats.entries) { const k = dayKey(Date.parse(e.startedAt)); if (!days.has(k)) days.set(k, []); days.get(k)!.push(e); }
    const notify = useNotify();
    const save = (): void => {
        if (!p) return;
        const into = name.trim().toLowerCase() === p.name.toLowerCase() || isPersonal(name) ? null : existingMatter(w, name);
        if (into) {
            // Another matter's name: the two merge (entries and review rows move there) rather than clash.
            void window.lawdie.renameMatter(p.name, name).then((ok) => { if (ok) { notify(`“${p.name}” merged into “${into}”: its entries and review rows are on that matter now.`); onBack(); } });
            return;
        }
        void window.lawdie.updateProject(p.id, { name, client, hourlyRate: Number(rate), matterNumber: number, billTo: billToLines, codeSet: (codeSet || null) as Project["codeSet"] | null });
    };
    return (
        <>
            <button type="button" className="link back" title="Go back to the list of matters." onClick={onBack}>‹ All matters</button>
            <Heading eyebrow={p ? `${p.client || "No client"}${p.archived ? " · archived" : ""}` : "Kept without a matter"} title={p?.name ?? "No matter"} />
            {p && <div className="copy-pair">
                {p.matterNumber && <><span className="matter-number" title="The matter's number, set below.">No. {p.matterNumber}</span><CopyButton className="link" text={p.matterNumber} what="the matter number" /></>}
                <CopyButton className="link" text={p.name} what="the matter's name" label="Copy name" />
            </div>}
            <div className="row between wrap">{rangeTabs}<span className="eyebrow">{label}</span></div>
            <div className="metrics">
                <Metric label="Tracked" value={cardTime(stats.tracked)} detail={`${stats.entries.length} ${stats.entries.length === 1 ? "entry" : "entries"}`} />
                <Metric label="Billable" value={cardTime(stats.billable)} detail={stats.tracked ? `${Math.round((stats.billable / stats.tracked) * 100)}% of tracked` : "Nothing kept in this range"} />
                <Metric label="Value" value={dollars(stats.value)} detail="At the rate each entry was kept at" />
            </div>
            {p?.insight && (
                <Panel>
                    <div className="row between">
                        <strong className="insight-title"><span aria-hidden="true">✦</span> AI insight</strong>
                        <span className="eyebrow">{p.insight.source === "sample" ? "Sample, not generated from your data" : `Kiwi · ${ago(p.insight.generatedAt, now)}`}</span>
                    </div>
                    <p className="insight-summary">{p.insight.summary}</p>
                    {p.insight.points.length > 0 && <ul className="insight-points">{p.insight.points.map((x, n) => <li key={n}>{x}</li>)}</ul>}
                </Panel>
            )}
            {p && (
                <Panel>
                    <strong>Details</strong>
                    <form className="matter-form" onSubmit={(e) => { e.preventDefault(); save(); }}>
                        <div className="row gap wrap">
                        <label className="field grow"><span className="eyebrow">Name</span><input value={name} title="The matter's name in Time Capture." onChange={(e) => setName(e.target.value)} /></label>
                        <label className="field grow"><span className="eyebrow">Client</span><input value={client} placeholder="Who it is billed to" title="The client this matter is billed to." onChange={(e) => setClient(e.target.value)} /></label>
                        <label className="field rate"><span className="eyebrow">Hourly rate</span><input type="number" min="0" step="5" value={rate} title="The hourly rate for time you keep from now on." onChange={(e) => setRate(e.target.value)} /></label>
                        </div>
                        <div className="row gap wrap">
                        <label className="field rate"><span className="eyebrow">Matter number</span><input value={number} placeholder="104882-0001" title="The client's or the firm's number for this matter, printed on the invoice." onChange={(e) => setNumber(e.target.value)} /></label>
                        <label className="field grow"><span className="eyebrow">Bill to</span><textarea rows={2} value={billTo} placeholder={"Billing contact, Client Inc.\n200 Main Street, Suite 100, City, ST 00000"} title="The invoice's Bill to lines: the client's billing contact and address. The client's name alone without them." onChange={(e) => setBillTo(e.target.value)} /></label>
                        <label className="field rate"><span className="eyebrow">Code set</span>
                            <select value={codeSet} title="The UTBMS code set the client bills this matter under, for its rules." onChange={(e) => setCodeSet(e.target.value)}>
                                <option value="">None</option><option value="project">Project (P)</option><option value="counseling">Counseling (C)</option><option value="litigation">Litigation (L)</option>
                            </select>
                        </label>
                        <button type="submit" className="primary" disabled={!changed || !name.trim() || !(Number(rate) >= 0)} title={changed ? "Save the matter's details." : "Change something first."}>Save</button>
                        </div>
                    </form>
                    <p className="muted tiny">A new rate applies to time you keep from now on; entries already kept keep the rate they were saved with, except billable ones kept at $0 before the matter had a rate and not yet invoiced, which take the first rate you set. Renaming carries activity named after this matter along with it. The number, bill-to and code set go on this matter's invoices{w.billing ? "" : " once billing is set up in Settings"}.</p>
                    <div className="row gap wrap">
                        {others.length > 0 && (
                            <>
                                <select value={into} onChange={(e) => setInto(e.target.value)} aria-label="Merge into" title="Pick the matter to merge this one into.">
                                    <option value="">Merge into another matter…</option>
                                    {others.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                                </select>
                                <button type="button" className="quiet" disabled={!into} title={into ? "Move this matter's entries into the one you picked." : "Pick a matter to merge into first."} onClick={() => { const target = others.find((x) => x.id === into); if (target && confirm(`Merge “${p.name}” into “${target.name}”? Its entries move there and “${p.name}” is removed. Times and rates are not changed.`)) void window.lawdie.mergeProjects(p.id, target.id).then((ok) => { if (ok) onBack(); }); }}>Merge</button>
                            </>
                        )}
                        <span className="grow" />
                        <button type="button" className="quiet" title={p.archived ? "Put this matter back on the open list." : "Take this matter off the open list."} onClick={() => void window.lawdie.archiveProject(p.id, !p.archived)}>{p.archived ? "Restore matter" : "Archive matter"}</button>
                    </div>
                </Panel>
            )}
            {waiting.length > 0 && (
                <Panel>
                    <div className="row between"><strong>Waiting in review</strong><button type="button" className="quiet" title="Open the Activity page to review this time." onClick={onReview}>Review in Activity</button></div>
                    {waiting.map((g) => (
                        <div className="entry" key={g.id}>
                            <span className="bar pending" />
                            <div className="grow">
                                <div className="small strong">{g.documents.slice(0, 3).map((d) => d.name).join("; ")}</div>
                                <div className="muted tiny">{g.apps.join(", ")} · {dayLabel(g.startedAt, new Date(now))} {spanLabel(g.startedAt, g.endedAt, g.sittings)} · {g.sittings} {g.sittings === 1 ? "sitting" : "sittings"}</div>
                            </div>
                            <span className="mono">{hr(billed(g.seconds, incrementOf(w.preferences)))}</span>
                        </div>
                    ))}
                </Panel>
            )}
            <Panel>
                <div className="row between"><strong>Kept time</strong><span className="eyebrow">{label}</span></div>
                {stats.entries.length === 0 ? <Empty title="Nothing kept in this range." detail="Pick a longer range above, or keep this matter's time from the Activity inbox." /> : [...days.entries()].map(([k, list]) => (
                    <div key={k}>
                        <DayHead at={list[0].startedAt} now={new Date(now)} total={hr(sumHours(list))} />
                        {list.map((e) => <EntryRow key={e.id} entry={e} w={w} />)}
                    </div>
                ))}
            </Panel>
        </>
    );
}

// ---------------------------------------------------------------------------

type SettingsTab = "capture" | "billing" | "sync" | "data";
const SETTINGS_TABS: { key: SettingsTab; label: string; tip: string }[] = [
    { key: "capture", label: "Capture", tip: "What is captured, how long it is kept, and the apps that stay private." },
    { key: "billing", label: "Billing", tip: "The firm's details on every invoice and time sheet, and the logo." },
    { key: "sync", label: "Sync", tip: "Kiwi and Lawdie CRM." },
    { key: "data", label: "Display & data", tip: "Text size, and where your data lives." },
];
function Settings({ state, now, onRules, onTour, onWelcome, onWhatsNew }: { state: AppState; now: number; onRules: (book: string | null, rule?: string | null) => void; onTour: () => void; onWelcome: () => void; onWhatsNew: () => void }): ReactNode {
    const w = state.workspace, p = w.preferences;
    const bridge = state.extensionBridge;
    const [tab, setTab] = useKept<SettingsTab>("settings.tab", "capture");
    const tourStep = useContext(TourStepContext);
    useEffect(() => { if (tourStep === "billing-settings") setTab("billing"); }, [tourStep]);
    const [office, setOffice] = useState<{ supported: boolean; errors: Record<string, string> } | null>(null);
    useEffect(() => {
        if (!p.captureDocuments) return undefined;
        const ask = () => void window.lawdie.officeStatus().then(setOffice);
        ask();
        const t = setInterval(ask, 10_000);
        return () => clearInterval(t);
    }, [p.captureDocuments]);
    const [screen, setScreen] = useState<{ supported: boolean; trusted: boolean; error: string | null } | null>(null);
    useEffect(() => {
        if (!p.captureScreenText) return undefined;
        const ask = () => void window.lawdie.screenTextStatus().then(setScreen);
        ask();
        const t = setInterval(ask, 5_000);
        return () => clearInterval(t);
    }, [p.captureScreenText]);
    const [atLogin, setAtLogin] = useState(false);
    useEffect(() => { void window.lawdie.openAtLogin().then(setAtLogin); }, []);
    const [destination, setDestination] = useState<Destination>("kiwi");
    const [servers, setServers] = useState<Record<Product, string>>({ kiwi: PRODUCTS.kiwi.defaultServerURL, crm: PRODUCTS.crm.defaultServerURL });
    const [token, setToken] = useState("");
    const [advanced, setAdvanced] = useState(false);
    const product = destinationLabel(w.sync ? w.sync.targets.map((t) => t.product) : productsFor(destination));
    const set = <K extends keyof typeof p>(key: K, value: (typeof p)[K]): void => void window.lawdie.setPreference(key, value);
    const isMac = state.platform === "darwin";
    const label = isMac ? "Mac" : "computer";
    return (
        <>
            <Heading title="Settings" />
            <div className="segmented settings-tabs" role="tablist" aria-label="Settings" data-tour="settings-tabs">
                {SETTINGS_TABS.map((t) => <button key={t.key} type="button" role="tab" aria-selected={tab === t.key} className={tab === t.key ? "active" : ""} title={t.tip} data-tour={t.key === "billing" ? "settings-billing" : undefined} onClick={() => setTab(t.key)}>{t.label}</button>)}
            </div>
            {tab === "capture" && <Panel>
                <strong>Desktop capture</strong>
                <Setting title="Capture app activity" detail="Records the foreground app and duration across your desktop. Start and stop at any time. Browsers are left to the Lawdie browser extension, so web time is never counted twice.">
                    <Toggle on={p.captureEnabled} onChange={(v) => void window.lawdie.setCapture(v)} label="Capture app activity" tip={{ on: "Stop recording app activity.", off: "Start recording app activity." }} />
                </Setting>
                <Setting title="Start at login" detail={`Opens Time Capture in the ${isMac ? "menu bar" : "tray"} when you sign in to this ${label}, so capture carries on without you opening the app. If you paused capture, it stays paused.`}>
                    <Toggle on={atLogin} onChange={(v) => void window.lawdie.setOpenAtLogin(v).then(setAtLogin)} label="Start at login" tip={{ on: "Stop opening Time Capture when you sign in.", off: "Open Time Capture when you sign in." }} />
                </Setting>
                <Setting title="Include window titles" detail={isMac ? "Optional context such as document names. Titles may contain sensitive information. macOS asks for Screen Recording permission the first time." : "Optional context such as document names. Titles may contain sensitive information."}>
                    <Toggle on={p.captureTitles} onChange={(v) => set("captureTitles", v)} label="Include window titles" tip={{ on: "Stop reading window titles.", off: "Read window titles for more context." }} />
                </Setting>
                <Setting title="Take screenshots" detail={`A picture of the window you are working in, once you have been in it 5 seconds and then every 2 minutes, so you can see what the time was when you review it. In a browser the Lawdie Chrome extension takes them instead, of the page you are on, and hands them to this app (Browser extension, below). Screenshots show whatever is on that window, client documents included. They stay on this ${label} and are never synced to Kiwi or Lawdie CRM. With AI suggestions on, Kiwi's AI reads up to three of each sitting, made smaller, to say in a line what the sitting was; it keeps nothing, and screenshots cannot have personal details removed the way text does. Those of time you dismiss are deleted; those of time you keep stay with the entry until you delete it. Never of private apps or this app, and never of a browser window from outside: only the extension's own, which it does not take in incognito or on sites you blocked in it.${isMac ? " macOS asks for Screen Recording permission." : ""}`}>
                    <Toggle on={p.captureScreenshots === true} onChange={(v) => set("captureScreenshots", v)} label="Take screenshots" tip={{ on: "Stop taking screenshots.", off: "Take a screenshot of the window in front now and then, kept on this computer." }} />
                </Setting>
                <Setting title="Browser extension" detail={`The Lawdie Chrome extension hands the time you spend on pages${p.captureScreenshots === true ? " and its screenshots of them" : ""} straight to this app on this ${label} (Chrome Native Messaging), to review with the rest; page screenshots are kept only while Take screenshots is on. ${bridge.registered
                    ? `Ready for ${bridge.browsers.join(", ")}. ${bridge.lastReceivedAt ? `Last received ${ago(bridge.lastReceivedAt, now)}.` : "Nothing received yet: install the Lawdie Chrome extension, or reload it on the browser's Extensions page, then browse with capture on."}`
                    : "Not connected to your browsers in this run. Quit and reopen Time Capture, then install or reload the Lawdie Chrome extension."}`}>
                    <span className="muted tiny" role="status">{bridge.registered ? (bridge.lastReceivedAt ? "Connected" : "Ready") : "Not connected"}</span>
                </Setting>
                {bridge.error && <p className="danger tiny">The browser extension could not be set up everywhere: {bridge.error}</p>}
                <Setting title="Read Office document details" detail={`For Word, Excel, PowerPoint and Outlook: the open document's name, where it is saved, and what you are looking at in it: the cells on screen in Excel, the text around your cursor in Word, the slide on screen in PowerPoint, the sender, subject and message in Outlook. It says what each sitting was, and Kiwi or Lawdie CRM uses it to match your time to a matter. ${isMac ? "macOS asks once whether Time Capture may control each app." : state.platform === "win32" ? "Nothing to grant on Windows." : "Not available on Linux."}`}>
                    <Toggle on={p.captureDocuments} onChange={(v) => set("captureDocuments", v)} label="Read Office document details" tip={{ on: "Stop reading Office document details.", off: "Read the open Office document's name and what is on screen in it." }} />
                </Setting>
                {p.captureDocuments && office && !office.supported && <p className="muted tiny">Not available on this platform.</p>}
                <Setting title="Read on-screen text" detail={`For apps other than Office and browsers, such as Acrobat, Teams or your practice software: some of the text the window in front shows, read through ${isMac ? "macOS Accessibility" : "Windows UI Automation"}, the channel screen readers use. No screenshots. Password fields are never read, at most ${SCREEN_TEXT_MAX} characters are kept per sitting on this ${label}, read again about once a minute so the latest stands, and they reach Kiwi only for AI suggestions. ${isMac ? "macOS asks once for Accessibility permission." : state.platform === "win32" ? "Nothing to grant on Windows." : "Not available on Linux."}`}>
                    <Toggle on={p.captureScreenText} onChange={(v) => set("captureScreenText", v)} label="Read on-screen text" tip={{ on: "Stop reading text from the window in front.", off: "Read some text from the window in front." }} />
                </Setting>
                {p.captureScreenText && screen && !screen.supported && <p className="muted tiny">Not available on this platform.</p>}
                {p.captureScreenText && screen?.supported && !screen.trusted && (
                    <p className="danger tiny">macOS has not allowed Lawdie Time Capture to use Accessibility yet. <button type="button" className="link" title="Open the Accessibility settings in System Settings." onClick={() => void window.lawdie.openAccessibilitySettings()}>Open Privacy &amp; Security → Accessibility</button> and switch it on, then quit and reopen the app.</p>
                )}
                {p.captureScreenText && screen?.error && <p className="danger tiny">The last read failed: {screen.error}</p>}
                {p.captureDocuments && office && Object.entries(office.errors).map(([app, message]) => (
                    <p key={app} className="danger tiny">{{ word: "Word", excel: "Excel", powerpoint: "PowerPoint", outlook: "Outlook" }[app] ?? app} did not answer: {message}</p>
                ))}
                <Setting title="AI suggestions" detail="Kiwi's AI names the matter of your finished, unreviewed activity (so the inbox shows a matter's day across every app as one row), says in a line what each sitting was, drafts a billing description for each row, and writes an insight on each matter's page. It sees titles, Office document details and on-screen text with personal details already removed, up to three screenshots of each sitting when screenshots are on, and your kept entries' descriptions and times. The activity in progress is never sent. Needs this computer connected to Kiwi below. Off until you switch it on.">
                    <Toggle on={p.suggestMatters} onChange={(v) => set("suggestMatters", v)} label="AI suggestions" tip={{ on: "Stop asking Kiwi's AI for matters and descriptions.", off: "Let Kiwi's AI name matters and draft descriptions." }} />
                </Setting>
                <Setting title="Bring in browser and Kiwi time" detail="Import captured titles and page addresses from Kiwi for review here. AI suggestions also use imported titles. Pausing stops new imports; time already brought in stays assigned to this workspace.">
                    <Toggle on={p.importKiwiTime === true} onChange={(v) => set("importKiwiTime", v)} label="Bring in browser and Kiwi time" tip={{ on: "Stop bringing in browser and Kiwi time.", off: "Bring the browser extension's and Kiwi's time into the Activity inbox." }} />
                </Setting>
                {p.importKiwiTime && <div className="row between wrap gap"><p className="muted tiny">{w.feed?.lastImportedAt ? `Last imported ${ago(w.feed.lastImportedAt, now)}` : "No imports yet"}. {w.sync?.targets.some((t) => t.product === "kiwi") ? "Browser uploads arrive while Kiwi is open." : "Connect to Kiwi below to import."}</p><button className="quiet" type="button" disabled={state.feed.running} onClick={() => void window.lawdie.importNow()}>{state.feed.running ? "Importing…" : "Import now"}</button></div>}
                {state.feed.error && <p className="danger tiny">{state.feed.error}</p>}
                <Setting title="Calendar meetings" detail="Kiwi reads your Google or Outlook calendar, whichever you connected on Kiwi's Integrations page, and this app uses the meetings that end from now on. A Teams or Zoom call this computer counted takes the meeting's name and invitees. A meeting it did not count, such as one in a conference room, comes into review as its own row for the time this computer was not counting something else. Only the meeting's subject and the other invitees' email addresses go to Kiwi's AI, to name the matter. Meetings stay on this computer and are never synced.">
                    <Toggle on={p.importMeetings === true} onChange={(v) => set("importMeetings", v)} label="Calendar meetings" tip={{ on: "Stop bringing in calendar meetings.", off: "Bring Google and Outlook calendar meetings into review." }} />
                </Setting>
                {p.importMeetings && <Setting title="Teams transcripts" detail="After a Teams meeting with time on it, ask Teams for its transcript for up to six hours. It is kept on this computer with the meeting, shown under Why this entry, and quoted when Kiwi's AI drafts the entry's narrative. Teams makes one only when someone started transcription in the meeting, and your firm's Microsoft admin must approve transcript access for Kiwi once.">
                    <Toggle on={p.meetingTranscripts === true} onChange={(v) => set("meetingTranscripts", v)} label="Teams transcripts" tip={{ on: "Stop fetching Teams transcripts.", off: "Fetch Teams transcripts for meetings with time on them." }} />
                </Setting>}
                {p.importMeetings && <div className="row between wrap gap"><p className="muted tiny">{meetingsLine(w, now)}</p><button className="quiet" type="button" disabled={state.meetings.running} onClick={() => void window.lawdie.meetingsNow()}>{state.meetings.running ? "Checking…" : "Check now"}</button></div>}
                {p.importMeetings && state.meetings.error && <p className="danger tiny">{state.meetings.error}</p>}
                <Setting title="Follow delegated emails" detail="When a colleague on your firm's email domain sends an email to an outside recipient with you CC'd, link it back to your earlier preliminary work and surface a completion prompt in Activity → Delegated. Never starts a clock or bills automatically.">
                    <Toggle on={p.followDelegations === true} onChange={(v) => set("followDelegations", v)} label="Follow delegated emails" tip={{ on: "Stop watching for same-domain delegated email completions.", off: "Watch for same-domain colleague emails where you are CC'd." }} />
                </Setting>
                {p.followDelegations && <div className="row between wrap gap"><p className="muted tiny">{delegationsLine(w, now)}</p><button className="quiet" type="button" disabled={state.delegations.running} onClick={() => void window.lawdie.delegationsNow()}>{state.delegations.running ? "Checking…" : "Check now"}</button></div>}
                {p.followDelegations && state.delegations.error && <p className="danger tiny">{state.delegations.error}</p>}
                {p.suggestMatters && !w.sync?.targets.some((t) => t.product === "kiwi") && <p className="danger tiny">Connect this {label} to Kiwi below to get AI suggestions.</p>}
                {w.demo && <Setting title="Narrative drafter" detail="Who writes each entry's narrative in this demo: the narratives its seed drafted ahead of time, or Kiwi's model from the same sources (each part must name the source it rests on). Entries kept from capture always go to the model.">
                    <div className="segmented" role="radiogroup" aria-label="Narrative drafter">
                        {([["rules", "Rules (demo)", "Use the narratives drafted ahead of time from the sources."], ["model", "Model", "Ask Kiwi's model to write narratives from the sources. Needs this computer connected to Kiwi."]] as const).map(([k, text, tip]) => (
                            <button key={k} type="button" role="radio" aria-checked={(p.narrativeDrafter ?? "rules") === k} className={(p.narrativeDrafter ?? "rules") === k ? "active" : ""} title={tip} onClick={() => set("narrativeDrafter", k)}>{text}</button>
                        ))}
                    </div>
                </Setting>}
                {w.demo && p.narrativeDrafter === "model" && !w.sync?.targets.some((t) => t.product === "kiwi") && <p className="danger tiny">Model not connected. Narratives stay with the rules until this {label} is connected to Kiwi below.</p>}
                <Setting title="Timer idle timeout" detail="Stops a running timer at your last input after this much inactivity. Capture counts the app in front for as long as it is in front, and a call even behind other windows.">
                    <select value={p.idleMinutes} title="How long without input before a running timer stops." onChange={(e) => set("idleMinutes", Number(e.target.value))}>{[...new Set([1, 6, 12, 15, 30, 60, p.idleMinutes])].sort((x, y) => x - y).map((m) => <option key={m} value={m}>{m} {m === 1 ? "minute" : "minutes"}</option>)}</select>
                </Setting>
                <Setting title="Reviewed activity" detail={`Sittings you kept or dismissed are removed this long after you review them. Your time entries stay. Time you have not reviewed waits ${pendingDays(w.preferences)} days, and you are warned a week before any of it goes.`}>
                    <select value={p.retentionDays} title="Choose how long reviewed activity is kept." onChange={(e) => set("retentionDays", Number(e.target.value))}>{[7, 14, 30, 90].map((d) => <option key={d} value={d}>{d} days</option>)}</select>
                </Setting>
            </Panel>}
            {tab === "billing" && <Panel>
                <Setting title="Billing mode" detail="Time is rounded up to this. Entries already kept don't change.">
                    <select value={billingModeOf(p)} title="Bill and show time in tenths of an hour or in quarter hours." onChange={(e) => set("billingMode", e.target.value as BillingMode)}>{(Object.keys(BILLING_MODES) as BillingMode[]).map((m) => <option key={m} value={m}>{BILLING_MODES[m].label}</option>)}</select>
                </Setting>
            </Panel>}
            {tab === "billing" && <BillingSettings w={w} onRules={onRules} />}
            {tab === "data" && <Panel>
                <strong>Display</strong>
                <Setting title="Text size" detail="Makes everything in this window larger, for reading on a laptop or from a distance.">
                    <div className="segmented" role="radiogroup" aria-label="Text size">
                        {TEXT_SIZES.map((size, i) => (
                            <button key={size} type="button" role="radio" aria-checked={(p.textSize ?? 1) === size} className={(p.textSize ?? 1) === size ? "active" : ""} onClick={() => set("textSize", size)}>{["Standard", "Large", "Larger"][i]}</button>
                        ))}
                    </div>
                </Setting>
            </Panel>}
            {tab === "capture" && <Panel>
                <strong>Apps that stay private</strong>
                <p className="muted small">Nothing is recorded while one of these is in front: not its name, its window titles or its time.</p>
                <PrivateApps w={w} isMac={isMac} onChange={(ids) => set("excludedOwnerIDs", ids)} />
            </Panel>}
            {tab === "data" && <Panel>
                <strong>Learn the app</strong>
                <Setting title="Tutorial" detail="Walks the four screens with a sample stretch of work in the Activity inbox: what capture records, how a stretch is kept, where kept time goes, client rules, imports, time sheets and invoices. Nothing it does is saved.">
                    <button type="button" className="quiet" title="Start the tutorial on the Activity screen." onClick={onTour}>Start the tutorial</button>
                </Setting>
                <Setting title="Welcome" detail="The welcome shown the first time the app opened: what it does, what to capture, connecting to Kiwi or Lawdie CRM, and the firm's details for the bill.">
                    <button type="button" className="quiet" title="Show the welcome again." onClick={onWelcome}>Show the welcome</button>
                </Setting>
                <Setting title="What's new" detail={`What changed in the latest update (version ${LATEST_RELEASE.id}: ${LATEST_RELEASE.title.toLowerCase()}), and every update before it.`}>
                    <button type="button" className="quiet" title="Show what changed in recent updates." onClick={onWhatsNew}>See what's new</button>
                </Setting>
            </Panel>}
            {tab === "data" && <Panel>
                <strong>Diagnostics</strong>
                <Setting title="Send crash reports to Lawdie" detail="When something in the app fails, the error and which features were on are sent to Lawdie so it can be fixed. A report never includes what was on your screen: no titles, documents, text, matters or descriptions.">
                    <Toggle on={p.crashReports !== false} onChange={(v) => set("crashReports", v)} label="Send crash reports" tip={{ on: "Stop sending crash reports to Lawdie.", off: "Send crash reports to Lawdie when the app fails." }} />
                </Setting>
            </Panel>}
            {tab === "data" && <Panel>
                <strong>Your data belongs here</strong>
                <p className="muted small">No usage tracking, keystroke recording, or local network service, and no screenshots unless you switch them on above; they leave this {label} only for Kiwi's AI to describe a sitting, when AI suggestions are on too. A crash report, if you leave them on above, carries the error alone. Nothing leaves this {label} unless you connect Kiwi or Lawdie CRM below, and then only captured activity and your time entries, or switch on AI suggestions above, and then only what Kiwi's AI needs to name the matter, describe each sitting and draft descriptions. Data is a local file protected by your account permissions; it is not separately encrypted.</p>
                <p className="mono tiny muted">{state.workspacePath}</p>
                <div className="row gap">
                    <button type="button" className="quiet" title="Open the folder that holds the workspace file." onClick={() => void window.lawdie.showDataFolder()}>Show data folder</button>
                    <span className="grow" />
                    <button type="button" className="quiet danger" title="Delete all captured activity. Saved time entries stay." onClick={() => { if (confirm("Clear all captured desktop activity? Saved time entries are kept and capture is paused.")) void window.lawdie.clearActivity(); }}>Clear activity…</button>
                </div>
            </Panel>}
            {tab === "sync" && <Panel>
                <div className="row between">
                    <strong>Sync to Kiwi or Lawdie CRM</strong>
                    <span className="row gap small"><span className={"dot" + (w.sync ? (w.sync.targets.some((t) => t.lastError) ? " bad" : " on") : "")} />{w.sync ? "Connected" : "Not connected"}</span>
                </div>
                {w.sync ? (
                    <>
                        {w.sync.targets.map((t) => (
                            <div key={t.product}>
                                <p className="muted small">{PRODUCTS[t.product].label} ({t.serverURL}) as {t.accountEmail ?? "your account"}. There, this {label} is “{t.deviceName}”.</p>
                                {t.lastError && <p className="danger tiny">{PRODUCTS[t.product].label}: {t.lastError}</p>}
                            </div>
                        ))}
                        <p className={"small strong" + (w.sync.targets.some((t) => t.lastError) ? " danger" : "")}>{statusLine(state, now)}</p>
                        <label className="row gap check" title={w.sync.autoSync ? "Stop syncing on its own. Use Sync now instead." : "Sync in the background without a click."}><input type="checkbox" checked={w.sync.autoSync} title={w.sync.autoSync ? "Stop syncing on its own. Use Sync now instead." : "Sync in the background without a click."} onChange={(e) => void window.lawdie.setAutoSync(e.target.checked)} /> Sync automatically, about once a minute</label>
                        <div className="row gap">
                            <button type="button" className="primary" disabled={state.syncing} title="Send captured activity and kept time now." onClick={() => void window.lawdie.syncNow()}>{state.syncing ? "Syncing…" : "Sync now"}</button>
                            <button type="button" className="quiet" disabled={state.syncing} title={`Stop syncing this ${label}.`} onClick={() => void window.lawdie.disconnectKiwi()}>Disconnect</button>
                        </div>
                        <p className="muted tiny">What syncs: captured activity (app names, durations, and window titles and Office document details if you switched them on) and the time entries you keep. {product} matches a stretch to a matter only when its title or document names exactly one, never from your local project label.{w.sync.targets.some((t) => t.product === "kiwi") ? " In Kiwi, billable kept entries become drafts on the Time page for you to approve, under “No matter” when nothing matched; deleting an entry here dismisses its draft there." : ""}{w.sync.targets.some((t) => t.product === "crm") ? " In Lawdie CRM, a kept entry with a matter lands on the ledger at the next sync and one without waits on its Time page for you to name the matter; deleting an entry here removes it there unless it has been billed." : ""}</p>
                    </>
                ) : (
                    <>
                        <div className="segmented" role="radiogroup" aria-label="Sync destination">
                            {(Object.keys(DESTINATION_LABELS) as Destination[]).map((d) => (
                                <button key={d} type="button" role="radio" aria-checked={destination === d} className={destination === d ? "active" : ""} title={d === "both" ? "Sync to Kiwi and Lawdie CRM." : `Sync to ${DESTINATION_LABELS[d]}.`} onClick={() => setDestination(d)}>{DESTINATION_LABELS[d]}</button>
                            ))}
                        </div>
                        <p className="muted small">{pairHint(destination)} Paste the token it shows here; it is shown once. Until you connect, nothing leaves this {label}.</p>
                        <form className="row gap" onSubmit={(e) => { e.preventDefault(); void window.lawdie.connectKiwi(destination, servers, token).then((ok) => { if (ok) setToken(""); }); }}>
                            <input type="password" value={token} title={`Paste the pairing token from ${product}.`} onChange={(e) => setToken(e.target.value)} placeholder={`ldt_… token from ${product}`} autoComplete="off" />
                            <button type="submit" className="primary" disabled={state.syncing || !token.trim()} title={token.trim() ? `Connect this ${label} to ${product}.` : "Paste a token first."}>{state.syncing ? "Connecting…" : "Connect"}</button>
                        </form>
                        <button type="button" className="link" title={advanced ? "Hide the server addresses." : "Change the server addresses."} onClick={() => setAdvanced(!advanced)}>{advanced ? "▾" : "▸"} Server {productsFor(destination).length > 1 ? "addresses" : "address"}</button>
                        {advanced && productsFor(destination).map((p) => (
                            <div key={p} className="row gap">
                                <span className="muted small">{PRODUCTS[p].label}</span>
                                <input value={servers[p]} onChange={(e) => setServers({ ...servers, [p]: e.target.value })} aria-label={`${PRODUCTS[p].label} server`} title={`The ${PRODUCTS[p].label} server address.`} />
                                <span className="muted tiny">Change only for a self-hosted or local {PRODUCTS[p].label}.</span>
                            </div>
                        ))}
                    </>
                )}
            </Panel>}
        </>
    );
}

// ---------------------------------------------------------------------------

/** A permission a switched-on feature needs: stays until macOS allows it, since dismissing it would not. */
function PermissionCallout({ pane, title, what }: { pane: "screen" | "accessibility"; title: string; what: string }): ReactNode {
    const name = pane === "screen" ? "Screen Recording" : "Accessibility";
    return (
        <section className="callout danger" role="alert">
            <div className="grow">
                <p className="callout-title">{title}</p>
                <p>{what}</p>
                <ol>
                    <li>Open System Settings → Privacy &amp; Security → {name}.</li>
                    <li>If Lawdie Time Capture is listed, switched on or not, select it and remove it with −. That entry is an earlier version.</li>
                    <li>Add it again with + (or reopen the app and allow it when asked), then reopen the app.</li>
                </ol>
            </div>
            <div className="callout-actions">
                <button type="button" className="primary" onClick={() => void window.lawdie.openPrivacySettings(pane)}>Open {name} settings</button>
                <button type="button" className="quiet" onClick={() => void window.lawdie.relaunch()}>Reopen the app</button>
            </div>
        </section>
    );
}
/** Time on a card: "None" when there is none, else hours and minutes ("1h 05m", "12m"), never seconds. */
/** A card's figure, in billed hours. */
const cardTime = (hours: number): string => (hours <= 0 ? "None" : hr(hours));
function Metric({ label, value, detail }: { label: string; value: string; detail: string }): ReactNode {
    return <section className="panel metric"><p className="muted small">{label}</p><p className="value">{value}</p><p className="muted tiny">{detail}</p></section>;
}
function Banner({ children, tone, onClose }: { children: ReactNode; tone?: "danger"; onClose: () => void }): ReactNode {
    return <div className={"banner" + (tone ? " " + tone : "")} role={tone ? "alert" : "status"}><span className="grow">{children}</span><button type="button" className="icon" aria-label="Dismiss" title="Close this message." onClick={onClose}>×</button></div>;
}

/** What the calendar switch has done: each calendar's state, in words, and when it last looked. */
function meetingsLine(w: Workspace, now: number): string {
    if (!w.sync?.targets.some((t) => t.product === "kiwi")) return "Connect this computer to Kiwi below to bring in meetings.";
    const m = w.meetings;
    if (!m?.lastFetchedAt) return "No meetings checked yet.";
    const name = { google: "Google Calendar", microsoft: "Outlook calendar" } as const;
    const says = m.calendars.filter((c) => c.status !== "not_connected").map((c) => c.status === "ok" ? `${name[c.provider]}${c.email ? ` (${c.email})` : ""} connected` : c.status === "reconnect" || c.status === "no_calendar" ? `${name[c.provider]}: reconnect ${c.provider === "google" ? "Google" : "Microsoft"} on Kiwi's Integrations page to allow calendar access` : `${name[c.provider]} could not be read`);
    const list = says.length ? says.join(". ") : "No calendar is connected in Kiwi. Connect Google or Microsoft on Kiwi's Integrations page";
    return `${list}. Last checked ${ago(m.lastFetchedAt, now)}.`;
}

/** What the delegated-email watcher has done: mailbox status, and when it last checked. */
function delegationsLine(w: Workspace, now: number): string {
    if (!w.sync?.targets.some((t) => t.product === "kiwi")) return "Connect this computer to Kiwi below to follow delegated emails.";
    const d = w.delegations;
    if (!d?.lastFetchedAt) return "No delegated emails checked yet.";
    const mb = d.mailbox;
    const status = !mb || mb.status === "not_connected"
        ? "Connect Microsoft Mail on Kiwi's Integrations page"
        : mb.status === "reconnect" || mb.status === "no_mail"
            ? "Reconnect Microsoft on Kiwi's Integrations page to allow mail access"
            : mb.status === "error"
                ? "Microsoft Mail could not be read"
                : `Microsoft Mail${mb.email ? ` (${mb.email})` : ""} connected`;
    return `${status}. Last checked ${ago(d.lastFetchedAt, now)}.`;
}

/** " · with jane@acme.com and 2 more" for a row that was a calendar meeting, else nothing. */
function meetingWith(a: { meeting?: { with: string[] } } | undefined): string {
    const who = a?.meeting?.with ?? [];
    return who.length ? ` · with ${who[0]}${who.length > 1 ? ` and ${who.length - 1} more` : ""}` : "";
}
