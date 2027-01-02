import { applyJoins, joinRequest } from "@shared/feed";
import { report } from "./errors";
/* AI suggestions, main-process side: requests to Kiwi, which asks its own server-side
   model. In order: summarise each finished sitting in a line (with one screenshot of it when
   screenshots are on), name the matter of new activity, draft a billing description for each
   row waiting in review, and refresh the insight of each matter whose time changed. Off
   until the person switches on "AI suggestions", and only while this computer is
   connected to Kiwi: the device token it already syncs with is the only credential, so
   no one enters a key. What is sent and how answers are applied is src/shared/matters.ts. */

import { KiwiClient, KiwiFailure, PRODUCTS } from "@shared/kiwi";
import { DRAFT_BATCH, MATTER_BATCH, applyDrafts, applyInsights, applyMatters, draftRequest, insightRequest, matterRequest, staleRows } from "@shared/matters";
import { SUMMARY_BATCH, applySummaries, summaryRequest } from "@shared/summaries";
import type { Screenshots } from "./screenshots";
import type { Store } from "./store";
import type { TokenFile } from "./sync";

/** In the background, every half hour; opening Activity asks sooner, at most every ten minutes. */
export const SUGGEST_EVERY_MS = 30 * 60_000;
export const SUGGEST_ON_OPEN_MS = 10 * 60_000;
/** A change that leaves a row's description stale (sittings moved out, dismissed, kept) is drafted again this soon after the last change. */
export const REDRAFT_AFTER_MS = 4_000;
/** Requests a stage makes in a round (summaries 40 sittings each, drafts 30 rows): a few normally, many on the first round of a run to clear a backlog. */
const SUMMARY_ROUNDS = 5;
const DRAFT_ROUNDS = 5;
const MATTER_ROUNDS = 10;
const BACKLOG_ROUNDS = 40;
/** The smallest batch a stage falls back to when Kiwi cannot answer a larger one (`Matters.stage`). */
export const MIN_BATCH = { summaries: 5, matters: 20, drafts: 5 } as const;
type Stage = keyof typeof MIN_BATCH;
/** After Kiwi fails to answer which local matters are its own, the question waits this long before it is asked again. */
export const JOINS_RETRY_MS = 6 * 60 * 60_000;

/** The computer has to be connected again: the person's to fix, so the round stops and says so. */
const disconnected = (err: unknown): err is KiwiFailure => err instanceof KiwiFailure && (err.code === "device_revoked" || err.code === "invalid_token");
/**
 * A batch was too much for Kiwi, where a smaller one may go through: its model ran past the timeout, could not be
 * reached or read (502, 504), fell over (500), or the request was too large (413). Offline is not this.
 */
const tooMuch = (err: unknown): boolean => err instanceof KiwiFailure && (err.code === "too_large" || (err.code === "transport" && /timeout|aborted/i.test(err.message)) || (err.code === "http" && [500, 502, 504].includes(err.status ?? 0)));
/**
 * Kiwi never answered (offline, or a slow model past the timeout), or answered 503 (the client's "migration_pending":
 * the server is deploying, restarting or waiting on its migration): not a bug here, so logged and not reported, as
 * sync and the feed do.
 */
function reportUnlessTransport(scope: string, err: unknown): void {
    if (err instanceof KiwiFailure && (err.code === "transport" || err.code === "migration_pending")) console.warn(`[${scope}]`, err.message);
    else report(scope, err);
}

export class Matters {
    private timer: NodeJS.Timeout | null = null;
    private running = false;
    private lastRun = 0;
    /** Rows and matters asked this session and not answered, so they are not asked every round. */
    private unansweredRows = new Set<string>();
    private unansweredMatters = new Set<string>();
    private unansweredSittings = new Set<string>();
    private unansweredActivities = new Set<string>();
    /** The batch each stage asks with: halved, for the run, each time Kiwi cannot answer one (`stage`). */
    private batch: Record<Stage, number> = { summaries: SUMMARY_BATCH, matters: MATTER_BATCH, drafts: DRAFT_BATCH };
    private draftBacklogCleared = false;
    private redraft: NodeJS.Timeout | null = null;
    private unsubscribe: (() => void) | null = null;
    /** The stale rows last asked about, so rows Kiwi did not answer are not asked again on every change. */
    private staleAsked = "";
    private noSummaryRoute = false;
    /** Joins are not asked before this (after a failure), so a Kiwi that hangs on them costs one timeout, not every round. */
    private joinsAfter = 0;
    /** The first round of a run clears the backlog (sittings from before an update, or a week away); later rounds are small. */
    private summaryBacklogCleared = false;

