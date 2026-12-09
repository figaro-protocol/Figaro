/**
 * assemblyCheckoutProvenance.test.ts — the link from a realized order to the
 * assembly it instantiates is the agreement FORMAT's provenance leaf, set by
 * the checkout walk from the agreement's registered agreement hash and the
 * assembly's own assembly root; no clause carries it.
 */
import { beforeAll, describe, expect, it, vi } from "vitest";
import { agreementLeaves, computeProvenanceLeaf, processDesignHashOf } from "@figaro-protocol/sdk";
import { executeAssemblyCheckout, planProcessOrders } from "@/lib/checkout/assemblyCheckout";
import type { BoundAssembly } from "@/lib/registries/useMemberBoundAssemblies";
import { referenceAssembly, primeClauseSpecs } from "./primeClauseSpecs";

vi.mock("@/lib/core/contracts", async (importOriginal) =>
    (await import("../support/contractsMock")).contractsMock(await importOriginal<typeof import("@/lib/core/contracts")>(), { core: "0x0Dac9D673a37cEAfc220eb0B5646375A6Eb88cb5" }));

// The reference assembly as the seeding registers it: built over the authored
// agreements its agreements name, each agreement's agreement beside the assembly.
const BUYER = "0x1111111111111111111111111111111111111111" as const;
const SELLER = "0x2222222222222222222222222222222222222222" as const;
const TOKEN = "0x3333333333333333333333333333333333333333" as const;

describe("assembly checkout — the provenance leaf", () => {
    beforeAll(async () => {
        await primeClauseSpecs();
    });

    it("every realized order names its agreement's agreement hash and the assembly root as its provenance, in no clause", async () => {
        const hydratedAssembly = referenceAssembly("pos.json");
        const assembly = hydratedAssembly.assembly;
        const bound: BoundAssembly = {
            slug: "asm-test",
            name: "Point of sale",
            hydratedAssembly,
            coSellerBindings: [],
        };
        const orders = await planProcessOrders(
            {
                buyer: BUYER,
                leadSellerAddress: SELLER,
                currency: TOKEN,
                payment: 1_000_000n,
                lineItems: [{ itemId: "i1", name: "Coffee", quantity: 1, unitPrice: "1000000" }],
                assembly: bound,
                sellerCatalogs: [],
                tokenDecimals: 6,
                salt: () => 1n,
                deadline: 4_000_000_000n,
            },
            { chainId: 31337 },
        );
        const processDesignHash = processDesignHashOf(assembly);
        expect(orders.length).toBe(assembly.agreements.length);
        // The root names the design, never one agreement: it differs from every agreement hash.
        expect(processDesignHash).toMatch(/^0x[0-9a-f]{64}$/);
        for (const a of assembly.agreements) expect(a.agreementHash).not.toBe(processDesignHash);
        for (const order of orders) {
            const entry = assembly.agreements.find((s) => s.id === order.nodeId)!;
            expect(order.agreement.provenance).toEqual({ agreementHash: entry.agreementHash, processDesignHash });
            expect(agreementLeaves(order.agreement)).toContain(computeProvenanceLeaf(entry.agreementHash, processDesignHash));
            for (const clauseEntry of order.agreement.clauses) {
                expect(JSON.stringify(clauseEntry.data)).not.toContain(processDesignHash.slice(2));
            }
        }
    });
});

describe("assembly checkout — the resolve cap", () => {
    beforeAll(async () => {
        await primeClauseSpecs();
    });

    it("refuses an assembly past the cap before any signature, naming the cap as the SDK's own estimate and not a chain limit", async () => {
        const hydratedAssembly = referenceAssembly("pos.json");
        const count = hydratedAssembly.assembly.agreements.length;
        const signRoot = vi.fn();
        const signAndShare = vi.fn();
        await expect(executeAssemblyCheckout(
            {
                buyer: BUYER,
                leadSellerAddress: SELLER,
                currency: TOKEN,
                payment: 1_000_000n,
                lineItems: [{ itemId: "i1", name: "Coffee", quantity: 1, unitPrice: "1000000" }],
                assembly: { slug: "asm-test", name: "Point of sale", hydratedAssembly, coSellerBindings: [] },
                sellerCatalogs: [],
                tokenDecimals: 6,
            },
            { chainId: 31337, readResolveCap: async () => count - 1, signRoot, signAndShare },
        )).rejects.toThrow(
            `This assembly composes ${count} orders; ${count - 1} is the most the SDK plans to fit in one atomic `
            + "resolveProcess on this chain (its own estimate from the block's gas limit, not a limit the chain "
            + "enforces). The designer must compose multiple processes instead.",
        );
        expect(signRoot).not.toHaveBeenCalled();
        expect(signAndShare).not.toHaveBeenCalled();
    });
});
