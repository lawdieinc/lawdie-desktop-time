import { accountOf } from "@shared/feed";
/* Sync to Kiwi, Lawdie CRM or both, main-process side: one token, kept in a file
   encrypted with Electron's safeStorage (Keychain on macOS, DPAPI on Windows, the keyring
   on Linux), never in the workspace or a backup. Both products accept the same token when
   the Time page that minted it registered it with the other. The client and the payload
   are in src/shared and are pure. */

import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { safeStorage } from "electron";
import { KiwiClient, KiwiFailure, PRODUCTS, destinationLabel, productsFor, type Destination, type Product } from "@shared/kiwi";
import { carriedDeletions, markSynced, syncRequest, type SyncRequest, type SyncTarget } from "@shared/model";
import { SYNC_REQUESTS_PER_RUN, halves, itemCount, readLedger, recordSent, refuse, refusedLine, syncPlan, within, type SyncLedger } from "@shared/syncPlan";
import type { Store } from "./store";

export const SYNC_EVERY_MS = 60_000;

export class TokenFile {
    constructor(readonly path: string) {}
    save(token: string): void {
        mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 });
        const data = safeStorage.isEncryptionAvailable() ? safeStorage.encryptString(token) : Buffer.from(token, "utf8");
        writeFileSync(this.path, data, { mode: 0o600 });
    }
    load(): string | null {
        if (!existsSync(this.path)) return null;
        const data = readFileSync(this.path);
        try {
            const token = safeStorage.isEncryptionAvailable() ? safeStorage.decryptString(data) : data.toString("utf8");
            // Just after launch macOS can decrypt with the wrong key and hand back garbage rather than fail (seen on
            // 0.18.7: "Cannot convert argument to a ByteString … index 12 … 65533", the same each time, while a load
            // minutes later was right). A token is printable ASCII; anything else is not read yet, and the next round asks again.
            return /^[\x21-\x7e]+$/.test(token) ? token : null;
        } catch {
            return null;
        }
    }
    delete(): void {
        try { unlinkSync(this.path); } catch { /* already gone */ }
    }
}

/**
 * What each destination has taken (src/shared/syncPlan.ts), one ledger per product and paired device, in a file beside
 * the token: ids and fingerprints only, nothing of the work. Missing or unreadable, everything is sent again, which is
 * safe (the destinations upsert). A computer paired again is a new device, so it sends everything once.
 */
export class SentFile {
    private all: Record<string, SyncLedger> | null = null;
    constructor(readonly path: string) {}
    of(target: Pick<SyncTarget, "product" | "deviceID">): SyncLedger {
        if (!this.all) {
            this.all = {};
            try { for (const [k, v] of Object.entries(JSON.parse(readFileSync(this.path, "utf8")) as Record<string, unknown>)) this.all[k] = readLedger(v); } catch { /* none yet, or unreadable: start over */ }
        }
        return (this.all[`${target.product}:${target.deviceID}`] ??= readLedger(null));
    }
    save(): void {
        if (!this.all) return;
        try { mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 }); writeFileSync(this.path, JSON.stringify(this.all), { mode: 0o600 }); } catch { /* sent again next time */ }
    }
    clear(): void {
        this.all = {};
        try { unlinkSync(this.path); } catch { /* already gone */ }
    }
}

/** A request the destination could not take, where a smaller one may go through or show which item is at fault: too slow, too large, a conflict or a server error. */
const divisible = (err: unknown): boolean => err instanceof KiwiFailure && (err.code === "too_large" || (err.code === "transport" && /timeout|aborted/i.test(err.message)) || (err.code === "http" && [409, 422, 500, 502, 504].includes(err.status ?? 0)));

/** Of those, the ones that say the request was too much rather than that something in it was wrong: only these lower the size tried next. */
const tooMuch = (err: unknown): boolean => err instanceof KiwiFailure && (err.code === "too_large" || err.code === "transport" || [502, 504].includes(err.status ?? 0));

/** How long one sync may go on making requests. */
const SYNC_RUN_MS = 50_000;

const client = (product: Product, serverURL: string, token: string): KiwiClient => new KiwiClient(serverURL, token, fetch, 30_000, PRODUCTS[product].label);

export class Sync {
    private timer: NodeJS.Timeout | null = null;
    /** The largest request each destination has not failed on, for the run: a size that timed out is not tried every minute. */
    private readonly largest = new Map<Product, number>();

    constructor(private readonly store: Store, private readonly tokens: TokenFile, private readonly deviceLabel: string, private readonly sent: SentFile = new SentFile(join(dirname(tokens.path), "sync-sent.json"))) {}

    start(): void {
        this.timer = setInterval(() => { if (this.store.workspace.sync?.autoSync) void this.syncNow(); }, SYNC_EVERY_MS);
        setTimeout(() => { if (this.store.workspace.sync?.autoSync) void this.syncNow(); }, 5_000);
    }

    stop(): void {
        if (this.timer) clearInterval(this.timer);
    }

