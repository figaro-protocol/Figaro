import { describe, expect, it } from "vitest";
import path from "node:path";
import { currentSection, sectionLanding, sectionsOfRoute } from "@/lib/shared/sections";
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
        expect(sectionsOfRoute("/core")).toEqual(["research"]);
        expect(sectionsOfRoute("/tokenomics")).toEqual(["research"]);
        expect(sectionsOfRoute("/dao")).toEqual(["research"]);
        expect(sectionsOfRoute("/communities")).toEqual(["participate"]);
        expect(sectionsOfRoute("/agents")).toEqual(["build"]);
        expect(sectionsOfRoute("/agents/worked-example")).toEqual(["participate"]);
        expect(sectionsOfRoute("/security")).toEqual(["research"]);
        expect(sectionsOfRoute("/papers/asymmetric-bonding")).toEqual(["research"]);
    });

    it("puts the home page in no section and an unknown route in none", () => {
        expect(sectionsOfRoute("/")).toEqual([]);
        expect(currentSection("/")).toBeNull();
        expect(currentSection("/no-such-route")).toBeNull();
    });

    it("gives a shared surface to the first section that lists it", () => {
        expect(currentSection("/about")).toBe("participate");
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

});
