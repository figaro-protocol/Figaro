/**
 * signatureVerdicts.test.ts — the audit surface's per-order signature verdicts.
 *
 * Real crypto throughout: commitments are signed with viem local accounts and
 * verified through the SDK's canonical `verifyCommitmentSignature` — nothing
 * cryptographic is mocked. Only the log store (`getAllOrderCommitted`) and the
 * transaction fetch (`client.getTransaction`) are faked, since jsdom has no
 * chain.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { encodeFunctionData, type Hex, type PublicClient } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { ZERO_BYTES32 } from "@/lib/shared/evm";
import {
    CORE_ABI,
    MULTICALL3_ABI,
    MULTICALL3_ADDRESS,
    WITNESS_SWAP_AND_COMMIT_COORDINATOR_ABI,
    DISABLED_SWAP_FUNDING_LEG,
    COMMITMENT_TYPES,
    buildDomain,
    computeOrderHash,
    type Commitment,
} from "@figaro-protocol/sdk";
import {
    decodeCommitCalldata,
    verdictsForCommitCalldata,
    verifyOrderCommitSignatures,
} from "@/lib/data/audit/signatureVerdicts";
import { ANVIL_KEYS } from "../anvilAccounts";

const CHAIN_ID = 31337;
const CORE = "0x0Dac9D673a37cEAfc220eb0B5646375A6Eb88cb5" as const;

vi.mock("@/lib/core/contracts", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@/lib/core/contracts")>();
    return {
        ...actual,
        // The verifier the record names is the one `getBatchVerifier` answers:
        // the order readers tell a batched commit by its emitter's address.
        CONTRACTS: {
            ...actual.CONTRACTS,
            core: "0x0Dac9D673a37cEAfc220eb0B5646375A6Eb88cb5",
            get batchVerifier() { return getBatchVerifierMock() ?? ""; },
        },
        getBatchVerifier: () => getBatchVerifierMock(),
    };
});

const getAllOrderCommittedMock = vi.fn();
vi.mock("@/lib/core/indexer", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@/lib/core/indexer")>();
    return {
        ...actual,
        getAllOrderCommitted: (...args: unknown[]) => getAllOrderCommittedMock(...args),
    };
});

// The batch universe. Only the two verifier log reads and the address resolver
// are faked — the crease logic under test (which universe answered, how tightly
// the order binds to a batch) is real.
const BATCH_VERIFIER = "0xfE9A08Cbd38397E2b8f96BC49Bd8d4cd9e622e50" as const;
const getBatchVerifierMock = vi.fn();
// A swap coordinator no deployment record names: anyone may deploy one.
const COORDINATOR = "0x9fE46736679d2D9a65F0992F2272dE9f3c7fa6e0" as const;
const getBatchAttestationsByOrderMock = vi.fn();
const getAllBatchSettledMock = vi.fn();
vi.mock("@/lib/core/attestationIndexer", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@/lib/core/attestationIndexer")>();
    return {
        ...actual,
        getBatchAttestationsByOrder: (...args: unknown[]) => getBatchAttestationsByOrderMock(...args),
        getAllBatchSettled: (...args: unknown[]) => getAllBatchSettledMock(...args),
    };
});

// The page's scan client: the reader takes its transaction and contract
// reads from the client its scans read through, never one a caller hands in.
const scan = vi.hoisted(() => ({ client: null as unknown }));
vi.mock("@/lib/core/eventCache", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/core/eventCache")>()),
    ...(await import("../support/historyViewMock")).historyViewMock(() => scan.client),
    scanClient: () => scan.client,
}));

// Deterministic anvil test keys (devnet-only, publicly known).
const buyerAccount = privateKeyToAccount(
    ANVIL_KEYS[0],
);
const sellerAccount = privateKeyToAccount(
    ANVIL_KEYS[1],
);
const strangerAccount = privateKeyToAccount(
    ANVIL_KEYS[2],
);

const commitment: Commitment = {
    processId: ZERO_BYTES32,
    buyer: buyerAccount.address,
    seller: sellerAccount.address,
    token: "0x5FbDB2315678afecb367f032d93F642f64180aa3",
    payment: 1_000_000_000_000_000_000n,
    runningTotal: 1_000_000_000_000_000_000n,
    checkoutHash: `0x${"ab".repeat(32)}`,
    salt: 7n,
    commitDeadline: 4_000_000_000n,
};

const signCommitment = (account: typeof buyerAccount) =>
    account.signTypedData({
        domain: buildDomain(CHAIN_ID, CORE),
        types: COMMITMENT_TYPES,
        primaryType: "Commitment",
        message: commitment,
    });

const orderHash = computeOrderHash(commitment, CHAIN_ID, CORE);

/** The verdicts of the order, read with `client` as the page's scan client. */
function verifyWith(client: PublicClient) {
    scan.client = client;
    return verifyOrderCommitSignatures(CHAIN_ID, orderHash);
}
const ctx = { chainId: CHAIN_ID, core: CORE };

