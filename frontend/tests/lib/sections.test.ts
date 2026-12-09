import { describe, expect, it } from "vitest";
import path from "node:path";
import { currentSection, sectionFaqRoute, sectionLanding, sectionsOfRoute } from "@/lib/shared/sections";
import siteMap from "@/lib/shared/sections.json";
import { pageRouteSegments, routeOf } from "./__fixtures__/sourceTree";

type Door = Parameters<typeof sectionLanding>[0];
/** The three doors of the site, as the map names their door pages. */
const DOORS = Object.keys(siteMap.landings) as Door[];
/** Every page route the tree holds. */
const PAGES = pageRouteSegments(path.join(__dirname, "../../app")).map(routeOf);

describe("the section map", () => {
    it("resolves a route by its longest prefix, ignoring query, hash, and trailing slash", () => {
        expect(sectionsOfRoute("/kernel")).toEqual(["research"]);
        expect(sectionsOfRoute("/clauses/register")).toEqual(["build"]);
        expect(sectionsOfRoute("/data")).toEqual(["research"]);
        expect(sectionsOfRoute("/data/explore")).toEqual(["research"]);
        expect(sectionsOfRoute("/data/explore/?x=1#y")).toEqual(["research"]);
        expect(sectionsOfRoute("/data/yours")).toEqual(["participate"]);
        expect(sectionsOfRoute("/terms/faq")).toEqual(["build"]);
        expect(sectionsOfRoute("/core/faq")).toEqual(["build"]);
        expect(sectionsOfRoute("/communities")).toEqual(["participate"]);
        expect(sectionsOfRoute("/agents/how")).toEqual(["participate", "build"]);
        expect(sectionsOfRoute("/security")).toEqual(["research", "build"]);
        expect(sectionsOfRoute("/papers/asymmetric-bonding")).toEqual(["research"]);
    });

    it("puts the home page in no section and an unknown route in none", () => {
        expect(sectionsOfRoute("/")).toEqual([]);
        expect(currentSection("/")).toBeNull();
        expect(currentSection("/no-such-route")).toBeNull();
    });

    it("gives a shared surface to the first section that lists it", () => {
        expect(currentSection("/agents")).toBe("participate");
        expect(currentSection("/security/")).toBe("research");
    });

    it("each door page is a page of the tree, and the reader who opens it is behind that door", () => {
        expect(DOORS).toHaveLength(3);
        for (const door of DOORS) {
            const landing = sectionLanding(door);
            expect(PAGES, `${door} → ${landing}`).toContain(landing);
            expect(currentSection(landing), landing).toBe(door);
        }
    });

    it("each door's FAQ is a page of the tree, one FAQ per door, and the home page shows the users' FAQ", () => {
        for (const door of DOORS) expect(PAGES, door).toContain(sectionFaqRoute(door));
        expect(new Set(DOORS.map(sectionFaqRoute)).size).toBe(DOORS.length);
        expect(sectionFaqRoute(null)).toBe(sectionFaqRoute("participate"));
    });

});