    /** Pair with the token a Time page showed once. Every chosen product must say hello before anything is stored. */
    async connect(destination: Destination, servers: Partial<Record<Product, string>>, token: string): Promise<boolean> {
        const products = productsFor(destination);
        const names = destinationLabel(products);
        if (this.store.loadFailed) { this.store.error = `Restore or repair the workspace before connecting to ${names}.`; this.store.publish(); return false; }
        const trimmed = token.trim();
        if (!trimmed.startsWith("ldt_")) { this.store.error = `Paste the token ${names} showed when you connected this computer. It starts with ldt_.`; this.store.publish(); return false; }
        this.store.setSyncing(true);
        try {
            const targets: SyncTarget[] = [];
            for (const product of products) {
                const c = client(product, servers[product] ?? PRODUCTS[product].defaultServerURL, trimmed);
                const hello = await c.hello();
                if (product === "kiwi" && this.store.workspace.feed && (!hello.user.id || this.store.workspace.feed.account !== accountOf(c.baseURL, hello.user.id))) throw new Error("This workspace has imports from another Kiwi account. Use a separate workspace for that account.");
                if (!hello.ok) throw new KiwiFailure("bad_response", `${PRODUCTS[product].label} answered in a way this app does not understand.`);
                targets.push({ product, serverURL: c.baseURL, deviceID: hello.device.id, deviceName: hello.device.name, accountEmail: hello.user.email ?? null, lastSyncedAt: null, lastError: null, deletedEntryIDs: carriedDeletions(this.store.workspace.sync, product) });
            }
            this.tokens.save(trimmed);
            // A computer paired again is a new device there: everything is sent once more.
            this.sent.clear();
            const ok = this.store.change((w) => { w.sync = { targets, autoSync: true }; });
            if (!ok) { this.tokens.delete(); return false; }
            const first = targets[0];
            this.store.say(`Connected to ${names} as ${first.accountEmail ?? "your account"}. This ${this.deviceLabel} is “${first.deviceName}” there.`);
        } catch (err) {
            this.store.error = err instanceof Error ? err.message : String(err);
            this.store.publish();
            return false;
        } finally {
            this.store.setSyncing(false);
        }
        await this.syncNow();
        return true;
    }

    disconnect(): void {
        const names = destinationLabel((this.store.workspace.sync?.targets ?? []).map((t) => t.product));
        this.tokens.delete();
        this.sent.clear();
        if (this.store.change((w) => { w.sync = null; })) this.store.say(`Disconnected from ${names}. Nothing more leaves this computer; what was already synced stays in ${names}.`);
    }

    /**
     * Push what each destination has not taken yet (src/shared/syncPlan.ts): only what changed, in small requests, each
     * recorded as it lands. A request the destination cannot take is halved until the item at fault is alone; that item
     * is set aside and named in the target's error while the rest goes through. Safe to repeat: both upsert on the app's ids.
     */
    async syncNow(): Promise<void> {
        const state = this.store.workspace.sync;
        if (!state || this.store.syncing || this.store.loadFailed) return;
        const token = this.tokens.load();
        if (!token) {
            this.store.change((w) => { for (const t of w.sync?.targets ?? []) t.lastError = "The token is missing from this computer. Disconnect and connect again."; });
            return;
        }
        this.store.setSyncing(true);
        try {
            for (const target of state.targets) {
                const ledger = this.sent.of(target);
                const acknowledged: string[] = [];
                try {
                    const c = client(target.product, target.serverURL, token);
                    const now = Date.now();
                    const queue: SyncRequest[] = syncPlan(syncRequest(this.store.workspace, this.store.appVersion, undefined, target), ledger, now);
                    let requests = 0, landed = 0;
                    let last: unknown = null;
                    let slow = false;
                    // The rest goes at the next sync, a minute later: a run is short, so the window never sits "syncing".
                    while (queue.length && requests < SYNC_REQUESTS_PER_RUN && Date.now() - now < SYNC_RUN_MS) {
                        const fits = within(queue.shift()!, this.largest.get(target.product) ?? Infinity);
                        const body = fits[0];
                        queue.unshift(...fits.slice(1));
                        requests += 1;
                        try {
                            await c.sync(body);
                            recordSent(ledger, body, now);
                            acknowledged.push(...body.deleted_entry_ids);
                            landed += 1;
                        } catch (err) {
                            if (!divisible(err)) throw err;
                            last = err;
                            const two = halves(body);
                            if (two) { if (tooMuch(err)) { slow = true; this.largest.set(target.product, Math.ceil(itemCount(body) / 2)); } queue.unshift(...two); continue; }
                            // One item alone failed. That is the item's fault only if the destination is answering at all:
                            // when nothing has landed this run and it does not even say hello, it is down, and nothing is set aside.
                            if (!landed) { try { await c.hello(); landed += 1; } catch { throw err; } }
                            // Not one item: only deletions, or nothing at all. Nothing to set aside, so the sync has failed.
                            if (!refuse(ledger, body, err instanceof Error ? err.message : String(err), now)) throw err;
                        }
                    }
                    // Nothing went through and there is more to send: that is a failed sync, whatever was halved.
                    if (queue.length && !landed && last) throw last;
                    // A run with nothing too much for the destination tries twice the size next time, so one bad hour is not kept for good.
                    const size = this.largest.get(target.product);
                    if (size && !slow && landed) { if (size * 2 >= 200) this.largest.delete(target.product); else this.largest.set(target.product, size * 2); }
                    const at = Date.now();
                    const drained = !queue.length;
                    this.store.change((w) => {
                        const t = w.sync?.targets.find((x) => x.product === target.product);
                        if (!t) return;
                        // "Synced" is said only once everything has gone; a run that stopped at its limit goes on in a minute.
                        if (drained) markSynced(w, at, acknowledged, target.product);
                        else t.deletedEntryIDs = t.deletedEntryIDs.filter((id) => !acknowledged.includes(id));
                        t.lastError = refusedLine(ledger);
                    });
                } catch (err) {
                    const message = err instanceof Error ? err.message : String(err);
                    // What did land stays acknowledged, so a later sync does not send it again.
                    this.store.change((w) => { const t = w.sync?.targets.find((x) => x.product === target.product); if (t) { t.deletedEntryIDs = t.deletedEntryIDs.filter((id) => !acknowledged.includes(id)); t.lastError = message; } });
                } finally {
                    this.sent.save();
                }
            }
        } finally {
            this.store.setSyncing(false);
        }
    }
}