/** A commit sent with the order fee: a Multicall3 `aggregate3Value` bundle of
 *  the fee's transfers (value, no calldata) and the committing calls. */
const feeBundle = (...commits: { target: Hex; callData: Hex }[]): Hex =>
    encodeFunctionData({
        abi: MULTICALL3_ABI,
        functionName: "aggregate3Value",
        args: [[
            { target: strangerAccount.address, allowFailure: false, value: 6n, callData: "0x" },
            ...commits.map((c) => ({ ...c, allowFailure: false, value: 0n })),
        ]],
    });

let buyerSig: Hex;
let sellerSig: Hex;
let commitInput: Hex;

beforeEach(async () => {
    getAllOrderCommittedMock.mockReset();
    // Default: the batch universe knows nothing, so every pre-existing
    // direct-path expectation keeps its exact meaning.
    getBatchVerifierMock.mockReset().mockReturnValue(null);
    getBatchAttestationsByOrderMock.mockReset().mockResolvedValue([]);
    getAllBatchSettledMock.mockReset().mockResolvedValue([]);
    buyerSig = await signCommitment(buyerAccount);
    sellerSig = await signCommitment(sellerAccount);
    commitInput = encodeFunctionData({
        abi: CORE_ABI,
        functionName: "commit",
        args: [commitment, buyerSig, sellerSig],
    });
});

describe("decodeCommitCalldata", () => {
    it("decodes FigaroCore's commit path", () => {
        const decoded = decodeCommitCalldata(commitInput);
        expect(decoded).not.toBeNull();
        expect(decoded!.commitment.buyer).toBe(commitment.buyer);
        expect(decoded!.buyerSig).toBe(buyerSig);
        expect(decoded!.sellerSig).toBe(sellerSig);
    });

    it("decodes the swapAndCommit path", () => {
        const input = encodeFunctionData({
            abi: WITNESS_SWAP_AND_COMMIT_COORDINATOR_ABI,
            functionName: "swapAndCommit",
            args: [commitment, buyerSig, sellerSig, DISABLED_SWAP_FUNDING_LEG, DISABLED_SWAP_FUNDING_LEG],
        });
        const decoded = decodeCommitCalldata(input);
        expect(decoded).not.toBeNull();
        expect(decoded!.sellerSig).toBe(sellerSig);
    });

    it("returns null for calldata that is not a commit", () => {
        expect(decodeCommitCalldata("0xdeadbeef")).toBeNull();
    });
});

