/**
 * The agent loop on the batch path. The context reads both order emitters
 * and marks each order and process with the path whose contract emitted it;
 * the proposer carries that path on every action; and the executor sends an
 * action of a batched process to a relay, or, with none configured, sends
 * nothing and says so. `FigaroCore` and the attestation coordinator do not
 * know a batched process (docs/SCALING_STRATEGY.md § "The two paths share no
 * state"), so nothing of one ever goes to them.
 *
 * The logs are encoded with the Core's ABI under each emitter's address and
 * read through the real `FigaroContext`. The wallet and the relay's HTTP
 * answers are stood in for; the relay client is the real `SequencerClient`.
 */
import { describe, it, expect } from "vitest";
import type { Log, PublicClient, WalletClient } from "viem";
import { FigaroContext } from "../src/agent/context.js";
import { proposeActions } from "../src/agent/proposer.js";
import type { ResolveProcessAction, AttestAction } from "../src/agent/proposer.js";
import { executeAction } from "../src/agent/autonomous.js";
import { SequencerClient } from "../src/agent/sequencer.js";
import {
    buildDomain, computeCommitmentProcessId, computeOrderHash, orderToCommitment, ZERO_PROCESS_ID,
} from "../src/commitments.js";
import type { Address, Commitment, FigaroAddresses, Hex } from "../src/types.js";
import { logClient, orderCommittedLog } from "./coreLogs.js";
import { word } from "./hex.js";
import { narrow } from "../../test/fixtures/narrow.js";
import { BUYER, CHAIN_ID, CORE, RETIRED_VERIFIER, SELLER, TOKEN, VERIFIER, COORDINATOR } from "./parties.js";

const SIG = `0x${"ab".repeat(64)}1b` as Hex;
const TX = `0x${"11".repeat(32)}` as Hex;

/** An `OrderCommitted` log under `address`: the root of process `processId`. */
const committed = (address: Address, orderHash: Hex, processId: Hex, blockNumber: bigint): Log =>
    orderCommittedLog({ address, blockNumber, transactionHash: word(0xf0) }, { orderHash, processId });

/** A wallet that records every typed-data signature and every write. */
function recordingWallet(address: Address) {
    const signed: Array<{ domain: unknown; primaryType: string; message: Record<string, unknown> }> = [];
    const writes: Array<{ address: Address; functionName: string }> = [];
    const wallet = {
        chain: null,
        account: { address },
        signTypedData: async (req: { domain: unknown; primaryType: string; message: Record<string, unknown> }) => {
            signed.push(req);
            return SIG;
        },
        writeContract: async (req: { address: Address; functionName: string }) => {
            writes.push(req);
            return TX;
        },
    } as unknown as WalletClient;
    return { wallet, signed, writes };
}

/** The real relay client over a recorded HTTP exchange that admits every operation. */
function recordingRelay() {
    const bodies: Array<Record<string, Record<string, unknown>>> = [];
    const urls: string[] = [];
    const relay = new SequencerClient({
        url: "http://relay.test",
        fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
            urls.push(String(input));
            bodies.push(JSON.parse(String(init?.body)).operation);
            return new Response(JSON.stringify({ id: 7 }), { status: 200 });
        }) as typeof globalThis.fetch,
    });
    return { relay, bodies, urls };
}

const BOTH: FigaroAddresses = { core: CORE, batchVerifier: VERIFIER, attestationCoordinator: COORDINATOR };

/** A context synced over one direct root (process 1) and one batched root (process 2). */
async function syncedContext(addresses: FigaroAddresses = BOTH): Promise<FigaroContext> {
    const ctx = new FigaroContext(logClient({ logs: [
        committed(CORE, word(0x11), word(1), 3n),
        committed(VERIFIER, word(0x22), word(2), 4n),
    ], chainId: CHAIN_ID }), addresses);
    await ctx.sync();
    return ctx;
}

