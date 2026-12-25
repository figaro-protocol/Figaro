/**
 * processDesignCheckoutProvenance.test.ts — the link from a realized order to the
 * process design it instantiates is the agreement FORMAT's provenance leaf, set by
 * the checkout walk from the agreement's registered agreement hash and the
 * process design's own process design hash; no clause carries it.
 */
import { beforeAll, describe, expect, it, vi } from "vitest";
import { agreementLeaves, computeProvenanceLeaf, processDesignHashOf } from "@figaro-protocol/sdk";
import { executeProcessDesignCheckout, planProcessOrders } from "@/lib/checkout/processDesignCheckout";
import { referenceProcessDesign, primeClauseSpecs } from "./primeClauseSpecs";
import { coffeeCheckout } from "../support/racedCheckout";

vi.mock("@/lib/core/contracts", async (importOriginal) =>
    (await import("../support/contractsMock")).contractsMock(await importOriginal<typeof import("@/lib/core/contracts")>(), { core: "0x0Dac9D673a37cEAfc220eb0B5646375A6Eb88cb5" }));

describe("process design checkout — the provenance leaf", () => {
    beforeAll(async () => {
        await primeClauseSpecs();
    });

    it("every realized order names its agreement's agreement hash and the process design hash as its provenance, in no clause", async () => {
        // The reference process design as the seeding registers it: built over the authored
        // agreements its agreements name, each agreement's agreement beside the process design.
        const hydratedProcessDesign = referenceProcessDesign("pos.json");
        const processDesign = hydratedProcessDesign.processDesign;
        const orders = await planProcessOrders(
            { ...coffeeCheckout(hydratedProcessDesign), salt: () => 1n, deadline: 4_000_000_000n },
            { chainId: 31337 },
        );
        const processDesignHash = processDesignHashOf(processDesign);
        expect(orders.length).toBe(processDesign.agreements.length);
        // The root names the design, never one agreement: it differs from every agreement hash.
        expect(processDesignHash).toMatch(/^0x[0-9a-f]{64}$/);
        for (const a of processDesign.agreements) expect(a.agreementHash).not.toBe(processDesignHash);
        for (const order of orders) {
            const entry = processDesign.agreements.find((s) => s.id === order.nodeId)!;
            expect(order.agreement.provenance).toEqual({ agreementHash: entry.agreementHash, processDesignHash });
            expect(agreementLeaves(order.agreement)).toContain(computeProvenanceLeaf(entry.agreementHash, processDesignHash));
            for (const clauseEntry of order.agreement.clauses) {
                expect(JSON.stringify(clauseEntry.data)).not.toContain(processDesignHash.slice(2));
            }
        }
    });
});

describe("process design checkout — the resolve cap", () => {
    beforeAll(async () => {
        await primeClauseSpecs();
    });

    it("refuses a process design past the cap before any signature, naming the cap as the SDK's own estimate and not a chain limit", async () => {
        const hydratedProcessDesign = referenceProcessDesign("pos.json");
        const count = hydratedProcessDesign.processDesign.agreements.length;
        const signRoot = vi.fn();
        const signAndShare = vi.fn();
        await expect(executeProcessDesignCheckout(
            coffeeCheckout(hydratedProcessDesign),
            { chainId: 31337, readResolveCap: async () => count - 1, signRoot, signAndShare },
        )).rejects.toThrow(
            `This process design composes ${count} orders; ${count - 1} is the most the SDK plans to fit in one atomic `
            + "resolveProcess on this chain (its own estimate from the block's gas limit, not a limit the chain "
            + "enforces). The designer must compose multiple processes instead.",
        );
        expect(signRoot).not.toHaveBeenCalled();
        expect(signAndShare).not.toHaveBeenCalled();
    });
});
