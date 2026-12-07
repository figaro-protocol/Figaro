/**
 * The buyer's usage writes after a resolve: planned before the confirm from
 * the counter's own fact — one `recordUse` for each seller of the process, the
 * process's first order first, naming its process design through the
 * provenance leaf — each simulated before it is sent. Mirrors
 * sdk/tests/recordProcessUsage.test.ts for the frontend path.
 */
import { describe, expect, it, vi } from "vitest";
import { concat, decodeFunctionData, encodeFunctionData, encodePacked, keccak256, stringToBytes, type Address, type Hex } from "viem";
import {
    PROVENANCE_LEAF_KEY,
    agreementHashOf,
    buildProvenanceInclusionProof,
    computeCheckoutHash,
    provenanceContentRef,
    provenanceLeafBytes,
    type Agreement,
    type Commitment,
    type UsageClaimContext,
    USAGE_COUNTER_ABI,
} from "@figaro-protocol/sdk";
import { simulateWrite } from "@/lib/shared/contractWrite";
import { revertOf } from "../support/contractRevert";
import type { UsageWrite } from "@/lib/rewards/useUsageRecorder";
import { planUsageRecords, type UsagePlanEntry } from "@/lib/semantic/planUsageRecords";
import { createCapabilityExecutors, type CapabilityExecutorDeps } from "@/lib/semantic/createCapabilityExecutors";
import { OrderState, type Order } from "@/lib/core/store";
import { ZERO_BYTES32 } from "@/lib/shared/evm";

// The process every order belongs to, by its derived id; the first order
// (salt 1) signed processId zero, which the restoration gives back. The
// signed-processId restoration needs a configured Core; the planner and the
// executor are what is under test.
const PROCESS = `0x${"ab".repeat(32)}` as Hex;
vi.mock("@/lib/core/signedCommitment", () => ({
    restoreSignedProcessId: (c: Commitment) => (c.salt === 1n ? { ...c, processId: `0x${"00".repeat(32)}` } : c),
}));

// Clause keys are opaque 32-byte hashes here: the planner reads none of the
// specs behind them.
const COMMERCE = keccak256(encodePacked(["string"], ["a commerce spec's bytes"]));
const MODALITIES = keccak256(encodePacked(["string"], ["a modalities spec's bytes"]));
// The registered agreement the agreement binds, and the process design the
// provenance names.
const AGREEMENT_HASH = agreementHashOf({ clauses: { [COMMERCE]: {}, [MODALITIES]: {} } });
const DESIGN = keccak256(encodePacked(["string"], ["a process design"]));
const BUYER = "0x0000000000000000000000000000000000000b0b" as Address;
const CURRENCY = "0x00000000000000000000000000000000000007ed" as Address;
const ZERO = ZERO_BYTES32 as Hex;

const CONTEXT: UsageClaimContext = { provenanceLeaf: PROVENANCE_LEAF_KEY };

function commitment(salt: bigint, seller: Address): Commitment {
    return {
        processId: salt === 1n ? ZERO : PROCESS, buyer: BUYER, seller, token: CURRENCY,
        payment: 100n, runningTotal: 100n * salt,
        checkoutHash: `0x${salt.toString(16).padStart(64, "a")}` as Hex, salt, commitDeadline: 2n,
    };
}

function agreement(seller: Address, provenance: unknown = { agreementHash: AGREEMENT_HASH, processDesignHash: DESIGN }): Agreement {
    return {
        version: "a1", buyer: BUYER, seller,
        clauses: [
            { clause: MODALITIES, data: { modality: "pickup" } },
            { clause: COMMERCE, data: { payment: "100", currency: CURRENCY, lineItems: [] } },
        ],
        provenance,
    } as Agreement;
}

const SELLER_A = "0x0000000000000000000000000000000000005e11" as Address;
const SELLER_B = "0x0000000000000000000000000000000000005e12" as Address;

function entry(salt: bigint, seller: Address, a: Agreement = agreement(seller)): UsagePlanEntry {
    return { orderHash: `order-${salt}`, commitment: commitment(salt, seller), agreement: a, context: CONTEXT };
}

