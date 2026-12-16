/**
 * reconstructOrders — the ONE assembly → orders walk. Structure via
 * `planProcessOrders` (commit order, clause bags, local parents)
 * and realization via `reconstructOrdersFromProcessDesign` (real parent hashes,
 * running cumulative value, root-derived processId, onOrder seam ordering).
 * The behavioral reference is the untouched originate-chain suite, which now
 * runs THROUGH this walk.
 */
import { describe, expect, it } from "vitest";
import {
    fillWalkProvenance,
    fillWalkTopology,
    planProcessOrders,
    reconstructOrdersFromProcessDesign,
} from "../src/reconstructOrders.js";
import type { Agreement } from "../src/agreement.js";
import { processDesignHashOf } from "../src/process.js";
import { computeCheckoutHash, buildProvenanceInclusionProof, verifyInclusionProof } from "../src/agreement.js";
import { keyOf, specSourceFromFixtures } from "./specFixtures.js";
import { hydrateAuthored } from "./hydrate.js";

const SPECS = specSourceFromFixtures(["figaro-commerce"]);

const BUYER = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266" as const;
const SELLER_A = "0x2546BcD3c84621e976D8185a91A922aE77ECEc30" as const;
const SELLER_B = "0x976EA74026E726554dB657fA54763abd0C3a0aa9" as const;
const CURRENCY = "0x0000000000000000000000000000000000000001" as const;
const CORE = "0x00000000000000000000000000000000000000c0" as const;

/** Child listed FIRST to prove commit order comes from topology, not input. */
const assembly = hydrateAuthored({
    agreements: [
        {
            id: "courier",
            clauses: { [keyOf("figaro-commerce")]: {} },
            follows: ["merchant"],
        },
        {
            id: "merchant",
            clauses: { [keyOf("figaro-commerce")]: {} },
            follows: [],
        },
    ],
});

describe("planProcessOrders — pure structure", () => {
    it("orders nodes root-first with local parents and the assembly's clause bags", () => {
        const planned = planProcessOrders(assembly);
        expect(planned.map((p) => p.nodeId)).toEqual(["merchant", "courier"]);
        expect(planned[0].parentLocalIds).toEqual([]);
        expect(planned[1].parentLocalIds).toEqual(["merchant"]);
        // The bag is keyed by clause key: the composition pinned WHICH clause
        // it composed, so nothing downstream reads a registry by name.
        expect(Object.keys(planned[0].clauses).sort()).toEqual([keyOf("figaro-commerce")]);
    });

    it("throws on a cyclic topology", () => {
        const cyclic = hydrateAuthored({
            agreements: [
                { id: "a", clauses: { [keyOf("figaro-modalities")]: {} }, follows: ["b"] },
                { id: "b", clauses: { [keyOf("figaro-modalities")]: {} }, follows: ["a"] },
            ],
        });
        expect(() => planProcessOrders(cyclic)).toThrow(/cycle/);
    });
});

