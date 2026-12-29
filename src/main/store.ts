import { refreshReceipts } from "@shared/feed";
/* The one place the workspace changes. Every mutation runs on a copy, is written to disk,
   and only then becomes the live state and reaches the window — the Swift app's rule,
   kept. A failed write leaves the old state and reports the error. */

import { WorkspaceError, emptyWorkspace, recover, validate, type Workspace } from "@shared/model";
import type { AppState, ExtensionBridgeStatus } from "@shared/state";
import type { WorkspaceFile } from "./workspace";

export type { AppState };

export class Store {
    workspace: Workspace = emptyWorkspace();
    syncing = false;
    feedStatus: AppState["feed"] = { running: false, error: null };
    meetingsStatus: AppState["meetings"] = { running: false, error: null };
    delegationsStatus: AppState["delegations"] = { running: false, error: null };
    loadFailed = false;
    error: string | null = null;
    notice: string | null = null;
    matters: AppState["matters"] = { running: false, error: null };
    updateReady: string | null = null;
    missing: AppState["missing"] = { screenRecording: false, accessibility: false };
    /** The browser extension's bridge: set at launch by nativeHost.ts, then by extensionInbox.ts as files arrive. Never saved. */
    extensionBridge: ExtensionBridgeStatus = { registered: false, browsers: [], lastReceivedAt: null, error: null };
    private listeners = new Set<(state: AppState) => void>();

    constructor(readonly file: WorkspaceFile, readonly appVersion: string, readonly platform: NodeJS.Platform = process.platform) {
        try {
            this.workspace = file.load();
        } catch (err) {
            this.loadFailed = true;
            this.error = `Could not open your workspace. Your file has been left untouched. ${err instanceof Error ? err.message : String(err)}`;
            return;
        }
        const recovered = this.workspace.timer !== null;
        recover(this.workspace, Date.now());
        // A save that fails here is not a workspace that could not be opened: the next change saves again.
        try { file.save(this.workspace); } catch (err) { this.error = `Your workspace could not be saved. ${err instanceof Error ? err.message : String(err)}`; }
        if (recovered) this.notice = "Your previous timer was saved at its last heartbeat. Start a new timer when you're ready.";
    }

    snapshot(): AppState {
        return { workspace: this.workspace, extensionBridge: this.extensionBridge,feed: this.feedStatus, meetings: this.meetingsStatus, delegations: this.delegationsStatus, syncing: this.syncing, loadFailed: this.loadFailed, error: this.error, notice: this.notice, matters: this.matters, updateReady: this.updateReady, missing: this.missing, platform: this.platform, appVersion: this.appVersion, workspacePath: this.file.path };
    }

    subscribe(listener: (state: AppState) => void): () => void {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    }

    publish(): void {
        const state = this.snapshot();
        for (const listener of this.listeners) listener(state);
    }

    /** Apply a mutation. Returns false (and sets `error`) when it was refused or could not be saved. */
    change(mutation: (w: Workspace) => void): boolean {
        if (this.loadFailed) {
            this.error = "The workspace could not be loaded. Restore a backup or repair the file before making changes.";
            this.publish();
            return false;
        }
        const before = JSON.stringify(this.workspace);
        const next = structuredClone(this.workspace);
        try {
            mutation(next);
            refreshReceipts(next);
            validate(next);
            if (JSON.stringify(next) !== before) this.file.save(next);
            this.workspace = next;
            this.publish();
            return true;
        } catch (err) {
            this.error = err instanceof WorkspaceError || err instanceof Error ? err.message : String(err);
            // A WorkspaceError is a message for the person (a refusal), not a bug, except the one
            // that says a change produced a file the validator rejects: that is always a bug.
            if (!(err instanceof WorkspaceError) || /invalid data/.test(err.message)) this.onError?.("store", err);
            this.publish();
            return false;
        }
    }

    /** Where a failed change is reported (src/main/errors.ts); set by index.ts. */
    onError: ((scope: string, err: unknown) => void) | null = null;

    setFeedStatus(running: boolean, error: string | null): void { this.feedStatus = { running, error }; this.publish(); }
    setMeetingsStatus(running: boolean, error: string | null): void { this.meetingsStatus = { running, error }; this.publish(); }
    setDelegationsStatus(running: boolean, error: string | null): void { this.delegationsStatus = { running, error }; this.publish(); }

    setExtensionBridge(status: Pick<ExtensionBridgeStatus, "registered" | "browsers" | "error">): void { this.extensionBridge = { ...this.extensionBridge, ...status }; this.publish(); }
    setExtensionBridgeLastReceived(iso: string): void { this.extensionBridge = { ...this.extensionBridge, lastReceivedAt: iso }; this.publish(); }

    setSyncing(on: boolean): void {
        this.syncing = on;
        this.publish();
    }

    setMatterStatus(running: boolean, error: string | null): void {
        this.matters = { running, error };
        this.publish();
    }

    setUpdateReady(version: string): void {
        this.updateReady = version;
        this.publish();
    }

    /** Publishes only on a change: it is checked every few seconds. */
    setMissing(missing: AppState["missing"]): void {
        if (missing.screenRecording === this.missing.screenRecording && missing.accessibility === this.missing.accessibility) return;
        this.missing = missing;
        this.publish();
    }

    say(notice: string | null): void {
        this.notice = notice;
        this.publish();
    }

    clearError(): void {
        this.error = null;
        this.publish();
    }
}
