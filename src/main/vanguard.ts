import type { Store } from "./store";

/** These replace the live services only under the launcher's explicit flag. No token,
 * transport, or timer is created, even if the presenter changes Settings. */
export function vanguardServices(store: Store) {
    const idle = () => {};
    const pull = async () => {};
    const syncNow = async () => { store.change((w) => { for (const t of w.sync?.targets ?? []) { t.lastSyncedAt = new Date().toISOString(); t.lastError = null; } }); };
    return {
        tokens: { load: () => null },
        sync: { start: idle, stop: idle, syncNow, connect: async (..._args: unknown[]) => true, disconnect: idle },
        feed: { start: idle, stop: idle, cancel: idle, pull },
        meetings: { start: idle, stop: idle, cancel: idle, pull },
        matters: { start: idle, stop: idle, suggest: async (..._args: unknown[]) => {} },
    };
}