describe("verdictsForCommitCalldata", () => {
    it("reports both signatures valid when each recovers to its party", async () => {
        const verdicts = await verdictsForCommitCalldata(commitInput, orderHash, ctx);
        expect(verdicts).toEqual({ buyer: "valid", seller: "valid" });
    });

    it("reports invalid when a signature recovers to someone else", async () => {
        const forged = await strangerAccount.signTypedData({
            domain: buildDomain(CHAIN_ID, CORE),
            types: COMMITMENT_TYPES,
            primaryType: "Commitment",
            message: commitment,
        });
        const input = encodeFunctionData({
            abi: CORE_ABI,
            functionName: "commit",
            args: [commitment, forged, sellerSig],
        });
        const verdicts = await verdictsForCommitCalldata(input, orderHash, ctx);
        expect(verdicts).toEqual({ buyer: "invalid", seller: "valid" });
    });

    it("reports invalid for a missing (empty) signature", async () => {
        const input = encodeFunctionData({
            abi: CORE_ABI,
            functionName: "commit",
            args: [commitment, buyerSig, "0x"],
        });
        const verdicts = await verdictsForCommitCalldata(input, orderHash, ctx);
        expect(verdicts).toEqual({ buyer: "valid", seller: "invalid" });
    });

    it("refuses to bind calldata to a different order (null, not a false verdict)", async () => {
        const verdicts = await verdictsForCommitCalldata(commitInput, `0x${"cd".repeat(32)}`, ctx);
        expect(verdicts).toBeNull();
    });

    it("returns null for undecodable calldata", async () => {
        expect(await verdictsForCommitCalldata("0x12345678", orderHash, ctx)).toBeNull();
    });

    it("reads the commit inside the order fee's Multicall3 bundle", async () => {
        const verdicts = await verdictsForCommitCalldata(feeBundle({ target: CORE, callData: commitInput }), orderHash, ctx);
        expect(verdicts).toEqual({ buyer: "valid", seller: "valid" });
    });

    it("binds the bundle's commit of this order, past another order's commit", async () => {
        const other = { ...commitment, salt: 8n };
        const otherInput = encodeFunctionData({ abi: CORE_ABI, functionName: "commit", args: [other, "0x", "0x"] });
        const verdicts = await verdictsForCommitCalldata(
            feeBundle({ target: CORE, callData: otherInput }, { target: CORE, callData: commitInput }),
            orderHash,
            ctx,
        );
        expect(verdicts).toEqual({ buyer: "valid", seller: "valid" });
    });

    it("returns null for a bundle that commits no call of this order", async () => {
        expect(await verdictsForCommitCalldata(feeBundle(), orderHash, ctx)).toBeNull();
    });

    it("returns null for an empty bundle", async () => {
        const empty = encodeFunctionData({ abi: MULTICALL3_ABI, functionName: "aggregate3Value", args: [[]] });
        expect(await verdictsForCommitCalldata(empty, orderHash, ctx)).toBeNull();
    });

    // The bundle is read by the SDK's one parse of it, and this reader holds
    // it to none of the signer's rules: a commit is bound by the order's hash
    // and its signatures, whatever else the bundle carries.
    it("reads this order's commit in a bundle the signer would refuse: before the last call, after a call with calldata, with a call allowed to fail", async () => {
        const approve = `0x095ea7b3${"00".repeat(12)}${"ee".repeat(20)}${"ff".repeat(32)}` as Hex;
        const odd = encodeFunctionData({
            abi: MULTICALL3_ABI,
            functionName: "aggregate3Value",
            args: [[
                { target: strangerAccount.address, allowFailure: true, value: 0n, callData: approve },
                { target: CORE, allowFailure: false, value: 0n, callData: commitInput },
                { target: strangerAccount.address, allowFailure: false, value: 6n, callData: "0x" },
            ]],
        });
        expect(await verdictsForCommitCalldata(odd, orderHash, ctx)).toEqual({ buyer: "valid", seller: "valid" });
    });
});