describe("reconstructOrdersFromProcessDesign — realization", () => {
    it("realizes the chain: real parent hashes, running cumulative, root-derived processId", async () => {
        const seen: string[] = [];
        const orders = await reconstructOrdersFromProcessDesign(assembly, {
            buyer: BUYER,
            currency: CURRENCY,
            chainId: 31337,
            core: CORE,
            specs: SPECS,
            nodes: (p) =>
                p.nodeId === "merchant"
                    ? { seller: SELLER_A, payment: 100n }
                    : { seller: SELLER_B, payment: 40n },
            salt: () => 1n,
            deadline: 1770000000n,
            onOrder: (o) => {
                seen.push(o.nodeId);
            },
        });

        expect(seen).toEqual(["merchant", "courier"]);
        const [root, sub] = orders;
        expect(root.isRoot).toBe(true);
        expect(root.commitment.processId).toBe(`0x${"00".repeat(32)}`);
        expect(root.runningTotal).toBe(100n);
        expect(sub.isRoot).toBe(false);
        expect(sub.runningTotal).toBe(140n);
        // The sub-order's signed struct names the ROOT's derived process id.
        expect(sub.commitment.processId).toBe(root.processId);
        expect(sub.processId).toBe(root.processId);
        // The sub's topology leaf carries the root's REAL order hash; the
        // root's carries an empty list, never an absent one.
        expect(sub.agreement.follows).toEqual([root.orderHash]);
        expect(root.agreement.follows).toEqual([]);
        expect(sub.agreement.clauses.some((c) => c.data !== undefined && "follows" in c.data)).toBe(false);
        // The token and the payment live in the commitment only: no
        // realized order's clause carries either, root and sub alike.
        for (const order of orders) {
            expect(order.commitment.token).toBe(CURRENCY);
            for (const clause of order.agreement.clauses) {
                expect(clause.data).not.toHaveProperty("currency");
                expect(clause.data).not.toHaveProperty("payment");
            }
        }
    });

    it("every realized order carries the assembly's own assembly hash as agreement.provenance, under its signed root", async () => {
        for (const specs of [SPECS, undefined]) {
            const orders = await reconstructOrdersFromProcessDesign(assembly, {
                buyer: BUYER,
                currency: CURRENCY,
                chainId: 31337,
                core: CORE,
                specs,
                nodes: (p) =>
                    p.nodeId === "merchant"
                        ? { seller: SELLER_A, payment: 100n }
                        : { seller: SELLER_B, payment: 40n },
                salt: () => 1n,
                deadline: 1770000000n,
            });
            for (const order of orders) {
                const entry = assembly.assembly.agreements.find((a) => a.id === order.nodeId)!;
                expect(order.agreement.provenance).toEqual({
                    agreementHash: entry.agreementHash,
                    processDesignHash: processDesignHashOf(assembly.assembly),
                });
                expect(order.checkoutHash).toBe(computeCheckoutHash(order.agreement));
                expect(order.commitment.checkoutHash).toBe(order.checkoutHash);
                const { leaf, proof } = buildProvenanceInclusionProof(order.agreement);
                expect(verifyInclusionProof(order.checkoutHash, leaf, proof)).toBe(true);
            }
        }
    });

    it("rejects a assembly whose commit order starts with a parented node", async () => {
        const dangling = hydrateAuthored({
            agreements: [
                { id: "only", clauses: { [keyOf("figaro-modalities")]: {} }, follows: ["ghost"] },
            ],
        });
        await expect(
            reconstructOrdersFromProcessDesign(dangling, {
                buyer: BUYER,
                currency: CURRENCY,
                chainId: 31337,
                core: CORE,
                deadline: 1_900_000_000n,
                nodes: () => ({ seller: SELLER_A, payment: 1n }),
            }),
        ).rejects.toThrow(/parent "ghost" was not built/);
    });
});


describe("reconstructOrdersFromProcessDesign — the edges of each check", () => {
    const COMMERCE = keyOf("figaro-commerce");
    const line = (itemId: string) => ({ itemId, name: `the ${itemId}`, quantity: 1, unitPrice: "100" });
    const base = { buyer: BUYER, currency: CURRENCY, chainId: 31337, core: CORE, salt: () => 1n, deadline: 1770000000n };

    it("with the specs, a node's override of a field replaces the value the design's clause carries", async () => {
        const designed = hydrateAuthored({
            agreements: [{ id: "merchant", clauses: { [COMMERCE]: { lineItems: [line("designed")] } }, follows: [] }],
        });
        const [order] = await reconstructOrdersFromProcessDesign(designed, {
            ...base,
            specs: SPECS,
            nodes: () => ({ seller: SELLER_A, payment: 100n, overrides: { [COMMERCE]: { lineItems: [line("chosen")] } } }),
        });
        expect(order!.agreement.clauses.map((c) => c.data)).toEqual([{ lineItems: [line("chosen")] }]);
    });

    it("without the specs, the agreement names the buyer and the node's seller, and the override is merged over the clause", async () => {
        const designed = hydrateAuthored({
            agreements: [{ id: "merchant", clauses: { [COMMERCE]: { lineItems: [line("designed")], kept: true } }, follows: [] }],
        });
        const [order] = await reconstructOrdersFromProcessDesign(designed, {
            ...base,
            nodes: () => ({ seller: SELLER_A, payment: 100n, overrides: { [COMMERCE]: { lineItems: [line("chosen")] } } }),
        });
        expect(order!.agreement.buyer).toBe(BUYER);
        expect(order!.agreement.seller).toBe(SELLER_A);
        expect(order!.agreement.clauses).toEqual([{ clause: COMMERCE, data: { lineItems: [line("chosen")], kept: true } }]);
    });
});

