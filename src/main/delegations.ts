import { KiwiClient, KiwiFailure } from "@shared/kiwi";
import { applyDelegations, delegationsWindow, parseDelegations } from "@shared/delegations";
import type { Store } from "./store";
import type { TokenFile } from "./sync";

/**
 * Delegated email chains through Kiwi (src/shared/delegations.ts): every 15 minutes
 * while "Follow delegated emails" is on and Kiwi is connected, checks recent firm-domain
 * emails where a colleague CC'd the user on an external email. Never starts a clock or
 * bills automatically; only links back to earlier work and prompts review.
 */
export class Delegations {
    private timer: NodeJS.Timeout | null = null;
    private initial: NodeJS.Timeout | null = null;
    private running = false;
    private generation = 0;
    private noRoute = false;

    constructor(private readonly store: Store, private readonly tokens: TokenFile) {}

    start(): void {
        this.timer = setInterval(() => void this.pull(), 15 * 60_000);
        this.initial = setTimeout(() => void this.pull(), 25_000);
    }

    stop(): void {
        this.generation++;
        if (this.timer) clearInterval(this.timer);
        if (this.initial) clearTimeout(this.initial);
    }

    cancel(): void {
        this.generation++;
    }

    async pull(): Promise<void> {
        const prefs = () => this.store.workspace.preferences;
        if (this.running || this.noRoute || this.store.loadFailed || this.store.workspace.demo || !prefs().followDelegations) return;
        const target = this.store.workspace.sync?.targets.find((t) => t.product === "kiwi");
        const token = this.tokens.load();
        if (!target || !token) return;
        const generation = this.generation;
        const active = () =>
            generation === this.generation
            && !!prefs().followDelegations
            && !!this.store.workspace.sync?.targets.some((t) => t.product === "kiwi" && t.serverURL === target.serverURL);
        this.running = true;
        this.store.setDelegationsStatus(true, null);
        let error: string | null = null;
        try {
            const client = new KiwiClient(target.serverURL, token);
            const now = Date.now();
            const window = delegationsWindow(this.store.workspace, now);
            const answer = parseDelegations(await client.delegatedChains(window.from, window.to));
            if (!active()) return;
            this.store.change((w) => { applyDelegations(w, answer, Date.now()); });
        } catch (err) {
            if (err instanceof KiwiFailure && err.status === 404) {
                this.noRoute = true;
            } else {
                error = err instanceof Error ? err.message : "Could not check delegated emails.";
            }
        } finally {
            this.running = false;
            this.store.setDelegationsStatus(false, generation === this.generation ? error : null);
        }
    }
}