describe("planUsageRecords", () => {
    it("plans the first order's write with its provenance and proof, then each other seller's with none", () => {
        const { writes, problems } = planUsageRecords([entry(2n, SELLER_B), entry(1n, SELLER_A)]);
        expect(problems).toEqual([]);
        expect(writes.map((w) => w.orderHash)).toEqual(["order-1", "order-2"]);
        expect(writes[0]).toMatchObject({
            agreementHash: AGREEMENT_HASH,
            processDesignHash: DESIGN,
            proof: buildProvenanceInclusionProof(agreement(SELLER_A)).proof,
        });
        expect(writes[1]).toMatchObject({ agreementHash: ZERO, processDesignHash: ZERO, proof: [] });
    });

    it("plans one write for each seller: a second order of the same seller adds none", () => {
        const { writes } = planUsageRecords([entry(1n, SELLER_A), entry(2n, SELLER_A), entry(3n, SELLER_B)]);
        expect(writes.map((w) => w.orderHash)).toEqual(["order-1", "order-3"]);
    });

    it("says a malformed provenance out loud and plans nothing for that order", () => {
        const { writes, problems } = planUsageRecords([entry(1n, SELLER_A, agreement(SELLER_A, "0x1234"))]);
        expect(writes).toHaveLength(0);
        expect(problems.join("\n")).toMatch(/provenance present but malformed/);
    });

    it("refuses a counter whose provenance leaf is not the agreement format's", () => {
        const { writes, problems } = planUsageRecords([{ ...entry(1n, SELLER_A), context: { provenanceLeaf: COMMERCE } }]);
        expect(writes).toHaveLength(0);
        expect(problems.join("\n")).toMatch(/not the agreement format's/);
    });

    it("plans nothing from no entries", () => {
        expect(planUsageRecords([])).toEqual({ writes: [], problems: [] });
    });

    // The join from the plan to the counter: the first order's planned write,
    // over a commitment whose checkoutHash is the agreement's own merkle root,
    // passes the check `UsageCounter._requireProvenance` makes. The check is
    // written out here as the contract writes it: the leaf's bytes rebuilt
    // from the two hashes, the double-hashed leaf under the provenance key,
    // and a sorted-pair walk up to the checkoutHash. The write then encodes
    // as `recordUse`'s arguments and decodes to the same values.
    it("plans a first-order write the counter's own provenance check accepts, encoded as recordUse takes it", () => {
        const signed = agreement(SELLER_A);
        const first: UsagePlanEntry = {
            ...entry(1n, SELLER_A, signed),
            commitment: { ...commitment(1n, SELLER_A), checkoutHash: computeCheckoutHash(signed) },
        };
        const { writes, problems } = planUsageRecords([first]);
        expect(problems).toEqual([]);
        const write = writes[0];
        expect(write.agreementHash).not.toBe(write.processDesignHash);

        const expected = `{"agreementHash":"${write.agreementHash.toLowerCase()}","processDesignHash":"${write.processDesignHash.toLowerCase()}"}`;
        const leaf = keccak256(keccak256(concat([PROVENANCE_LEAF_KEY, keccak256(stringToBytes(expected))])));
        const root = write.proof.reduce<Hex>(
            (node, sibling) => keccak256(node.toLowerCase() < sibling.toLowerCase() ? concat([node, sibling]) : concat([sibling, node])),
            leaf,
        );
        expect(write.proof.length).toBeGreaterThan(0);
        expect(root).toBe(write.order.checkoutHash);

        const args = [write.order, write.agreementHash, write.processDesignHash, [...write.proof]] as const;
        const decoded = decodeFunctionData({
            abi: USAGE_COUNTER_ABI,
            data: encodeFunctionData({ abi: USAGE_COUNTER_ABI, functionName: "recordUse", args }),
        });
        expect(decoded.functionName).toBe("recordUse");
        // The decoder returns checksummed addresses; the values are compared, not their case.
        const plain = (v: unknown) => JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x)).toLowerCase();
        expect(plain(decoded.args)).toBe(plain(args));
    });
});

function order(salt: bigint, seller: Address): Order {
    const c = commitment(salt, seller);
    return {
        orderHash: `order-${salt}`, processId: PROCESS, buyer: BUYER, seller, token: CURRENCY,
        checkoutHash: c.checkoutHash, runningTotal: c.runningTotal, payment: c.payment,
        state: OrderState.Active, sellerBond: 0n, buyerBond: 0n, salt: c.salt, commitDeadline: c.commitDeadline,
    };
}

