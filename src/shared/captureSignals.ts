/* Pure capture-signal classifiers for mail compose vs. read-only detection, subject extraction,
   Office document save detection, and sent-email trigger detection. */

import { isMail } from "./model";

const GENERIC_MAIL_TITLES = new Set([
    "reminders",
    "reminder",
    "calendar",
    "inbox",
    "all inboxes",
    "sent",
    "sent items",
    "drafts",
    "junk",
    "junk email",
    "deleted items",
    "trash",
    "archive",
    "mail",
    "microsoft outlook",
    "outlook",
    "new message",
    "new email",
    "compose",
    "untitled message",
]);

const GENERIC_WINDOW_TITLES = new Set([
    "desktop",
    "untitled",
    "home",
    "start",
    "welcome",
    "settings",
    "preferences",
    "notifications",
    "notification center",
    "spotlight",
    "finder",
    "downloads",
    "recents",
    "applications",
    "open",
    "save",
    "save as",
    "print",
    "blank",
    "window",
    "document",
    "sheet",
    "presentation",
]);

const escRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * True when `raw` (a window title or document name) carries something specific beyond blank text,
 * the app's own name (with or without vendor prefix), or a generic mail/OS window label.
 */
export function hasMeaningfulTitle(raw: string | null | undefined, app: string): boolean {
    const clean = (raw ?? "").replace(/\s+/g, " ").trim();
    if (!clean) return false;
    const appLower = app.replace(/\s+/g, " ").trim().toLowerCase();
    const shortAppLower = appLower.replace(/^(microsoft|google|adobe)\s+/, "");
    const suffixes = [appLower, shortAppLower, "mail", "message \\((?:html|plain text)\\)"]
        .filter(Boolean)
        .map((s) => (s.startsWith("message ") ? s : escRe(s)));
    let stripped = suffixes.length
        ? clean.replace(new RegExp(`\\s*[-–—|]\\s*(?:${suffixes.join("|")})(?:\\s*[-–—|].*)?$`, "i"), "")
        : clean;
    stripped = stripped.replace(/\s*[-–—]\s*Draft$/i, "").trim();
    const lower = stripped.toLowerCase();
    if (!lower) return false;
    if (lower === appLower || (shortAppLower && lower === shortAppLower)) return false;
    if (GENERIC_MAIL_TITLES.has(lower) || GENERIC_WINDOW_TITLES.has(lower)) return false;
    return true;
}

const COMPOSE_TITLE = /^(new message|new email|compose|untitled message|draft)\b|\bmessage \((?:html|plain text)\)(?=$|[\s\-–—|])|(?:—|-)\s*draft\b|^(re|fw|fwd):\s*.+\b(draft|editing)\b/i;

/**
 * Whether a mail-app foreground window is composing/replying vs. reading/browsing.
 * Returns `null` for non-mail apps or when capture details are insufficient to tell.
 */
export function classifyMailMode(input: {
    ownerID: string;
    title: string | null;
    probeMode?: "compose" | "read" | null;
    screenText?: string | null;
}): "compose" | "read" | null {
    if (!isMail(input.ownerID)) return null;
    if (input.probeMode === "compose" || input.probeMode === "read") return input.probeMode;
    const title = (input.title ?? "").trim();
    const screen = (input.screenText ?? "").trim();
    if (!title && !screen) return null;
    if (title && COMPOSE_TITLE.test(title)) return "compose";
    if (/\b(discard draft|schedule send)\b/i.test(screen)) return "compose";
    if (/\bto\b/i.test(screen) && /\bsubject\b/i.test(screen) && /\b(send|cc|bcc)\b/i.test(screen)) return "compose";
    return "read";
}

/** Extract a meaningful email subject from window title or document name, ignoring generic folder/app titles. */
export function extractMailSubject(title: string | null, documentName?: string | null): string | null {
    const doc = (documentName ?? "").replace(/\s+/g, " ").trim();
    if (doc && !GENERIC_MAIL_TITLES.has(doc.toLowerCase())) return doc;
    const raw = (title ?? "").replace(/\s+/g, " ").trim();
    if (!raw) return null;
    const stripped = raw
        .replace(/\s*[-–—|]\s*(Microsoft Outlook|Outlook|Mail|Message \((?:HTML|Plain Text)\))(\s*[-–—|]\s*.*)?$/i, "")
        .replace(/\s*[-–—]\s*Draft$/i, "")
        .trim();
    if (!stripped || GENERIC_MAIL_TITLES.has(stripped.toLowerCase())) return null;
    return stripped;
}

export type OfficeDocSnapshot = { docKey: string; saved?: boolean; mtimeMs?: number | null };

/** True when the same open Office document transitioned from unsaved to saved, or its file mtime advanced. */
export function detectSaveTrigger(prev: OfficeDocSnapshot | null, next: OfficeDocSnapshot | null): boolean {
    if (!prev || !next || !prev.docKey || prev.docKey !== next.docKey) return false;
    if (prev.saved === false && next.saved === true) return true;
    if (prev.mtimeMs != null && next.mtimeMs != null && next.mtimeMs > prev.mtimeMs) return true;
    return false;
}

export type RectBounds = { x: number; y: number; width: number; height: number };

/**
 * Intersect `bounds` with `displayBounds` before scaling/cropping to `imgSize`, so off-screen
 * window coordinates never include pixels outside the active window.
 */
export function cropRectForDisplay(
    bounds: RectBounds,
    displayBounds: RectBounds,
    imgSize: { width: number; height: number },
): RectBounds | null {
    const left = Math.max(bounds.x, displayBounds.x);
    const top = Math.max(bounds.y, displayBounds.y);
    const right = Math.min(bounds.x + bounds.width, displayBounds.x + displayBounds.width);
    const bottom = Math.min(bounds.y + bounds.height, displayBounds.y + displayBounds.height);
    const visW = right - left;
    const visH = bottom - top;
    if (visW <= 0 || visH <= 0) return null;
    const scaleX = imgSize.width / Math.max(1, displayBounds.width);
    const scaleY = imgSize.height / Math.max(1, displayBounds.height);
    const x = Math.max(0, Math.floor((left - displayBounds.x) * scaleX));
    const y = Math.max(0, Math.floor((top - displayBounds.y) * scaleY));
    const width = Math.min(imgSize.width - x, Math.floor(visW * scaleX));
    const height = Math.min(imgSize.height - y, Math.floor(visH * scaleY));
    if (width < 32 || height < 32) return null;
    return { x, y, width, height };
}
