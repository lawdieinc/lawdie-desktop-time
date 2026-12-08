import { readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { parseFirmWorld, type FirmWorld } from "@shared/firmDemo";
import type { Store } from "./store";

/** The facts of the demo in `dir` (resources/demo/<key>): its world.json, which must carry the folder's own name. */
export function loadFirmWorld(dir: string): FirmWorld {
    const world = parseFirmWorld(readFileSync(join(dir, "world.json"), "utf8"));
    if (world.key !== basename(dir)) throw new Error(`The firm demo in ${basename(dir)} names itself ${world.key}.`);
    return world;
}

/** These replace the live services only under the launcher's explicit flag. No token,
 * transport, or timer is created, even if the presenter changes Settings. */
export function offlineServices(store: Store) {
    const idle = () => {};
    const pull = async () => {};
    const syncNow = async () => { store.change((w) => { for (const t of w.sync?.targets ?? []) { t.lastSyncedAt = new Date().toISOString(); t.lastError = null; } }); };
    return {
        tokens: { load: () => null },
        sync: { start: idle, stop: idle, syncNow, connect: async (..._args: unknown[]) => true, disconnect: idle },
        feed: { start: idle, stop: idle, cancel: idle, pull },
        meetings: { start: idle, stop: idle, cancel: idle, pull },
        delegations: { start: idle, stop: idle, cancel: idle, pull },
        matters: { start: idle, stop: idle, suggest: async (..._args: unknown[]) => {} },
    };
}
