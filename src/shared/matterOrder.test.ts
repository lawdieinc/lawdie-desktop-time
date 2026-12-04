import { describe, expect, it } from "vitest";
import { addProject, emptyWorkspace, keepStretch, validate, type Activity, type Workspace } from "./model";
import { matterOrderOf, matterUse, orderMatters } from "./matterOrder";

const T0 = new Date(2026, 10, 10, 9, 0, 0).getTime();
const at = (minutes: number): string => new Date(T0 + minutes * 60_000).toISOString();
const NOW = T0 + 10 * 3_600_000;
const act = (id: string, from: number, to: number, matter: string): Activity => ({ id, app: "Microsoft Word", ownerID: "com.microsoft.Word", title: `${matter}.docx`, startedAt: at(from), endedAt: at(to), endedBy: "switched", disposition: "pending", matter, matterBy: "person" });

/** Beta: 60 minutes kept, early. acme: 10 minutes waiting, later. Zed: 20 minutes waiting, latest; 5 dismissed minutes do not count. Carter: made by hand, no time. */
const build = (): Workspace => {
    const w = emptyWorkspace();
    w.activities.push(act("b", 0, 60, "Beta deal"));
    keepStretch(w, ["b"], { description: "Drafted the term sheet", projectID: null, matter: "Beta deal", billable: true }, NOW);
    w.activities.push(act("a", 120, 130, "acme lease"), act("z", 200, 220, "Zed appeal"), { ...act("x", 300, 305, "acme lease"), disposition: "dismissed" });
    return w;
};
const names = ["Zed appeal", "Beta deal", "acme lease", "Carter trust"];
const sort = (w: Workspace, order: "recent" | "name" | "used"): string[] => orderMatters(names, (n) => n, matterUse(w), order);

describe("the order matters are listed in", () => {
    it("is most recent unless another is picked", () => {
        expect(matterOrderOf({})).toBe("recent");
        expect(matterOrderOf({ matterOrder: "used" })).toBe("used");
    });
    it("lists by name without regard to case", () => {
        expect(sort(build(), "name")).toEqual(["acme lease", "Beta deal", "Carter trust", "Zed appeal"]);
    });
    it("lists the matter last worked on first, and one with no time by name after", () => {
        expect(sort(build(), "recent")).toEqual(["Zed appeal", "acme lease", "Beta deal", "Carter trust"]);
    });
    it("lists the matter with the most kept and waiting time first; dismissed time does not count", () => {
        const w = build();
        expect(sort(w, "used")).toEqual(["Beta deal", "Zed appeal", "acme lease", "Carter trust"]);
        expect(matterUse(w).get("acme lease")?.seconds).toBe(600);
        expect(matterUse(w).get("beta deal")?.seconds).toBe(3600);
    });
    it("counts a matter just made as recent", () => {
        const w = build();
        addProject(w, { name: "Carter trust" }, NOW);
        expect(sort(w, "recent")[0]).toBe("Carter trust");
    });
});

describe("a matter made by hand", () => {
    it("is added with its client, rate and number, and the workspace stays valid", () => {
        const w = build();
        const p = addProject(w, { name: "  Carter trust ", client: "Carter family", hourlyRate: 450, matterNumber: "2026-014" }, NOW);
        expect(p).toMatchObject({ name: "Carter trust", nameBy: "person", client: "Carter family", hourlyRate: 450, matterNumber: "2026-014", archived: false });
        expect(validate(w).projects).toHaveLength(2);
    });
    it("is refused without a name, as Personal, with a bad rate, or under an open matter's name", () => {
        const w = build();
        expect(() => addProject(w, { name: "  " }, NOW)).toThrow("Give the matter a name.");
        expect(() => addProject(w, { name: "personal" }, NOW)).toThrow("Personal is not a matter");
        expect(() => addProject(w, { name: "New one", hourlyRate: -1 }, NOW)).toThrow("valid hourly rate");
        expect(() => addProject(w, { name: "beta DEAL" }, NOW)).toThrow("already a matter");
        expect(w.projects).toHaveLength(1);
    });
    it("takes the time already waiting under its name when that is kept", () => {
        const w = build();
        const p = addProject(w, { name: "Zed appeal", hourlyRate: 300 }, NOW);
        const e = keepStretch(w, ["z"], { description: "Outlined the brief", projectID: null, matter: "zed appeal", billable: true }, NOW);
        expect(e.projectID).toBe(p.id);
        expect(e.hourlyRate).toBe(300);
    });

    // Found in review: a waiting sitting counted from its first moment to its last, whatever was cut out of it.
    it("counts a waiting sitting's own time, not its span", () => {
        const w = emptyWorkspace();
        const t = (m: number): string => new Date(Date.UTC(2026, 11, 3, 9, m)).toISOString();
        w.activities.push({ id: "x", app: "Browser", ownerID: "b", title: null, startedAt: t(0), endedAt: t(180), endedBy: "switched", disposition: "pending", matter: "A", sittings: [{ startedAt: t(0), endedAt: t(5) }, { startedAt: t(175), endedAt: t(180) }] });
        expect(matterUse(w).get("a")!.seconds).toBe(600);
    });
});