describe("FigaroContext marks each order and process with the path that emitted it", () => {
    it("the Core's commit is on the direct path, the verifier's on the batch path", async () => {
        const ctx = await syncedContext();
        expect(ctx.getProcess(word(1))!.path).toBe("direct");
        expect(ctx.getOrder(word(0x11))!.path).toBe("direct");
        expect(ctx.getProcess(word(2))!.path).toBe("batch");
        expect(ctx.getOrder(word(0x22))!.path).toBe("batch");
        expect(ctx.getProcessBriefing(word(2))!.path).toBe("batch");
    });

    it("with no batch verifier configured, only the Core is read and every process is on the direct path", async () => {
        const ctx = await syncedContext({ core: CORE });
        expect(ctx.getProcess(word(1))!.path).toBe("direct");
        expect(ctx.getProcess(word(2))).toBeUndefined();
    });
});

describe("proposeActions carries the process's path on every action", () => {
    it("a batched process: resolve and attest, each marked batch", async () => {
        const ctx = await syncedContext();
        const buyerActions = proposeActions(ctx.getProcess(word(2))!, BUYER);
        expect(buyerActions.map((a) => [a.type, a.path])).toEqual([["resolve-process", "batch"], ["attest-as-buyer", "batch"]]);
        const sellerActions = proposeActions(ctx.getProcess(word(2))!, SELLER);
        expect(sellerActions.map((a) => [a.type, a.path])).toEqual([["attest-as-seller", "batch"]]);
    });

    it("a direct process: the same actions, each marked direct", async () => {
        const ctx = await syncedContext();
        expect(proposeActions(ctx.getProcess(word(1))!, BUYER).map((a) => a.path)).toEqual(["direct", "direct"]);
    });
});

/** A batched root order, as the verifier emits it: its process id is the
 *  commitment's digest under the verifier's domain. */
function batchedRoot(verifier: Address = VERIFIER): { signed: Commitment; asEvent: Commitment; processId: Hex } {
    const ctx = { processId: ZERO_PROCESS_ID, buyer: BUYER, seller: SELLER, token: TOKEN, payment: 10n, runningTotal: 10n, checkoutHash: word(0xc0), salt: 1n, commitDeadline: 2n };
    const processId = computeCommitmentProcessId(ctx, CHAIN_ID, verifier);
    return { signed: ctx, asEvent: { ...ctx, processId }, processId };
}

const chainPub = { getChainId: async () => CHAIN_ID } as unknown as PublicClient;

