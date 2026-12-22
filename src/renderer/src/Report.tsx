/* Report a problem (2026-12-22, after Kiwi's): a sheet for what happened, and "Snip the window" for a picture of it.
   Opened from the sidebar and the tray. Snipping goes in two steps, as in Kiwi: first only a small bar shows, so
   the person can open the screen the problem is on (the draft waits here); then Snip lays a layer over the window
   to drag a box on (or take the whole window). The picture is taken by the main process while the window has its
   text, pictures and field contents hidden (`html.snip-mask` in styles.css), so nothing on screen can be read
   from it: what is left is layout, colour and icons. Sent by the main process (src/shared/problemReport.ts). */

import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { PROBLEM_CATEGORIES, PROBLEM_DESCRIPTION_MAX, PROBLEM_PRIVACY_NOTE, type ProblemCategory } from "@shared/problemReport";

type Rect = { x: number; y: number; width: number; height: number };
type Point = { x: number; y: number };
type Phase = "form" | "browse" | "select" | "capturing";

/** A drag shorter than this on either side is a stray click. */
const MIN_DRAG_PX = 8;
const IGNORE = "data-snip-ignore";
const TEXT_MARK = "data-snip-text";

const rectOf = (a: Point, b: Point): Rect => ({ x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width: Math.abs(a.x - b.x), height: Math.abs(a.y - b.y) });
const frame = (): Promise<void> => new Promise((resolve) => requestAnimationFrame(() => resolve()));

/** Hide everything readable, take the picture, put the window back. */
async function snip(rect: Rect): Promise<string | null> {
    // Every element holding text of its own becomes a grey bar (styles.css); all other text is transparent.
    const marked: Element[] = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const parent = node.parentElement;
        if (!parent || !node.textContent?.trim() || parent.closest(`[${IGNORE}],style,script`)) continue;
        if (!parent.hasAttribute(TEXT_MARK)) { parent.setAttribute(TEXT_MARK, ""); marked.push(parent); }
    }
    document.documentElement.classList.add("snip-mask");
    try {
        await frame();
        await frame();
        return await window.lawdie.captureSnip(rect);
    } finally {
        document.documentElement.classList.remove("snip-mask");
        for (const el of marked) el.removeAttribute(TEXT_MARK);
    }
}

