/* Delegated email chaining (same-domain colleague CC completion prompt).
   Never starts a clock or bills a colleague's time: links the colleague's outbound email back to the
   attorney's earlier preliminary work and surfaces a prompt in Activity -> To review for judgment. */

import {
    WorkspaceError,
    isAdmin,
    isPersonal,
    keepStretch,
    project,
    projectNamed,
    saveEntry,
    uuid,
    type Activity,
    type Evidence,
    type NarrativeSource,
    type TimeEntry,
    type Workspace,
} from "./model";

export type DelegatedParticipant = { name: string | null; email: string };
export type DelegatedInstruction = { id: string; sentAt: string; subject: string; preview: string };
export type DelegatedChain = {
    id: string;
    conversationID: string | null;
    sentAt: string;
    delegate: DelegatedParticipant;
    recipients: DelegatedParticipant[];
    subject: string;
    preview: string;
    instruction: DelegatedInstruction | null;
    webLink: string | null;
    status: "pending" | "kept" | "dismissed";
    linkedActivityIDs: string[];
    keptEntryID?: string | null;
};
export type DelegationMailbox = {
    provider: "microsoft";
    status: "ok" | "not_connected" | "reconnect" | "no_mail" | "error";
    email: string | null;
};
export type DelegationsState = {
    since: string;
    list: DelegatedChain[];
    mailbox: DelegationMailbox | null;
    lastFetchedAt: string | null;
};
export type KeepDelegationInput = {
    description: string;
    matter: string | null;
    hours: number;
    billable: boolean;
    includeLinked?: boolean;
};

export const DELEGATIONS_LOOKBACK_MS = 2 * 86_400_000;
const PRELIMINARY_LOOKBACK_MS = 7 * 86_400_000;
const INSTRUCTION_WINDOW_BEFORE_MS = 15 * 60_000;
const INSTRUCTION_WINDOW_AFTER_MS = 5 * 60_000;
const DELEGATIONS_STORE_MAX = 200;

const STOP_WORDS = new Set([
    "about", "after", "again", "already", "also", "been", "before", "being", "below", "between",
    "both", "could", "draft", "email", "file", "from", "have", "here", "into", "just", "kind",
    "letter", "matter", "message", "more", "most", "need", "only", "other", "please", "regarding",
    "reply", "send", "sent", "should", "some", "such", "that", "their", "them", "then", "there",
    "these", "they", "this", "those", "through", "update", "very", "want", "were", "what", "when",
    "where", "which", "while", "with", "would", "your",
]);

