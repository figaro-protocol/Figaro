/**
 * The order fee, its shares and the check of the provenance leaf, held to
 * `test/fixtures/order-fee-vectors.json`: this file recomputes them with the
 * SDK, and `prover/sequencer/src/fee.rs` with the relay's own. A formula, a
 * percentage or a rounding changed on one side alone fails on that side.
 *
 * `HARVEST_ORDER_FEE_VECTORS=1` rewrites the file from the SDK; the Rust test
 * then has to agree with it.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { keccak256, toHex } from "viem";
import { describe, expect, it } from "vitest";
import {
    buildProvenanceInclusionProof,
    computeCheckoutHash,
    computeProvenanceLeaf,
    verifyInclusionProof,
    type Agreement,
} from "../src/agreement.js";
import { orderFee, orderFeeShares, type OrderFeeRole } from "../src/orderFee.js";
import type { Address, Hex } from "../src/types.js";
import { writeHarvestedFixture } from "./harvest.js";

const FIXTURE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../test/fixtures/order-fee-vectors.json");

interface FeeCase {
    root: boolean;
    baseFeePerGas: string;
    designer: Address | null;
    dao: Address;
    founder: Address;
    /** The recipients whose account refuses its share. */
    refuses: Exclude<OrderFeeRole, "dao">[];
}
interface ProvenanceCase {
    agreementHash: Hex;
    processDesignHash: Hex;
    inclusionProof: Hex[];
    checkoutHash: Hex;
}
interface Vectors {
    fees: (FeeCase & { fee: string; shares: { role: OrderFeeRole; to: Address; value: string }[] })[];
    provenance: (ProvenanceCase & { opens: boolean })[];
}

const designer: Address = "0x1111111111111111111111111111111111111111";
const dao: Address = "0x2222222222222222222222222222222222222222";
const founder: Address = "0x3333333333333333333333333333333333333333";

function withFee(c: FeeCase): Vectors["fees"][number] {
    const fee = orderFee(c.root, BigInt(c.baseFeePerGas));
    const shares = orderFeeShares(fee, { designer: c.designer ?? undefined, dao: c.dao, founder: c.founder }, c.refuses);
    return { ...c, fee: fee.toString(), shares: shares.map((s) => ({ ...s, value: s.value.toString() })) };
}

function withVerdict(c: ProvenanceCase): Vectors["provenance"][number] {
    const leaf = computeProvenanceLeaf(c.agreementHash, c.processDesignHash);
    return { ...c, opens: verifyInclusionProof(c.checkoutHash, leaf, c.inclusionProof) };
}

function feeCases(): FeeCase[] {
    const to = { designer, dao, founder };
    const cases: FeeCase[] = [];
    // Base fees whose fee does not divide by 3 or by 100, zero and one wei,
    // and one past what a double holds exactly.
    for (const baseFeePerGas of ["0", "1", "7", "1000000007", "123456789012345678"]) {
        for (const root of [true, false]) cases.push({ root, baseFeePerGas, ...to, refuses: [] });
    }
    const baseFeePerGas = "1000000007";
    cases.push({ root: true, baseFeePerGas, ...to, designer: null, refuses: [] });
    cases.push({ root: true, baseFeePerGas, ...to, refuses: ["designer"] });
    cases.push({ root: false, baseFeePerGas, ...to, refuses: ["founder"] });
    cases.push({ root: false, baseFeePerGas, ...to, refuses: ["designer", "founder"] });
    cases.push({ root: true, baseFeePerGas, ...to, designer: null, refuses: ["founder"] });
    return cases;
}

function provenanceCases(): ProvenanceCase[] {
    const key = (label: string): Hex => keccak256(toHex(label));
    const agreementHash = key("a registered agreement");
    const processDesignHash = key("a registered process design");
    const signed = (clauses: number, seller: Address): Agreement => ({
        version: "a1",
        buyer: designer,
        seller,
        clauses: Array.from({ length: clauses }, (_, i) => ({ clause: key(`clause ${i}`), data: { value: String(i) } })),
        provenance: { agreementHash, processDesignHash },
    });
    const opened = (agreement: Agreement): ProvenanceCase => ({
        agreementHash,
        processDesignHash,
        inclusionProof: buildProvenanceInclusionProof(agreement).proof,
        checkoutHash: computeCheckoutHash(agreement),
    });
    const honest = [1, 2, 3, 6].map((n) => opened(signed(n, dao)));
    const one = honest[3];
    const flipped = [...one.inclusionProof];
    flipped[0] = key("another sibling");
    return [
        ...honest,
        // False: another design, the two hashes exchanged, a changed sibling,
        // a proof cut short, no proof, another order's root.
        { ...one, processDesignHash: key("another process design") },
        { ...one, agreementHash: processDesignHash, processDesignHash: agreementHash },
        { ...one, inclusionProof: flipped },
        { ...one, inclusionProof: one.inclusionProof.slice(0, -1) },
        { ...one, inclusionProof: [] },
        { ...one, checkoutHash: honest[1].checkoutHash },
    ];
}

describe("the order fee's shared vectors", () => {
    if (process.env.HARVEST_ORDER_FEE_VECTORS === "1") {
        it("regenerates test/fixtures/order-fee-vectors.json", () => {
            const vectors: Vectors = { fees: feeCases().map(withFee), provenance: provenanceCases().map(withVerdict) };
            writeHarvestedFixture(FIXTURE, `${JSON.stringify(vectors, null, 4)}\n`);
        });
        return;
    }

    const vectors = JSON.parse(readFileSync(FIXTURE, "utf8")) as Vectors;

    it("the SDK gives each vector's fee and shares, and the shares add up to the fee", () => {
        expect(vectors.fees.length).toBeGreaterThanOrEqual(8);
        for (const v of vectors.fees) {
            expect(withFee(v)).toEqual(v);
            expect(v.shares.reduce((sum, s) => sum + BigInt(s.value), 0n)).toBe(BigInt(v.fee));
        }
    });

    it("the SDK gives each vector's verdict on its provenance leaf, true and false", () => {
        expect(new Set(vectors.provenance.map((v) => v.opens))).toEqual(new Set([true, false]));
        for (const v of vectors.provenance) expect(withVerdict(v)).toEqual(v);
    });
});