    constructor(private readonly store: Store, private readonly tokens: TokenFile, private readonly shots: Screenshots) {}

    start(): void {
        this.timer = setInterval(() => void this.suggest(), SUGGEST_EVERY_MS);
        setTimeout(() => void this.suggest(), 10_000);
        // A row whose sittings changed is drafted again without waiting for the next round: once the changes stop
        // for a moment, and only when the stale rows are not the ones already asked about.
        this.unsubscribe = this.store.subscribe(() => {
            if (this.redraft) clearTimeout(this.redraft);
            this.redraft = setTimeout(() => { this.redraft = null; this.redraftStale(); }, REDRAFT_AFTER_MS);
        });
    }

    stop(): void {
        if (this.timer) clearInterval(this.timer);
        if (this.redraft) clearTimeout(this.redraft);
        this.unsubscribe?.();
        this.redraft = this.unsubscribe = null;
    }

    private redraftStale(): void {
        if (this.running || this.store.loadFailed || !this.store.workspace.preferences.suggestMatters) return;
        const stale = staleRows(this.store.workspace).sort().join("\n");
        if (!stale) { this.staleAsked = ""; return; }
        if (stale === this.staleAsked) return;
        this.staleAsked = stale;
        void this.suggest();
    }

    /** Ask about everything unnamed, a batch at a time. Quiet when off or already running; `minGapMs` skips it when it ran that recently. */
    async suggest(minGapMs = 0): Promise<void> {
        if (this.running || this.store.loadFailed || !this.store.workspace.preferences.suggestMatters) return;
        if (Date.now() - this.lastRun < minGapMs) return;
        this.lastRun = Date.now();
        const kiwi = this.store.workspace.sync?.targets.find((t) => t.product === "kiwi");
        const token = kiwi ? this.tokens.load() : null;
        if (!kiwi || !token) { this.store.setMatterStatus(false, "Connect this computer to Kiwi in Settings to get AI suggestions."); return; }
        this.running = true;
        this.store.setMatterStatus(true, null);
        try {
            const client = new KiwiClient(kiwi.serverURL, token, fetch, 120_000, PRODUCTS.kiwi.label);
            // Which local matters are Kiwi's. A failure here (Kiwi's model hanging past the timeout did, every
            // round, from 0.18.8) waits JOINS_RETRY_MS and leaves summaries, naming and drafting to go on.
            const joins = Date.now() >= this.joinsAfter ? joinRequest(this.store.workspace) : null;
            if (joins) try {
                const account = this.store.workspace.feed?.account;
                const answer = await client.joins(joins);
                if (this.store.workspace.preferences.suggestMatters && this.store.workspace.feed?.account === account && this.store.workspace.sync?.targets.some((t) => t === kiwi || (t.product === "kiwi" && t.deviceID === kiwi.deviceID))) this.store.change((w) => applyJoins(w, joins, answer));
            } catch (err) {
                if (disconnected(err)) throw err;
                this.joinsAfter = Date.now() + JOINS_RETRY_MS;
                reportUnlessTransport("joins", err);
            }
            // Summaries first: a sitting's line helps name its matter and draft its row. Each stage fails on its
            // own (`stage`): a Kiwi without the route yet, or a slow model, leaves the stages after it to go on.
            if (!this.noSummaryRoute) await this.summarise(client);
            await this.stage("matters", MATTER_ROUNDS,
                (batch) => matterRequest(this.store.workspace, batch, this.unansweredActivities),
                async (request) => {
                    const answer = await client.matters(request.body);
                    // The person may have kept, dismissed or named some of these meanwhile; applyMatters skips those.
                    return this.store.change((w) => { applyMatters(w, request.ids, answer); });
                },
                (request) => { for (const id of request.ids) this.unansweredActivities.add(id); });
            const draftsDone = await this.stage("drafts", this.draftBacklogCleared ? DRAFT_ROUNDS : BACKLOG_ROUNDS,
                (batch) => draftRequest(this.store.workspace, this.unansweredRows, batch),
                async (request) => {
                    const answer = await client.drafts(request.body);
                    const answered = new Set(answer.drafts.map((d) => d.id));
                    for (const r of request.rows) if (!answered.has(r.id)) this.unansweredRows.add(`${r.id}:${r.activityIDs.length}`);
                    return this.store.change((w) => { applyDrafts(w, request.rows, answer); });
                },
                (request) => { for (const r of request.rows) this.unansweredRows.add(`${r.id}:${r.activityIDs.length}`); });
            if (draftsDone) this.draftBacklogCleared = true;
            const insights = insightRequest(this.store.workspace, Date.now(), this.unansweredMatters);
            if (insights) try {
                const answer = await client.insights(insights);
                const answered = new Set(answer.insights.map((i) => i.id));
                for (const m of insights.matters) if (!answered.has(m.id)) this.unansweredMatters.add(m.id);
                const now = Date.now();
                this.store.change((w) => { applyInsights(w, answer, now); });
            } catch (err) {
                if (disconnected(err)) throw err;
                reportUnlessTransport("insights", err);
            }
            this.store.setMatterStatus(false, null);
        } catch (err) {
            // A slow or failed answer only means suggestions come later (the next round is
            // at most 30 minutes away), so it is not the person's problem: logged, not shown.
            // Only a disconnected computer is theirs to fix.
            reportUnlessTransport("matters", err);
            this.store.setMatterStatus(false, disconnected(err) ? err.message : null);
        } finally {
            this.running = false;
        }
    }

