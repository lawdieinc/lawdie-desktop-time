import { describe, expect, it } from "vitest";
import { classifyMailMode, cropRectForDisplay, detectSaveTrigger, extractMailSubject, hasMeaningfulTitle } from "./captureSignals";

describe("classifyMailMode", () => {
    it("returns null for non-mail apps and honours explicit probeMode", () => {
        expect(classifyMailMode({ ownerID: "com.microsoft.Word", title: "New Message" })).toBeNull();
        expect(classifyMailMode({ ownerID: "com.microsoft.Outlook", title: "Inbox", probeMode: "compose" })).toBe("compose");
        expect(classifyMailMode({ ownerID: "com.microsoft.Outlook", title: "New Message", probeMode: "read" })).toBe("read");
    });

    it("detects compose windows in New Outlook, classic Outlook Message (HTML)/(Plain Text), and Apple Mail, and returns null without evidence", () => {
        expect(classifyMailMode({ ownerID: "com.microsoft.Outlook", title: "New Message - Microsoft Outlook" })).toBe("compose");
        expect(classifyMailMode({ ownerID: "com.microsoft.Outlook", title: "Settlement - Message (HTML)" })).toBe("compose");
        expect(classifyMailMode({ ownerID: "com.microsoft.Outlook", title: "Settlement - Message (Plain Text)" })).toBe("compose");
        expect(classifyMailMode({ ownerID: "com.microsoft.Outlook", title: "Settlement - Message (HTML) - Microsoft Outlook" })).toBe("compose");
        expect(classifyMailMode({ ownerID: "com.apple.mail", title: "RE: Settlement — Draft" })).toBe("compose");
        expect(classifyMailMode({ ownerID: "com.microsoft.Outlook", title: "RE: Settlement", screenText: "Send\nTo: counsel@firm.com\nSubject: RE: Settlement" })).toBe("compose");
        expect(classifyMailMode({ ownerID: "com.microsoft.Outlook", title: "RE: Settlement", screenText: "Discard draft" })).toBe("compose");
        expect(classifyMailMode({ ownerID: "com.microsoft.Outlook", title: null })).toBeNull();
    });

    it("treats inbox, reminders, and plain reading as read-only", () => {
        expect(classifyMailMode({ ownerID: "com.microsoft.Outlook", title: "Inbox - Microsoft Outlook" })).toBe("read");
        expect(classifyMailMode({ ownerID: "com.microsoft.Outlook", title: "Reminders" })).toBe("read");
        expect(classifyMailMode({ ownerID: "com.microsoft.Outlook", title: "RE: Closing checklist", screenText: "Hi team, attached is the checklist." })).toBe("read");
    });
});

describe("extractMailSubject", () => {
    it("strips app suffixes and ignores generic mail titles", () => {
        expect(extractMailSubject("RE: Closing checklist - Microsoft Outlook")).toBe("RE: Closing checklist");
        expect(extractMailSubject("FW: Damages table — Draft")).toBe("FW: Damages table");
        expect(extractMailSubject("Ignored", "Settlement Offer")).toBe("Settlement Offer");
        expect(extractMailSubject("Reminders")).toBeNull();
        expect(extractMailSubject("Inbox - Microsoft Outlook")).toBeNull();
        expect(extractMailSubject("New Message")).toBeNull();
    });
});

describe("detectSaveTrigger", () => {
    it("fires when an open document flips from unsaved to saved or its local mtime advances", () => {
        expect(detectSaveTrigger({ docKey: "/a/Motion.docx", saved: false }, { docKey: "/a/Motion.docx", saved: true })).toBe(true);
        expect(detectSaveTrigger({ docKey: "/a/Motion.docx", saved: true, mtimeMs: 1000 }, { docKey: "/a/Motion.docx", saved: true, mtimeMs: 2500 })).toBe(true);
        expect(detectSaveTrigger({ docKey: "/a/Motion.docx", saved: true, mtimeMs: 1000 }, { docKey: "/a/Motion.docx", saved: true, mtimeMs: 1000 })).toBe(false);
        expect(detectSaveTrigger({ docKey: "/a/Motion.docx", saved: false }, { docKey: "/a/Other.docx", saved: true })).toBe(false);
        expect(detectSaveTrigger(null, { docKey: "/a/Motion.docx", saved: true })).toBe(false);
    });
});

describe("cropRectForDisplay", () => {
    it("intersects off-screen window bounds with the display before cropping", () => {
        const display = { x: 0, y: 0, width: 1440, height: 900 };
        const img = { width: 1440, height: 900 };
        expect(cropRectForDisplay({ x: -200, y: 50, width: 800, height: 600 }, display, img)).toEqual({ x: 0, y: 50, width: 600, height: 600 });
        expect(cropRectForDisplay({ x: 100, y: -100, width: 400, height: 500 }, display, img)).toEqual({ x: 100, y: 0, width: 400, height: 400 });
        expect(cropRectForDisplay({ x: 1200, y: 700, width: 400, height: 300 }, display, { width: 2880, height: 1800 })).toEqual({ x: 2400, y: 1400, width: 480, height: 400 });
        expect(cropRectForDisplay({ x: -500, y: 0, width: 400, height: 300 }, display, img)).toBeNull();
    });
});

describe("hasMeaningfulTitle", () => {
    it("rejects empty, bare app names, and generic mail or OS window titles", () => {
        for (const [title, app] of [
            [null, "Finder"],
            ["   ", "Finder"],
            ["Finder", "Finder"],
            ["Microsoft Outlook", "Microsoft Outlook"],
            ["Outlook", "Microsoft Outlook"],
            ["Acrobat", "Adobe Acrobat"],
            ["Reminders", "Microsoft Outlook"],
            ["Reminders - Microsoft Outlook", "Microsoft Outlook"],
            ["Inbox — Outlook", "Microsoft Outlook"],
            ["Desktop", "Finder"],
            ["Untitled - Microsoft Word", "Microsoft Word"],
            ["New Message", "Microsoft Outlook"],
            ["New Message — Draft", "Microsoft Outlook"],
        ] as const) {
            expect(hasMeaningfulTitle(title, app)).toBe(false);
        }
    });

    it("accepts real document names, subjects, and call titles", () => {
        for (const [title, app] of [
            ["Lease.docx", "Microsoft Word"],
            ["RE: Settlement", "Microsoft Outlook"],
            ["Pillow exhibit A.pdf", "Acrobat"],
            ["Lunch?", "Microsoft Outlook"],
            ["FW: Board pack", "Microsoft Outlook"],
            ["Meeting | Microsoft Teams", "Microsoft Teams"],
            ["Untitled Lease Draft.docx", "Microsoft Word"],
        ] as const) {
            expect(hasMeaningfulTitle(title, app)).toBe(true);
        }
    });
});