describe("fillWalkTopology and fillWalkProvenance — the edges of each check", () => {
    const LOW = `0x${"1a".repeat(32)}` as const;
    const HIGH = `0x${"2b".repeat(32)}` as const;
    const bare: Agreement = { version: "a1", buyer: BUYER, seller: SELLER_A, clauses: [] };
    const contradiction = (existing: readonly string[], follows: readonly string[]) =>
        `node "n": the agreement follows [${existing.join(", ")}], ` +
        `which contradicts this order's [${follows.join(", ")}] — refusing to claim another place in the process`;

    it("an agreement that names no order, or the same orders in any case, takes the walk's orders", () => {
        expect(fillWalkTopology(bare, [LOW, HIGH], "n").follows).toEqual([LOW, HIGH]);
        expect(fillWalkTopology({ ...bare, follows: [] }, [], "n").follows).toEqual([]);
        expect(fillWalkTopology({ ...bare, follows: [LOW, HIGH] }, [LOW, HIGH], "n").follows).toEqual([LOW, HIGH]);
        const upper = `0x${"1A".repeat(32)}` as const;
        expect(fillWalkTopology({ ...bare, follows: [upper] }, [LOW], "n").follows).toEqual([LOW]);
    });

    it("an agreement that names other orders is refused, with both lists in the reason", () => {
        const cases: [readonly `0x${string}`[], readonly `0x${string}`[]][] = [
            [[LOW], [HIGH]],
            [[HIGH], [LOW]],
            [[LOW], [LOW, HIGH]],
            [[LOW, HIGH], [LOW]],
            [[LOW, HIGH], [HIGH, LOW]],
            [[LOW], []],
            [[], [LOW]],
        ];
        for (const [existing, follows] of cases) {
            expect(() => fillWalkTopology({ ...bare, follows: [...existing] }, follows, "n")).toThrow(new Error(contradiction(existing, follows)));
        }
    });

    it("an agreement that names no provenance, or the same pair in any case, takes the walk's pair", () => {
        const pair = { agreementHash: LOW, processDesignHash: HIGH };
        expect(fillWalkProvenance(bare, pair, "n").provenance).toEqual(pair);
        const upper = { agreementHash: `0x${"1A".repeat(32)}` as const, processDesignHash: `0x${"2B".repeat(32)}` as const };
        expect(fillWalkProvenance({ ...bare, provenance: upper }, pair, "n").provenance).toEqual(pair);
    });

    it("an agreement that names another agreement or another process design is refused, with both pairs in the reason", () => {
        const pairs = [
            [{ agreementHash: HIGH, processDesignHash: HIGH }, { agreementHash: LOW, processDesignHash: HIGH }],
            [{ agreementHash: LOW, processDesignHash: HIGH }, { agreementHash: HIGH, processDesignHash: HIGH }],
            [{ agreementHash: LOW, processDesignHash: LOW }, { agreementHash: LOW, processDesignHash: HIGH }],
            [{ agreementHash: LOW, processDesignHash: HIGH }, { agreementHash: LOW, processDesignHash: LOW }],
        ] as const;
        for (const [existing, walked] of pairs) {
            expect(() => fillWalkProvenance({ ...bare, provenance: existing }, walked, "n")).toThrow(new Error(
                `node "n": the agreement names provenance ${existing.agreementHash} / ${existing.processDesignHash}, ` +
                `which contradicts this agreement's ${walked.agreementHash} / ${walked.processDesignHash} — ` +
                `refusing to claim a different provenance`,
            ));
        }
    });
});