    /**
     * One stage of the round, a batch at a time, up to `rounds` batches: `next` builds the request for a batch size
     * (null when nothing is left), `ask` sends it and applies the answer (false stops the stage). Built for a person
     * with a long backlog (2026-12-04: about 920 rows waiting, many of them blank): before, one batch Kiwi could not
     * answer threw out of the whole round, the same batch was asked again half an hour later, and nothing behind it
     * (nor the stages after it) was ever reached. Now a batch that is too much for Kiwi (`tooMuch`) is asked again at
     * half the size, down to MIN_BATCH, and the smaller size stays for the run; one that still fails at the smallest
     * size is set aside for the run (`setAside`) and the stage goes on with the next. Any other failure (offline)
     * ends this stage only. A disconnected computer still ends the round. True when nothing is left to ask.
     */
    private async stage<R>(name: Stage, rounds: number, next: (batch: number) => R | null, ask: (request: R) => Promise<boolean>, setAside: (request: R) => void): Promise<boolean> {
        let failures = 0;
        for (let round = 0; round < rounds; round++) {
            const request = next(this.batch[name]);
            if (!request) return true;
            try {
                if (!(await ask(request))) return false;
            } catch (err) {
                if (disconnected(err)) throw err;
                // A Kiwi from before summaries (404): not a bug, and not asked again this run.
                if (name === "summaries" && err instanceof KiwiFailure && err.status === 404) { this.noSummaryRoute = true; return false; }
                // A few goes at most: each may have waited out the whole timeout.
                if (!tooMuch(err) || ++failures > 6) { reportUnlessTransport(name, err); return false; }
                if (this.batch[name] > MIN_BATCH[name]) { this.batch[name] = Math.max(MIN_BATCH[name], Math.ceil(this.batch[name] / 2)); console.warn(`[${name}]`, `${err instanceof Error ? err.message : err}; asking ${this.batch[name]} at a time`); }
                else { setAside(request); reportUnlessTransport(name, err); }
            }
        }
        return false;
    }

    /** A line for each finished sitting, a batch at a time, with its screenshots made small when it has some. */
    private async summarise(client: KiwiClient): Promise<void> {
        const done = await this.stage("summaries", this.summaryBacklogCleared ? SUMMARY_ROUNDS : BACKLOG_ROUNDS,
            (batch) => summaryRequest(this.store.workspace, this.unansweredSittings, batch),
            async (request) => {
                for (const s of request.body.sittings) {
                    const images = (request.shots[s.id] ?? []).map((shot) => this.shots.forSummary(shot)).filter((x): x is string => !!x);
                    if (images.length) { s.images = images; s.image = images[0]; } else delete request.shots[s.id];
                }
                const answer = await client.summaries(request.body);
                if (!this.store.workspace.preferences.suggestMatters) return false;
                let got: string[] = [];
                if (!this.store.change((w) => { got = applySummaries(w, request, answer); })) return false;
                const answered = new Set(got);
                for (const id of request.ids) if (!answered.has(id)) this.unansweredSittings.add(id);
                return true;
            },
            (request) => { for (const id of request.ids) this.unansweredSittings.add(id); });
        if (done) this.summaryBacklogCleared = true;
    }
}