const ms = (isoText: string): number => Date.parse(isoText);
const iso = (t: number): string => new Date(t).toISOString();
const str = (v: unknown, max: number): string | null => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);
const localDayOf = (isoText: string): string => { const d = new Date(isoText); return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`; };

export function ensureDelegations(w: Workspace, now: number): DelegationsState {
    return (w.delegations ??= { since: iso(now), list: [], mailbox: null, lastFetchedAt: null });
}

export function delegationsWindow(w: Workspace, now: number): { from: string; to: string } {
    const since = w.delegations ? ms(w.delegations.since) : now;
    return { from: iso(Math.max(since, now - DELEGATIONS_LOOKBACK_MS) - 3_600_000), to: iso(now) };
}

function parseParticipant(raw: unknown): DelegatedParticipant | null {
    const p = raw as Record<string, unknown> | null;
    const email = str(p?.email, 320)?.toLowerCase();
    if (!email || !email.includes("@")) return null;
    return { name: str(p?.name, 160), email };
}

/** Validate and normalize Kiwi's `GET /desktop-time/delegated-chains` payload. */
export function parseDelegations(raw: unknown): {
    chains: Omit<DelegatedChain, "status" | "linkedActivityIDs">[];
    mailbox: DelegationMailbox;
} {
    const r = raw as { chains?: unknown; mailbox?: unknown } | null;
    const mb = (r?.mailbox ?? null) as Record<string, unknown> | null;
    const statuses = new Set(["ok", "not_connected", "reconnect", "no_mail", "error"]);
    if (!r || !Array.isArray(r.chains) || !mb || mb.provider !== "microsoft" || !statuses.has(String(mb.status))) {
        throw new WorkspaceError("Kiwi sent an invalid delegated-chains response.");
    }
    const chains: Omit<DelegatedChain, "status" | "linkedActivityIDs">[] = [];
    for (const item of r.chains as Record<string, unknown>[]) {
        const id = str(item?.id, 400);
        const sentAt = typeof item?.sent_at === "string" ? ms(item.sent_at) : NaN;
        const delegate = parseParticipant(item?.delegate);
        const recipients = (Array.isArray(item?.recipients) ? item.recipients : [])
            .map(parseParticipant)
            .filter((x): x is DelegatedParticipant => !!x);
        if (!id || !Number.isFinite(sentAt) || !delegate || !recipients.length) continue;
        const instrRaw = (item?.instruction ?? null) as Record<string, unknown> | null;
        const instrSent = typeof instrRaw?.sent_at === "string" ? ms(instrRaw.sent_at) : NaN;
        const instruction: DelegatedInstruction | null = instrRaw && str(instrRaw.id, 400) && Number.isFinite(instrSent)
            ? {
                id: str(instrRaw.id, 400)!,
                sentAt: iso(instrSent),
                subject: str(instrRaw.subject, 300) ?? "(No subject)",
                preview: str(instrRaw.preview, 400) ?? "",
            }
            : null;
        chains.push({
            id,
            conversationID: str(item?.conversation_id, 400),
            sentAt: iso(sentAt),
            delegate,
            recipients,
            subject: str(item?.subject, 300) ?? "(No subject)",
            preview: str(item?.preview, 400) ?? "",
            instruction,
            webLink: str(item?.web_link, 1000),
        });
    }
    return {
        chains,
        mailbox: {
            provider: "microsoft",
            status: mb.status as DelegationMailbox["status"],
            email: str(mb.email, 320)?.toLowerCase() ?? null,
        },
    };
}

function subjectTokens(subjects: readonly (string | undefined)[]): { matterCodes: string[]; words: string[] } {
    const joined = subjects.filter(Boolean).join(" ");
    const matterCodes = [...new Set(
        (joined.match(/\b\d{3,6}[.\-/]\d{2,6}\b/g) ?? []).map((s) => s.toLowerCase()),
    )];
    const words = [...new Set(
        joined
            .toLowerCase()
            .replace(/^(?:\s*(?:re|fw|fwd)\s*:\s*)+/gi, "")
            .split(/[^a-z0-9]+/)
            .filter((w) => w.length >= 4 && !STOP_WORDS.has(w) && !/^\d+$/.test(w)),
    )];
    return { matterCodes, words };
}

function activitySearchText(a: Activity): string {
    return [
        a.matter,
        a.title,
        a.document?.name,
        a.document?.path,
        a.document?.excerpt,
        a.screenText,
        a.summary?.text,
        a.url,
    ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
}

/**
 * Link a delegated completion email back to earlier preliminary work captured on this computer
 * (never later work, never read-only email, never Personal, never unrelated proximity work, and never across days).
 */
export function linkPreliminaryWork(
    chain: Pick<DelegatedChain, "sentAt" | "subject" | "instruction">,
    activities: readonly Activity[],
): string[] {
    const sentMs = ms(chain.sentAt);
    const earliestMs = sentMs - PRELIMINARY_LOOKBACK_MS;
    const instrMs = chain.instruction ? ms(chain.instruction.sentAt) : null;
    const { matterCodes, words } = subjectTokens([chain.subject, chain.instruction?.subject]);

    const matched = activities
        .filter((a) => {
            if (a.disposition !== "pending" || a.mailReadOnly || isPersonal(a.matter)) return false;
            const startMs = ms(a.startedAt);
            if (!(startMs < sentMs && startMs >= earliestMs)) return false;

            const haystack = activitySearchText(a);
            if (!haystack) return false;
            const matchedCode = matterCodes.some((c) => haystack.includes(c));
            if (matchedCode) return true;
            const matchedWords = words.filter((w) => haystack.includes(w));
            if (matchedWords.length >= 2) return true;
            if (words.length === 1 && words[0].length >= 6 && matchedWords.length === 1) return true;
            const inWindow = instrMs !== null && startMs >= instrMs - INSTRUCTION_WINDOW_BEFORE_MS && startMs <= instrMs + INSTRUCTION_WINDOW_AFTER_MS;
            if (inWindow && matchedWords.length >= 1) return true;
            return false;
        })
        .sort((a, b) => ms(a.startedAt) - ms(b.startedAt));

    if (!matched.length) return [];
    const instrDay = chain.instruction ? localDayOf(chain.instruction.sentAt) : null;
    const anchorDay = instrDay && matched.some((a) => localDayOf(a.startedAt) === instrDay)
        ? instrDay
        : localDayOf(matched[matched.length - 1].startedAt);
    return matched.filter((a) => localDayOf(a.startedAt) === anchorDay).map((a) => a.id);
}

/** Concise editable narrative from the attorney's perspective describing the delegated work. */
export function defaultDelegationDescription(chain: Pick<DelegatedChain, "subject" | "recipients" | "delegate">): string {
    const cleanSubject = chain.subject.replace(/^(?:\s*(?:re|fw|fwd)\s*:\s*)+/i, "").trim() || chain.subject;
    const firstRecipient = chain.recipients[0]?.name || chain.recipients[0]?.email || "recipient";
    const others = chain.recipients.length > 1 ? ` and ${chain.recipients.length - 1} more` : "";
    return `Prepared instructions and correspondence to ${firstRecipient}${others} regarding ${cleanSubject}`;
}

/** Merge fetched delegated chains into workspace state, linking preliminary work without resurrecting reviewed chains. */
export function applyDelegations(
    w: Workspace,
    answer: ReturnType<typeof parseDelegations>,
    now: number,
): number {
    const s = ensureDelegations(w, now);
    s.mailbox = answer.mailbox;
    s.lastFetchedAt = iso(now);
    const sinceMs = ms(s.since) - 60_000;
    let added = 0;
    for (const incoming of answer.chains) {
        if (ms(incoming.sentAt) < sinceMs) continue;
        const existing = s.list.find((x) => x.id === incoming.id);
        if (existing) {
            if (existing.status === "pending") {
                existing.linkedActivityIDs = linkPreliminaryWork(existing, w.activities);
            }
            continue;
        }
        const fresh: DelegatedChain = {
            ...incoming,
            status: "pending",
            linkedActivityIDs: linkPreliminaryWork(incoming, w.activities),
        };
        s.list.push(fresh);
        added++;
    }
    for (const item of s.list) {
        if (item.status === "pending") {
            item.linkedActivityIDs = linkPreliminaryWork(item, w.activities);
        }
    }
    s.list.sort((a, b) => ms(a.sentAt) - ms(b.sentAt));
    if (s.list.length > DELEGATIONS_STORE_MAX) {
        s.list.splice(0, s.list.length - DELEGATIONS_STORE_MAX);
    }
    return added;
}

export function dismissDelegation(w: Workspace, id: string): boolean {
    const chain = w.delegations?.list.find((d) => d.id === id && d.status === "pending");
    if (!chain) return false;
    chain.status = "dismissed";
    return true;
}

function freeSpanOnDay(w: Workspace, anchorMs: number, seconds: number, now: number): { startedAt: string; endedAt: string } {
    const durMs = Math.max(60_000, Math.round(seconds * 1000));
    const dayStart = new Date(anchorMs);
    dayStart.setHours(0, 0, 0, 0);
    const minStart = dayStart.getTime();
    const maxEnd = Math.min(now, minStart + 86_400_000 - 1000);
    const overlapsExisting = (s: number, e: number): boolean =>
        w.entries.some((x) => ms(x.startedAt) < e && ms(x.endedAt) > s)
        || (!!w.timer && ms(w.timer.startedAt) < e && now > s);

    // Try ending at anchor first, then walk backward in 5-minute steps on that day, then forward within day.
    const clampedEnd = Math.min(maxEnd, Math.max(minStart + durMs, anchorMs));
    for (let end = clampedEnd; end - durMs >= minStart; end -= 5 * 60_000) {
        if (!overlapsExisting(end - durMs, end)) return { startedAt: iso(end - durMs), endedAt: iso(end) };
    }
    for (let end = clampedEnd + 5 * 60_000; end <= maxEnd; end += 5 * 60_000) {
        if (!overlapsExisting(end - durMs, end)) return { startedAt: iso(end - durMs), endedAt: iso(end) };
    }
    throw new WorkspaceError("Could not find a free time slot on that day without overlapping existing entries.");
}

function buildDelegationEvidence(chain: DelegatedChain): { sources: NarrativeSource[]; evidence: Record<string, Evidence> } {
    const sources: NarrativeSource[] = [];
    const evidence: Record<string, Evidence> = {};
    const outId = `delegation:${chain.id}`;
    const delegateLabel = chain.delegate.name || chain.delegate.email;
    const recipientLabel = chain.recipients.map((r) => r.name || r.email).join(", ");
    sources.push({ id: outId, kind: "email", label: `${delegateLabel} -> ${recipientLabel}: ${chain.subject}` });
    evidence[outId] = {
        id: outId,
        kind: "email",
        subject: chain.subject,
        when: chain.sentAt,
        ...(chain.preview ? { body: chain.preview } : {}),
        ...(chain.webLink ? { link: chain.webLink } : {}),
    };
    if (chain.instruction) {
        const inId = `delegation:${chain.id}:instruction`;
        sources.push({ id: inId, kind: "email", label: `Instructions: ${chain.instruction.subject}` });
        evidence[inId] = {
            id: inId,
            kind: "email",
            subject: chain.instruction.subject,
            when: chain.instruction.sentAt,
            ...(chain.instruction.preview ? { body: chain.instruction.preview } : {}),
        };
    }
    return { sources, evidence };
}

/**
 * Keep a delegated completion prompt as a TimeEntry using the attorney's chosen hours, matter, and narrative.
 * Never counts the colleague's elapsed time; attaches both the linked preliminary work and the email chain as evidence.
 */
export function keepDelegation(w: Workspace, id: string, input: KeepDelegationInput, now: number): TimeEntry {
    const chain = w.delegations?.list.find((d) => d.id === id && d.status === "pending");
    if (!chain) throw new WorkspaceError("This delegated prompt has already been reviewed.");
    const description = input.description.trim();
    if (!description) throw new WorkspaceError("Add a description.");
    if (!Number.isFinite(input.hours) || input.hours <= 0 || input.hours > 24) {
        throw new WorkspaceError("Enter hours between 0 and 24.");
    }
    const hours = Math.round(input.hours * 100) / 100;
    const matter = input.matter?.trim() || null;
    if (matter && isPersonal(matter)) {
        throw new WorkspaceError("Personal is not a matter. Dismiss this prompt instead.");
    }
    if (matter && isAdmin(matter)) {
        throw new WorkspaceError("Non-billable admin is not a matter. Keep internal time without a matter, or dismiss this prompt.");
    }
    const rawLinked = input.includeLinked === false
        ? []
        : chain.linkedActivityIDs
            .map((aid) => w.activities.find((a) => a.id === aid && a.disposition === "pending" && !a.mailReadOnly && !isPersonal(a.matter)))
            .filter((a): a is Activity => !!a);
    const instrDay = chain.instruction ? localDayOf(chain.instruction.sentAt) : null;
    const linkedDay = rawLinked.length
        ? (instrDay && rawLinked.some((a) => localDayOf(a.startedAt) === instrDay) ? instrDay : localDayOf(rawLinked[rawLinked.length - 1].startedAt))
        : null;
    const linked = linkedDay ? rawLinked.filter((a) => localDayOf(a.startedAt) === linkedDay) : [];

    const { sources: emailSources, evidence: emailEvidence } = buildDelegationEvidence(chain);
    const delegateName = chain.delegate.name || chain.delegate.email;
    const delegationReason = `Completed by ${delegateName} on your instructions (you were CC’d).`;

    let entry: TimeEntry;
    if (linked.length > 0) {
        entry = keepStretch(
            w,
            linked.map((a) => a.id),
            { description, projectID: null, matter, billable: input.billable, hours },
            now,
        );
        entry.sources = [...(entry.sources ?? []), ...emailSources];
        entry.parts = [{ text: description, evidence: entry.sources.map((s) => s.id), slot: null }];
        entry.reasons = [...(entry.reasons ?? []), delegationReason];
        w.evidence = { ...w.evidence, ...emailEvidence };
    } else {
        const proj = matter ? projectNamed(w, matter) : null;
        const anchor = ms(chain.instruction?.sentAt ?? chain.sentAt);
        const span = freeSpanOnDay(w, anchor, hours * 3600, now);
        entry = {
            id: uuid(),
            description,
            projectID: proj?.id ?? null,
            ...span,
            billable: input.billable,
            hourlyRate: proj ? project(w, proj.id)?.hourlyRate ?? 0 : 0,
            source: "manual",
            activityID: null,
            hours,
            sources: emailSources,
            parts: [{ text: description, evidence: emailSources.map((s) => s.id), slot: null }],
            reasons: [delegationReason, "Entered by you from the delegated email completion prompt."],
        };
        w.evidence = { ...w.evidence, ...emailEvidence };
        saveEntry(w, entry, now);
    }

    chain.status = "kept";
    chain.keptEntryID = entry.id;
    return entry;
}