function deps(overrides: Partial<CapabilityExecutorDeps> = {}) {
    const orders = [order(1n, SELLER_A), order(2n, SELLER_B)];
    const agreements = new Map<string, Agreement>(orders.map((o) => [o.checkoutHash!, agreement(o.seller as Address)]));
    const sent: Address[] = [];
    const base: CapabilityExecutorDeps = {
        isE2EMock: false,
        publicClient: { chain: { id: 31337 } },
        processOrders: orders,
        processAgreements: agreements,
        resolveProcess: vi.fn(async () => `0x${"11".repeat(32)}` as Hex),
        fetchUsageClaimContext: vi.fn(async () => CONTEXT),
        simulateUsage: vi.fn(async () => undefined),
        recordUsage: vi.fn(async (write: UsageWrite) => { sent.push(write.order.seller); return `0x${"22".repeat(32)}` as Hex; }),
        submitAttestation: vi.fn(async () => undefined),
        registerMember: vi.fn(async () => undefined),
        updateMemberProfile: vi.fn(async () => undefined),
        withdrawMemberDeposit: vi.fn(async () => undefined),
        confirmResolve: vi.fn(() => true),
        confirmWithdraw: vi.fn(() => true),
        ...overrides,
    };
    return { deps: base, sent };
}

describe("createCapabilityExecutors — resolve with usage writes", () => {
    it("asks the confirm with the planned count, before the resolve is sent", async () => {
        const { deps: d } = deps();
        const errors = vi.spyOn(console, "error").mockImplementation(() => {});
        await createCapabilityExecutors(d).executorCallbacks.resolveProcess(PROCESS);
        // Two sellers: one write for each.
        expect(d.confirmResolve).toHaveBeenCalledWith(2);
        // One counter read serves every order the process resolves.
        expect(d.fetchUsageClaimContext).toHaveBeenCalledTimes(1);
        expect((d.confirmResolve as ReturnType<typeof vi.fn>).mock.invocationCallOrder[0])
            .toBeLessThan((d.resolveProcess as ReturnType<typeof vi.fn>).mock.invocationCallOrder[0]);
        errors.mockRestore();
    });

    it("sends nothing, the resolve included, when the confirm is declined", async () => {
        const { deps: d, sent } = deps({ confirmResolve: vi.fn(() => false) });
        await createCapabilityExecutors(d).executorCallbacks.resolveProcess(PROCESS);
        expect(d.resolveProcess).not.toHaveBeenCalled();
        expect(sent).toHaveLength(0);
    });

    it("plans and sends nothing under the e2e mock, and says zero", async () => {
        const { deps: d, sent } = deps({ isE2EMock: true });
        await createCapabilityExecutors(d).executorCallbacks.resolveProcess(PROCESS);
        expect(d.confirmResolve).toHaveBeenCalledWith(0);
        expect(d.fetchUsageClaimContext).not.toHaveBeenCalled();
        expect(sent).toHaveLength(0);
    });

    /** The usage write simulated through the app's own write sequence, the
     *  counter answering seller B with `errorName`, decoded from its ABI as
     *  viem raises it: the error then carries the app's translated text. */
    const simulatingRevert = (errorName: string, args: readonly unknown[]) => vi.fn(async (write: UsageWrite) => {
        if (write.order.seller !== SELLER_B) return;
        await simulateWrite(
            { simulateContract: async () => { throw revertOf(USAGE_COUNTER_ABI, errorName, args); } },
            { address: "0x00000000000000000000000000000000000c0c01", abi: USAGE_COUNTER_ABI, functionName: "recordUse", args: [], account: BUYER },
        );
    });

    it.each([
        ["SellerNotSeasoned", [SELLER_B]],
        ["ProcessDesignNotSeasoned", [ZERO_BYTES32]],
        ["SellerNotStaked", [SELLER_B]],
    ] as const)("never sends a write whose simulation reverts %s, and says the seller is deferred", async (errorName, args) => {
        const { deps: d, sent } = deps({ simulateUsage: simulatingRevert(errorName, args) });
        const errors = vi.spyOn(console, "error").mockImplementation(() => {});
        await createCapabilityExecutors(d).executorCallbacks.resolveProcess(PROCESS);
        expect(sent).toEqual([SELLER_A]);
        const logged = errors.mock.calls.map((c) => String(c[0])).join("\n");
        expect(logged).toMatch(/seller 0x0000000000000000000000000000000000005e12 on order order-2: deferred, not yet countable/);
        expect(logged).toMatch(/recorded 1\/2 planned \(1 skipped after a reverted simulation\)/);
        errors.mockRestore();
    });

    it("says a seller the counter refuses for good, AlreadyCounted, was reverted, never deferred", async () => {
        const { deps: d, sent } = deps({ simulateUsage: simulatingRevert("AlreadyCounted", []) });
        const errors = vi.spyOn(console, "error").mockImplementation(() => {});
        await createCapabilityExecutors(d).executorCallbacks.resolveProcess(PROCESS);
        expect(sent).toEqual([SELLER_A]);
        const logged = errors.mock.calls.map((c) => String(c[0])).join("\n");
        expect(logged).toMatch(/seller 0x0000000000000000000000000000000000005e12 on order order-2: simulation reverted, not sent/);
        expect(logged).not.toMatch(/deferred/);
        errors.mockRestore();
    });

    it("sends the usage writes once the resolve returns, without waiting on its receipt again", async () => {
        // The resolve and each usage write return only once their receipt
        // succeeded (the shared write helper). A second wait on the same hash
        // can join viem's finished watcher and never return, which recorded
        // no use at all on the devnet; the receipt reader here never returns.
        const { deps: d, sent } = deps({
            publicClient: {
                chain: { id: 31337 },
                waitForTransactionReceipt: () => new Promise<never>(() => {}),
            } as CapabilityExecutorDeps["publicClient"],
        });
        const errors = vi.spyOn(console, "error").mockImplementation(() => {});
        await createCapabilityExecutors(d).executorCallbacks.resolveProcess(PROCESS);
        expect(sent).toHaveLength(2);
        errors.mockRestore();
    }, 2000);

    it("stays loud about an order whose agreement is not hydrated, and plans the others", async () => {
        const { deps: d } = deps();
        d.processAgreements.delete(d.processOrders[0].checkoutHash!);
        const errors = vi.spyOn(console, "error").mockImplementation(() => {});
        await createCapabilityExecutors(d).executorCallbacks.resolveProcess(PROCESS);
        expect(errors.mock.calls.map((c) => String(c[0])).join("\n")).toMatch(/no hydrated agreement for order order-1/);
        expect(d.confirmResolve).toHaveBeenCalledWith(1);
        errors.mockRestore();
    });
});

