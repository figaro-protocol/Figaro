import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parseMemberProfileDocument, resolveAuthoredClauseKeys } from "@figaro-protocol/sdk";
import { deployedProcessDesignHash, loadAuthoredSpecs, resolveAuthoredProcessDesigns } from "@/scripts/populate-clauses.mjs";
import { plannedRegistrations } from "../../../scripts/check-deployment-registrars.mjs";

// A member profile in members/ names a reference process design by its file
// name. A design's key is derived from the design's files, and the key of a
// design that pins its token follows the token a deployment fills into it. So
// the seeding computes the key for that deployment and no file stores one. The
// key a profile is pinned with is the key the deployment plan registers.
const REPO = path.resolve(__dirname, "../../..");
const TOKEN_A = "0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238";
const TOKEN_B = "0x00000000000000000000000000000000000000b2";
const read = (file: string) => JSON.parse(fs.readFileSync(path.join(REPO, file), "utf8"));

describe("resolveAuthoredProcessDesigns", () => {
    const founder = read("members/founder.json");

    it("the founder's profile names its designs and stores no key", () => {
        expect(founder.buyerProcessDesigns.length).toBeGreaterThan(0);
        for (const entry of founder.buyerProcessDesigns) expect(Object.keys(entry)).toEqual(["processDesign"]);
    });

    it("pins the founder's profile with the keys the Sepolia plan registers, and the SDK's parser accepts it", () => {
        const plan = read("deployments/11155111.expected.json").registrations;
        const planned = new Map(plannedRegistrations(plan, {}).processDesigns.map((a: { name: string; key: string }) => [a.name, a.key]));
        const specs = loadAuthoredSpecs();
        const resolved = resolveAuthoredProcessDesigns(resolveAuthoredClauseKeys(founder, specs), { deploymentToken: plan.processDesignToken }, specs);
        expect(resolved.buyerProcessDesigns).toEqual(
            founder.buyerProcessDesigns.map((e: { processDesign: string }) => ({ processDesignHash: planned.get(e.processDesign) })),
        );
        for (const e of resolved.buyerProcessDesigns) expect(e.processDesignHash).toMatch(/^0x[0-9a-f]{64}$/);
        expect(parseMemberProfileDocument(resolved).buyerProcessDesigns).toHaveLength(founder.buyerProcessDesigns.length);
    });

    it("gives a design that pins its token a different key under a different token", () => {
        expect(deployedProcessDesignHash("equipment-hire", { deploymentToken: TOKEN_A }))
            .not.toBe(deployedProcessDesignHash("equipment-hire", { deploymentToken: TOKEN_B }));
    });

    it("keeps an entry that already carries a key, and a profile that names no design", () => {
        const hash = `0x${"ab".repeat(32)}`;
        expect(resolveAuthoredProcessDesigns({ name: "x", buyerProcessDesigns: [{ processDesignHash: hash }] }, { deploymentToken: TOKEN_A }).buyerProcessDesigns)
            .toEqual([{ processDesignHash: hash }]);
        expect(resolveAuthoredProcessDesigns({ name: "x" }, { deploymentToken: TOKEN_A })).toEqual({ name: "x" });
    });

    it("stops on a name no file in process-designs/ carries", () => {
        expect(() => resolveAuthoredProcessDesigns({ name: "x", buyerProcessDesigns: [{ processDesign: "no-such-design" }] }, { deploymentToken: TOKEN_A }))
            .toThrow(/process-designs\/no-such-design\.json does not exist/);
    });

    it("stops when the deployment names no token for a design that pins it", () => {
        expect(() => resolveAuthoredProcessDesigns({ name: "x", buyerProcessDesigns: [{ processDesign: "equipment-hire" }] }, {})).toThrow();
    });
});