describe("verifyOrderCommitSignatures", () => {
    const clientWith = (
        getTransaction: (args: { hash: Hex }) => Promise<{ input: Hex; to: Hex | null }>,
    ) =>
        ({ getTransaction } as unknown as PublicClient);
    const TX_HASH = `0x${"11".repeat(32)}` as Hex;

    it("verifies both signatures from the commit transaction's calldata", async () => {
        getAllOrderCommittedMock.mockResolvedValue([
            { args: { orderHash }, transactionHash: TX_HASH },
        ]);
        const client = clientWith(async ({ hash }) => {
            expect(hash).toBe(TX_HASH);
            return { input: commitInput, to: CORE };
        });
        const verdicts = await verifyWith(client);
        expect(verdicts).toEqual({ buyer: "valid", seller: "valid", transactionHash: TX_HASH, batch: null });
    });

    it("reads a commit sent with the order fee, through Multicall3: valid where each signature recovers", async () => {
        getAllOrderCommittedMock.mockResolvedValue([
            { args: { orderHash }, transactionHash: TX_HASH },
        ]);
        const client = clientWith(async () => ({ input: feeBundle({ target: CORE, callData: commitInput }), to: MULTICALL3_ADDRESS }));
        const verdicts = await verifyWith(client);
        expect(verdicts).toEqual({ buyer: "valid", seller: "valid", transactionHash: TX_HASH, batch: null });
    });

    it("reads the same bundle sent to another address than Multicall3: the carrier is read from the transaction, never from a known address", async () => {
        getAllOrderCommittedMock.mockResolvedValue([
            { args: { orderHash }, transactionHash: TX_HASH },
        ]);
        const client = clientWith(async () => ({ input: feeBundle({ target: CORE, callData: commitInput }), to: strangerAccount.address }));
        const verdicts = await verifyWith(client);
        expect(verdicts).toEqual({ buyer: "valid", seller: "valid", transactionHash: TX_HASH, batch: null });
    });

    it("reports unavailable when the order has no committed log", async () => {
        getAllOrderCommittedMock.mockResolvedValue([]);
        const client = clientWith(async () => {
            throw new Error("must not be called");
        });
        const verdicts = await verifyWith(client);
        expect(verdicts).toEqual({ buyer: "unavailable", seller: "unavailable", transactionHash: null, batch: null });
    });

    it("reports unavailable when the log carries no transaction hash", async () => {
        getAllOrderCommittedMock.mockResolvedValue([
            { args: { orderHash }, transactionHash: null },
        ]);
        const client = clientWith(async () => {
            throw new Error("must not be called");
        });
        const verdicts = await verifyWith(client);
        expect(verdicts).toEqual({ buyer: "unavailable", seller: "unavailable", transactionHash: null, batch: null });
    });

    it("rejects — never 'unavailable' — when the transaction cannot be fetched (a failed read renders no verdict)", async () => {
        getAllOrderCommittedMock.mockResolvedValue([
            { args: { orderHash }, transactionHash: TX_HASH },
        ]);
        const client = clientWith(async () => {
            throw new Error("rpc down");
        });
        await expect(verifyWith(client)).rejects.toThrow("rpc down");
    });

    it("reports unavailable (keeping the tx hash) for undecodable calldata", async () => {
        getAllOrderCommittedMock.mockResolvedValue([
            { args: { orderHash }, transactionHash: TX_HASH },
        ]);
        const client = clientWith(async () => ({ input: "0xdeadbeef" as Hex, to: CORE }));
        const verdicts = await verifyWith(client);
        expect(verdicts).toEqual({ buyer: "unavailable", seller: "unavailable", transactionHash: TX_HASH, batch: null });
    });

    it("reports INDIRECT, never invalid, for a commit made through another contract with the same selector", async () => {
        // A contract exposing `commit(c, bytes, bytes)` whose signature
        // arguments are its own (here: signed over ITS domain) and that hands
        // FigaroCore other bytes. The struct reproduces the order hash, so a
        // selector match alone would read "✗ Invalid" for a commit
        // FigaroCore accepted.
        const WRAPPER = strangerAccount.address;
        const sign = (a: typeof buyerAccount) =>
            a.signTypedData({
                domain: buildDomain(CHAIN_ID, WRAPPER),
                types: COMMITMENT_TYPES,
                primaryType: "Commitment",
                message: commitment,
            });
        const input = encodeFunctionData({
            abi: CORE_ABI,
            functionName: "commit",
            args: [commitment, await sign(buyerAccount), await sign(sellerAccount)],
        });
        // Without the target check this calldata grades as invalid.
        expect(await verdictsForCommitCalldata(input, orderHash, ctx)).toEqual({
            buyer: "invalid",
            seller: "invalid",
        });
        getAllOrderCommittedMock.mockResolvedValue([
            { args: { orderHash }, transactionHash: TX_HASH },
        ]);
        const verdicts = await verifyWith(clientWith(async () => ({ input, to: WRAPPER })));
        expect(verdicts).toEqual({ buyer: "indirect", seller: "indirect", transactionHash: TX_HASH, batch: null });
    });

    it("reads a swapAndCommit sent to a coordinator no list names, from the transaction alone", async () => {
        getAllOrderCommittedMock.mockResolvedValue([
            { args: { orderHash }, transactionHash: TX_HASH },
        ]);
        const input = encodeFunctionData({
            abi: WITNESS_SWAP_AND_COMMIT_COORDINATOR_ABI,
            functionName: "swapAndCommit",
            args: [commitment, buyerSig, sellerSig, DISABLED_SWAP_FUNDING_LEG, DISABLED_SWAP_FUNDING_LEG],
        });
        const verdicts = await verifyWith(clientWith(async () => ({ input, to: COORDINATOR })));
        expect(verdicts).toEqual({ buyer: "valid", seller: "valid", transactionHash: TX_HASH, batch: null });
    });

    it("through another contract, a party whose signature recovers reads valid and one whose does not reads INDIRECT, never invalid", async () => {
        const forged = await strangerAccount.signTypedData({
            domain: buildDomain(CHAIN_ID, CORE),
            types: COMMITMENT_TYPES,
            primaryType: "Commitment",
            message: commitment,
        });
        const input = encodeFunctionData({
            abi: WITNESS_SWAP_AND_COMMIT_COORDINATOR_ABI,
            functionName: "swapAndCommit",
            args: [commitment, buyerSig, forged, DISABLED_SWAP_FUNDING_LEG, DISABLED_SWAP_FUNDING_LEG],
        });
        getAllOrderCommittedMock.mockResolvedValue([
            { args: { orderHash }, transactionHash: TX_HASH },
        ]);
        const verdicts = await verifyWith(clientWith(async () => ({ input, to: COORDINATOR })));
        expect(verdicts).toEqual({ buyer: "valid", seller: "indirect", transactionHash: TX_HASH, batch: null });
    });

    it("through another contract, calldata that decodes as no commit reads INDIRECT", async () => {
        getAllOrderCommittedMock.mockResolvedValue([
            { args: { orderHash }, transactionHash: TX_HASH },
        ]);
        const verdicts = await verifyWith(clientWith(async () => ({ input: "0xdeadbeef" as Hex, to: COORDINATOR })));
        expect(verdicts).toEqual({ buyer: "indirect", seller: "indirect", transactionHash: TX_HASH, batch: null });
    });
});