describe("a process a batch verifier the deployment replaced holds", () => {
    const WITH_REPLACED: FigaroAddresses = { ...BOTH, retiredBatchVerifiers: [RETIRED_VERIFIER] };

    /** A context synced over one root on the live verifier (process 2) and one on the replaced verifier (process 3). */
    async function synced(addresses: FigaroAddresses): Promise<FigaroContext> {
        const ctx = new FigaroContext(logClient({ logs: [
            committed(VERIFIER, word(0x22), word(2), 4n),
            committed(RETIRED_VERIFIER, word(0x33), word(3), 2n),
        ], chainId: CHAIN_ID }), addresses);
        await ctx.sync();
        return ctx;
    }

    it("is read, is on the batch path, and carries the verifier that holds it onto every action", async () => {
        const ctx = await synced(WITH_REPLACED);
        expect(ctx.getProcess(word(3))!.path).toBe("batch");
        expect(ctx.getProcess(word(3))!.batchVerifier).toBe(RETIRED_VERIFIER);
        expect(ctx.getProcess(word(2))!.batchVerifier).toBe(VERIFIER);
        expect(proposeActions(ctx.getProcess(word(3))!, BUYER).map((a) => [a.type, a.path, a.batchVerifier]))
            .toEqual([["resolve-process", "batch", RETIRED_VERIFIER], ["attest-as-buyer", "batch", RETIRED_VERIFIER]]);
    });

    it("is not read when the deployment names no replaced verifier", async () => {
        const ctx = await synced(BOTH);
        expect(ctx.getProcess(word(3))).toBeUndefined();
        expect(ctx.getProcess(word(2))!.path).toBe("batch");
    });

    it("the buyer's resolve is signed under the replaced verifier's domain, its root restored under that domain", async () => {
        const { signed, asEvent, processId } = batchedRoot(RETIRED_VERIFIER);
        const action = { type: "resolve-process", description: "", path: "batch", batchVerifier: RETIRED_VERIFIER, processId, caller: BUYER, commitments: [asEvent], settlements: [], totalBuyerPayout: 0n, totalSellerPayout: 0n } as ResolveProcessAction;
        const { wallet, signed: sigs, writes } = recordingWallet(BUYER);
        const { relay, bodies } = recordingRelay();

        expect(await executeAction(wallet, chainPub, WITH_REPLACED, action, {}, { relay })).toEqual({ sent: "relay", operationId: 7 });
        expect(writes).toEqual([]);
        expect(sigs.map((sig) => sig.domain)).toEqual([buildDomain(CHAIN_ID, RETIRED_VERIFIER)]);
        expect((bodies[0].Resolve.commitments as Array<{ process_id: Hex }>)[0].process_id).toBe(signed.processId);
    });

    it("an action naming a verifier the deployment does not hold signs nothing", async () => {
        const { asEvent, processId } = batchedRoot(RETIRED_VERIFIER);
        const action = { type: "resolve-process", description: "", path: "batch", batchVerifier: RETIRED_VERIFIER, processId, caller: BUYER, commitments: [asEvent], settlements: [], totalBuyerPayout: 0n, totalSellerPayout: 0n } as ResolveProcessAction;
        const { wallet, signed: sigs } = recordingWallet(BUYER);
        const { relay, bodies } = recordingRelay();

        await expect(executeAction(wallet, chainPub, BOTH, action, {}, { relay }))
            .rejects.toThrow(/neither addresses\.batchVerifier nor one of addresses\.retiredBatchVerifiers, so nothing was signed/);
        expect(sigs).toEqual([]);
        expect(bodies).toEqual([]);
    });
});