describe("createCapabilityExecutors — the chain id comes from the connected chain", () => {
    it("with no connected chain, nothing is restored, asked or sent", async () => {
        const { deps: d, sent } = deps({ publicClient: {} });
        await expect(createCapabilityExecutors(d).executorCallbacks.resolveProcess(PROCESS)).rejects.toThrow(/chain/i);
        expect(d.confirmResolve).not.toHaveBeenCalled();
        expect(d.resolveProcess).not.toHaveBeenCalled();
        expect(sent).toHaveLength(0);
    });

    it("with no public client at all, nothing is restored either", async () => {
        const { deps: d } = deps({ publicClient: undefined });
        await expect(createCapabilityExecutors(d).executorCallbacks.resolveProcess(PROCESS)).rejects.toThrow(/chain/i);
        expect(d.resolveProcess).not.toHaveBeenCalled();
    });
});

describe("createCapabilityExecutors — the provenance leaf attestation", () => {
    it("files the buyer's attestation under the reserved key, the leaf's bytes as content", async () => {
        const { deps: d } = deps();
        await createCapabilityExecutors(d).executorCallbacks.attestProvenanceLeaf({
            executionType: "transaction", kind: "attest-provenance-leaf",
            orderHash: "order-1", agreementHash: AGREEMENT_HASH, processDesignHash: DESIGN, party: "buyer",
        });
        expect(d.submitAttestation).toHaveBeenCalledWith("buyer", expect.objectContaining({
            orderHash: "order-1",
            clauseId: PROVENANCE_LEAF_KEY,
            stage: 0,
            content: provenanceLeafBytes(AGREEMENT_HASH, DESIGN),
        }));
        expect(keccak256(provenanceLeafBytes(AGREEMENT_HASH, DESIGN))).toBe(provenanceContentRef(AGREEMENT_HASH, DESIGN));
    });
});