/**
 * The batch universe. A batched order's signatures sit in the batch's
 * operation stream, not in a `commit` call, so the direct walk does not apply —
 * the guest verified both inside the proof, and the verifier's re-emitted
 * `Attestation` and `BatchSettled` bind the order to that proof.
 */
describe("verifyOrderCommitSignatures — batch path", () => {
    const VKEY = `0x${"aa".repeat(32)}` as Hex;
    const SETTLE_TX = `0x${"22".repeat(32)}` as Hex;
    const COMMIT_TX = `0x${"11".repeat(32)}` as Hex;

    /** A client that answers the vkey read; `getTransaction` must not be hit on
     *  the batch path (there is no commit transaction to fetch). */
    const batchClient = (readContract = async () => VKEY as unknown) =>
        ({
            readContract,
            getTransaction: async () => {
                throw new Error("must not be called on the batch path");
            },
        } as unknown as PublicClient);

    beforeEach(() => {
        getAllOrderCommittedMock.mockResolvedValue([]);
        getBatchVerifierMock.mockReturnValue(BATCH_VERIFIER);
    });

    it("reports PROVED, naming the batch, for a batch-resolved order", async () => {
        getBatchAttestationsByOrderMock.mockResolvedValue([
            { args: { orderHash }, transactionHash: SETTLE_TX },
        ]);
        getAllBatchSettledMock.mockResolvedValue([
            { args: { batchId: 7n }, transactionHash: SETTLE_TX },
        ]);
        const verdicts = await verifyWith(batchClient());
        expect(verdicts).toEqual({
            buyer: "proved",
            seller: "proved",
            transactionHash: null,
            batch: { batchId: 7n, transactionHash: SETTLE_TX, verifier: BATCH_VERIFIER, programVKey: VKEY },
        });
    });

    it("reports PROVED for a commit the VERIFIER logged, never fetching its transaction", async () => {
        // The order readers fold both emitters, so a batched order's
        // OrderCommitted arrives beside the Core's; its emitter decides.
        getAllOrderCommittedMock.mockResolvedValue([
            { address: BATCH_VERIFIER, args: { orderHash }, transactionHash: SETTLE_TX },
        ]);
        // No attestation at all: the verifier's own commit log binds the order.
        getBatchAttestationsByOrderMock.mockResolvedValue([]);
        getAllBatchSettledMock.mockResolvedValue([
            { args: { batchId: 7n }, transactionHash: SETTLE_TX },
        ]);
        const verdicts = await verifyWith(batchClient());
        expect(verdicts.buyer).toBe("proved");
        expect(verdicts.seller).toBe("proved");
        expect(verdicts.batch?.batchId).toBe(7n);
        expect(verdicts.batch?.transactionHash).toBe(SETTLE_TX);
    });

    it("falls back to the weaker statement when no BatchSettled binds the order", async () => {
        getBatchAttestationsByOrderMock.mockResolvedValue([
            { args: { orderHash }, transactionHash: SETTLE_TX },
        ]);
        // A resolution from a DIFFERENT transaction must never be borrowed.
        getAllBatchSettledMock.mockResolvedValue([
            { args: { batchId: 99n }, transactionHash: `0x${"33".repeat(32)}` },
        ]);
        const verdicts = await verifyWith(batchClient());
        expect(verdicts.buyer).toBe("proved");
        expect(verdicts.batch).toEqual({
            batchId: null,
            transactionHash: SETTLE_TX,
            verifier: BATCH_VERIFIER,
            programVKey: VKEY,
        });
    });

    it("still reports PROVED when the vkey cannot be read", async () => {
        getBatchAttestationsByOrderMock.mockResolvedValue([
            { args: { orderHash }, transactionHash: SETTLE_TX },
        ]);
        getAllBatchSettledMock.mockResolvedValue([
            { args: { batchId: 3n }, transactionHash: SETTLE_TX },
        ]);
        const client = batchClient(async () => {
            throw new Error("rpc down");
        });
        const verdicts = await verifyWith(client);
        expect(verdicts.buyer).toBe("proved");
        expect(verdicts.batch?.batchId).toBe(3n);
        expect(verdicts.batch?.programVKey).toBeNull();
    });

    it("reports unavailable — never proved — for an order no batch attested", async () => {
        getBatchAttestationsByOrderMock.mockResolvedValue([]);
        const verdicts = await verifyWith(batchClient());
        expect(verdicts).toEqual({
            buyer: "unavailable", seller: "unavailable", transactionHash: null, batch: null,
        });
    });

    it("reports unavailable when no batch verifier is configured", async () => {
        getBatchVerifierMock.mockReturnValue(null);
        getBatchAttestationsByOrderMock.mockResolvedValue([
            { args: { orderHash }, transactionHash: SETTLE_TX },
        ]);
        const verdicts = await verifyWith(batchClient());
        expect(verdicts.buyer).toBe("unavailable");
        expect(verdicts.batch).toBeNull();
    });

    it("does NOT weaken the direct path when the batch universe is live", async () => {
        // Same order present on the direct path AND attested by the verifier:
        // the calldata re-verification must win, with no batch provenance.
        getAllOrderCommittedMock.mockResolvedValue([
            { args: { orderHash }, transactionHash: COMMIT_TX },
        ]);
        getBatchAttestationsByOrderMock.mockResolvedValue([
            { args: { orderHash }, transactionHash: SETTLE_TX },
        ]);
        const client = {
            readContract: async () => VKEY as unknown,
            getTransaction: async () => ({ input: commitInput, to: CORE }),
        } as unknown as PublicClient;
        const verdicts = await verifyWith(client);
        expect(verdicts).toEqual({
            buyer: "valid", seller: "valid", transactionHash: COMMIT_TX, batch: null,
        });
    });
});
