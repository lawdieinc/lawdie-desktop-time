/* Report a problem (2026-12-22, after Kiwi's): what the person writes, a picture of the window if they snip one,
   and the few facts that help read it, sent by the main process to the problem-reports Lambda
   (infra/problem-reports), which emails it to Lawdie. The snip is drawn with text, pictures and field contents
   hidden (Report.tsx), so nothing on screen can be read from it. Pure. */

/** The Lambda's function URL (infra/problem-reports/deploy.sh prints it). */
export const PROBLEM_REPORT_URL = "https://vv5nbnik47743hnpzvf4jratgi0efxhs.lambda-url.us-east-1.on.aws/";
/** Sent as x-lawdie-key; the Lambda holds its hash (deploy.sh reads it from here). It ships in every install, so it
    keeps out strangers who find the URL, not someone who unpacks the app: the Lambda also caps reports per hour. */
export const PROBLEM_REPORT_KEY = "ltc_ec17472a97c7bc71561cc83b2382f71d0a50967582e886f7";

export const PROBLEM_CATEGORIES = [
    { key: "bug", label: "Something broke", hint: "An error, a screen that will not load, time that was not captured." },
    { key: "feature", label: "Feature request", hint: "Something Time Capture should be able to do." },
    { key: "question", label: "Question", hint: "You are not sure how to do something." },
    { key: "other", label: "Other", hint: "Anything else." },
] as const;
export type ProblemCategory = (typeof PROBLEM_CATEGORIES)[number]["key"];

export const PROBLEM_DESCRIPTION_MAX = 4000;
/** Under the Lambda's 2 MB cap, with room for base64 and JSON. */
export const SNIP_MAX_BYTES = 1_800_000;
const PNG_DATA_URL = "data:image/png;base64,";

export const PROBLEM_PRIVACY_NOTE =
    "We send what you write, the picture if you add one, the app version, your system and your Kiwi email (so we can reply). Nothing else from your workspace is sent. Please don't paste client-confidential details.";

/** What the window hands the main process. */
export type ProblemReportInput = { category: ProblemCategory; description: string; snip: string | null; screen: string };

/** What goes to the Lambda. */
export type ProblemReportPayload = {
    category: ProblemCategory;
    description: string;
    snip?: string;
    context: { version: string; platform: string; os: string; screen: string; account?: string };
};

/** Bytes a base64 data URL decodes to. */
export function dataUrlBytes(dataUrl: string): number {
    const encoded = dataUrl.slice(dataUrl.indexOf(",") + 1);
    const padding = encoded.endsWith("==") ? 2 : encoded.endsWith("=") ? 1 : 0;
    return Math.floor((encoded.length * 3) / 4) - padding;
}

/** The payload for a report from the window, or null when it cannot be sent (no words, too long, a bad picture). */
export function problemPayload(
    input: unknown,
    facts: { version: string; platform: string; os: string; account: string | null },
): ProblemReportPayload | null {
    if (!input || typeof input !== "object") return null;
    const { category, description, snip, screen } = input as Partial<Record<keyof ProblemReportInput, unknown>>;
    if (!PROBLEM_CATEGORIES.some((c) => c.key === category)) return null;
    if (typeof description !== "string") return null;
    const text = description.trim();
    if (!text || text.length > PROBLEM_DESCRIPTION_MAX) return null;
    if (snip !== null && snip !== undefined && (typeof snip !== "string" || !snip.startsWith(PNG_DATA_URL) || dataUrlBytes(snip) > SNIP_MAX_BYTES)) return null;
    return {
        category: category as ProblemCategory,
        description: text,
        ...(typeof snip === "string" ? { snip } : {}),
        context: {
            version: facts.version,
            platform: facts.platform,
            os: facts.os,
            screen: typeof screen === "string" ? screen.slice(0, 40) : "",
            ...(facts.account ? { account: facts.account } : {}),
        },
    };
}