export function ReportProblem({ screen, onClose, onSent }: { screen: string; onClose: () => void; onSent: () => void }): ReactNode {
    const [category, setCategory] = useState<ProblemCategory>("bug");
    const [description, setDescription] = useState("");
    const [picture, setPicture] = useState<string | null>(null);
    const [phase, setPhase] = useState<Phase>("form");
    const [sending, setSending] = useState(false);
    const [problem, setProblem] = useState<string | null>(null);
    const [start, setStart] = useState<Point | null>(null);
    const [current, setCurrent] = useState<Point | null>(null);
    const busy = useRef(false);

    useEffect(() => {
        const key = (e: KeyboardEvent): void => {
            if (e.key !== "Escape" || busy.current) return;
            e.preventDefault();
            e.stopPropagation();
            // Escape steps back: from the box to browsing, from browsing to the sheet, from the sheet out.
            if (phase === "select") { setStart(null); setCurrent(null); setPhase("browse"); }
            else if (phase === "browse") setPhase("form");
            else if (phase === "form" && !sending) onClose();
        };
        window.addEventListener("keydown", key, true);
        return () => window.removeEventListener("keydown", key, true);
    }, [phase, sending, onClose]);

    const take = async (rect: Rect): Promise<void> => {
        if (busy.current) return;
        busy.current = true;
        setPhase("capturing");
        try {
            await frame(); // the layer is gone before the picture is taken
            const url = await snip(rect);
            if (url) { setPicture(url); setProblem(null); } else setProblem("The picture could not be made. Try a smaller box.");
        } catch {
            setProblem("The picture could not be made. Please try again.");
        } finally {
            busy.current = false;
            setPhase("form");
        }
    };

    const send = async (): Promise<void> => {
        if (!description.trim() || sending) return;
        setSending(true);
        setProblem(null);
        const failed = await window.lawdie.sendProblemReport({ category, description, snip: picture, screen });
        setSending(false);
        if (failed) setProblem(failed);
        else onSent();
    };

    if (phase === "capturing") return null;

    if (phase === "browse") {
        return createPortal(
            <div className="snip-bar-wrap" {...{ [IGNORE]: "" }}>
                <div className="snip-bar" role="region" aria-label="Snip the window">
                    <span>Show the problem on screen, then press Snip. You can open any screen first.</span>
                    <span className="row gap">
                        <button type="button" className="primary slim" title="Drag a box over the problem." onClick={() => setPhase("select")}>Snip</button>
                        <button type="button" className="quiet slim" title="Back to your report, without a picture." onClick={() => setPhase("form")}>Cancel</button>
                    </span>
                </div>
            </div>,
            document.body,
        );
    }

    if (phase === "select") {
        const box = start && current ? rectOf(start, current) : null;
        return createPortal(
            <div
                className="snip-layer"
                {...{ [IGNORE]: "" }}
                role="dialog"
                aria-modal="true"
                aria-label="Snip the window"
                onPointerDown={(e) => {
                    if (e.button !== 0 || (e.target as HTMLElement).closest(".snip-bar")) return;
                    e.currentTarget.setPointerCapture(e.pointerId);
                    setStart({ x: e.clientX, y: e.clientY });
                    setCurrent({ x: e.clientX, y: e.clientY });
                }}
                onPointerMove={(e) => { if (start) setCurrent({ x: e.clientX, y: e.clientY }); }}
                onPointerUp={(e) => {
                    if (!start) return;
                    const rect = rectOf(start, { x: e.clientX, y: e.clientY });
                    setStart(null);
                    setCurrent(null);
                    if (rect.width >= MIN_DRAG_PX && rect.height >= MIN_DRAG_PX) void take(rect);
                }}
            >
                {box ? <div className="snip-box" style={{ left: box.x, top: box.y, width: box.width, height: box.height }} /> : <div className="snip-dim" />}
                <div className="snip-bar snip-bar-top">
                    <span>Drag a box over the problem. Text and pictures are hidden in the picture.</span>
                    <span className="row gap">
                        <button type="button" className="primary slim" title="A picture of the whole window." onClick={() => void take({ x: 0, y: 0, width: window.innerWidth, height: window.innerHeight })}>Whole window</button>
                        <button type="button" className="quiet slim" title="Back to browsing the app." onClick={() => setPhase("browse")}>Back</button>
                    </span>
                </div>
            </div>,
            document.body,
        );
    }

    const hint = PROBLEM_CATEGORIES.find((c) => c.key === category)?.hint;
    return createPortal(
        <div className="scrim" onClick={() => { if (!sending) onClose(); }}>
            <form className="sheet report-problem" onClick={(e) => e.stopPropagation()} onSubmit={(e) => { e.preventDefault(); void send(); }}>
                <div className="heading"><p className="eyebrow">Help</p><h2 className="display">Report a problem</h2></div>
                <label className="field">
                    <span className="eyebrow">What kind of problem?</span>
                    <select value={category} disabled={sending} title="The kind of problem." onChange={(e) => setCategory(e.target.value as ProblemCategory)}>
                        {PROBLEM_CATEGORIES.map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}
                    </select>
                    {hint && <span className="muted tiny">{hint}</span>}
                </label>
                <label className="field">
                    <span className="eyebrow">What happened?</span>
                    <textarea autoFocus rows={6} value={description} maxLength={PROBLEM_DESCRIPTION_MAX} disabled={sending} placeholder="What were you doing, and what did you expect to happen?" onChange={(e) => { setDescription(e.target.value); setProblem(null); }} />
                </label>
                <div className="field">
                    <span className="eyebrow">Picture of the problem (optional)</span>
                    {picture ? (
                        <>
                            <img className="snip-preview" src={picture} alt="Your snip, with text and pictures hidden" />
                            <span className="row gap">
                                <button type="button" className="quiet slim" disabled={sending} title="Take the picture again." onClick={() => setPhase("browse")}>Retake</button>
                                <button type="button" className="quiet slim" disabled={sending} title="Send the report without a picture." onClick={() => setPicture(null)}>Remove</button>
                            </span>
                        </>
                    ) : (
                        <span><button type="button" className="quiet" disabled={sending} title="Open the screen the problem is on, then drag a box over it." onClick={() => setPhase("browse")}>Snip the window</button></span>
                    )}
                    <span className="muted tiny">You can open any screen first, then drag a box over the problem. Text and pictures are hidden in the picture.</span>
                </div>
                <p className="muted tiny">{PROBLEM_PRIVACY_NOTE}</p>
                {problem && <p className="danger small">{problem}</p>}
                <div className="row between">
                    <span />
                    <span className="row gap">
                        <button type="button" className="quiet" disabled={sending} title="Close without sending." onClick={onClose}>Cancel</button>
                        <button type="submit" className="primary" disabled={!description.trim() || sending} title="Send the report to Lawdie.">{sending ? "Sending…" : "Send report"}</button>
                    </span>
                </div>
            </form>
        </div>,
        document.body,
    );
}