describe("executeAction on a batched process", () => {
    it("with a relay: the buyer's resolve is signed under the verifier's domain and sent to the relay, never to FigaroCore", async () => {
        const { signed, asEvent, processId } = batchedRoot();
        const action = { type: "resolve-process", description: "", path: "batch", processId, caller: BUYER, commitments: [asEvent], settlements: [], totalBuyerPayout: 0n, totalSellerPayout: 0n } as ResolveProcessAction;
        const { wallet, signed: sigs, writes } = recordingWallet(BUYER);
        const { relay, bodies, urls } = recordingRelay();

        const result = await executeAction(wallet, chainPub, BOTH, action, {}, { relay });

        expect(result).toEqual({ sent: "relay", operationId: 7 });
        expect(writes).toEqual([]);
        expect(sigs).toHaveLength(1);
        expect(sigs[0].primaryType).toBe("ResolveProcess");
        expect(sigs[0].domain).toEqual(buildDomain(CHAIN_ID, VERIFIER));
        expect(sigs[0].message).toEqual({ processId, runningTotal: 10n });
        expect(urls).toEqual(["http://relay.test/submit"]);
        const op = bodies[0].Resolve;
        expect(op.process_id).toBe(processId);
        expect(op.running_total).toBe("10");
        // The root is restored to the processId 0 its parties signed.
        expect((op.commitments as Array<{ process_id: Hex }>)[0].process_id).toBe(signed.processId);
    });

    it("with a relay: the seller's attestation is signed for the verifier's order id and sent to the relay, never to the coordinator", async () => {
        const { signed, processId } = batchedRoot();
        const action = { type: "attest-as-seller", description: "", path: "batch", processId, attester: SELLER, orderHashes: [] } as AttestAction;
        const attestation = { target: signed, clauseId: word(0xdd), stage: 1, clauseDataHash: word(0xcd), proof: [word(0x99)], contentRef: word(0xce) };
        const { wallet, signed: sigs, writes } = recordingWallet(SELLER);
        const { relay, bodies } = recordingRelay();

        const result = await executeAction(wallet, chainPub, BOTH, action, { attestation }, { relay });

        expect(result).toEqual({ sent: "relay", operationId: 7 });
        expect(writes).toEqual([]);
        expect(sigs[0].primaryType).toBe("AttestSeller");
        expect(sigs[0].domain).toEqual(buildDomain(CHAIN_ID, VERIFIER));
        expect(sigs[0].message).toEqual({ orderHash: computeOrderHash(signed, CHAIN_ID, VERIFIER), clauseId: word(0xdd), stage: 1, contentRef: word(0xce) });
        const op = bodies[0].AttestAsSeller;
        expect(op.clause_id).toBe(word(0xdd));
        expect(op.content_ref).toBe(word(0xce));
        expect(op.proof).toEqual({ clause_data_hash: word(0xcd), inclusion_proof: [word(0x99)] });
    });

    it("with a relay: the buyer's attestation names the verifier's process id and goes to the relay", async () => {
        const { signed, processId } = batchedRoot();
        const action = { type: "attest-as-buyer", description: "", path: "batch", processId, attester: BUYER, orderHashes: [] } as AttestAction;
        const attestation = { target: signed, clauseId: word(0xdd), stage: 2, clauseDataHash: word(0xcd), proof: [], contentRef: word(0xce) };
        const { wallet, signed: sigs, writes } = recordingWallet(BUYER);
        const { relay, bodies } = recordingRelay();

        await executeAction(wallet, chainPub, BOTH, action, { attestation }, { relay });

        expect(writes).toEqual([]);
        expect(sigs[0].primaryType).toBe("AttestBuyer");
        expect(sigs[0].message.processId).toBe(processId);
        expect(Object.keys(bodies[0])).toEqual(["AttestAsBuyer"]);
    });

    it("without a relay: nothing is signed or sent, and the result says the process is on the batch path", async () => {
        const { asEvent, processId } = batchedRoot();
        const resolve = { type: "resolve-process", description: "", path: "batch", processId, caller: BUYER, commitments: [asEvent], settlements: [], totalBuyerPayout: 0n, totalSellerPayout: 0n } as ResolveProcessAction;
        const attest = { type: "attest-as-seller", description: "", path: "batch", processId, attester: SELLER, orderHashes: [] } as AttestAction;
        const { wallet, signed: sigs, writes } = recordingWallet(BUYER);

        for (const action of [resolve, attest]) {
            const result = await executeAction(wallet, chainPub, BOTH, action);
            expect(result.sent).toBe("nothing");
            const nothing = narrow(result, "sent", "nothing");
            expect(nothing.reason).toBe("batch-path-without-relay");
            expect(nothing.detail).toMatch(/batch path/);
        }
        expect(writes).toEqual([]);
        expect(sigs).toEqual([]);
    });

    it("a direct process: the resolve is written to FigaroCore as before, and the relay is not asked", async () => {
        const root = orderToCommitment({ orderHash: word(0x11), processId: ZERO_PROCESS_ID, buyer: BUYER, seller: SELLER, token: TOKEN, payment: 10n, runningTotal: 10n, checkoutHash: word(0xc0), salt: 1n, commitDeadline: 2n, state: 0, blockNumber: 1 });
        const derived = computeCommitmentProcessId(root, CHAIN_ID, CORE);
        const action = { type: "resolve-process", description: "", path: "direct", processId: derived, caller: BUYER, commitments: [{ ...root, processId: derived }], settlements: [], totalBuyerPayout: 0n, totalSellerPayout: 0n } as ResolveProcessAction;
        const { wallet, signed: sigs, writes } = recordingWallet(BUYER);
        const { relay, urls } = recordingRelay();

        const result = await executeAction(wallet, chainPub, BOTH, action, {}, { relay });

        expect(result).toEqual({ sent: "transaction", hash: TX });
        expect(writes.map((w) => [w.address, w.functionName])).toEqual([[CORE, "resolveProcess"]]);
        expect(sigs).toEqual([]);
        expect(urls).toEqual([]);
    });
});
