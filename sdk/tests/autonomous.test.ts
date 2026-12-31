import { describe, it, expect } from "vitest";
import { encodeFunctionData, keccak256, type WalletClient, type PublicClient } from "viem";
import { executeAction, resolveProcess, attestAsBuyer, prepareAttestationContent } from "../src/agent/autonomous.js";
import { CORE_ABI, ATTESTATION_COORDINATOR_ABI } from "../src/abis.js";
import { MULTICALL3_ADDRESS, founderOf, orderFee } from "../src/orderFee.js";
import { encodeContentFromSpec } from "../src/clauses/index.js";
import { orderToCommitment, restoreSignedProcessId, ZERO_PROCESS_ID } from "../src/commitments.js";
import { OrderState } from "../src/types.js";
import type { Order, Commitment, FigaroAddresses, Address, Hex } from "../src/types.js";
import type { InitiateProcessAction } from "../src/agent/proposer.js";
import { CORE, BUYER, SELLER, TOKEN, CHAIN_ID, COORDINATOR, LOW_ADDRESS, VERIFIER } from "./parties.js";
import { parsedSpec } from "./specFixtures.js";
import { attestAction, attestationOf, chainPub, CLAUSE_ID, recordingWallet, resolveAction, rootUnder, SIG, TX, type WriteRequest } from "./recordingWallet.js";

const AGREEMENT = "0x00000000000000000000000000000000000000000000000000000000000a9ee1" as Hex;
const PROCESS = "0x0000000000000000000000000000000000000000000000000000000000000009" as Hex;

const addresses: FigaroAddresses = { core: CORE };
// executeAction throws BEFORE touching either client on every input-missing path.
const wallet = {} as unknown as WalletClient;
const pub = {} as unknown as PublicClient;

const DAO = "0x00000000000000000000000000000000000da0da" as Address;
const KEYS = "0x00000000000000000000000000000000000004e5" as Address;
const DESIGNER = "0x000000000000000000000000000000000000d351" as Address;
/** The local chain, where this release states a founder, with every read an
 *  order fee's plan makes: the designer of record, a base fee, Multicall3's
 *  code and a simulation in which every call succeeds. */
const feePub = {
    getChainId: async () => CHAIN_ID,
    readContract: async () => [DESIGNER, 1n, false] as const,
    getBlock: async () => ({ gasLimit: 30_000_000n, baseFeePerGas: 10n ** 9n }),
    getCode: async () => "0x6000" as Hex,
    simulateContract: async (args: { args: readonly [readonly unknown[]] }) => ({ result: args.args[0].map(() => ({ success: true, returnData: "0x" })) }),
} as unknown as PublicClient;
const feeAddresses: FigaroAddresses = { core: CORE, keyRegistry: KEYS, daoTreasury: DAO };

/** The calls of an order fee's bundle, from the request sent to Multicall3. */
function bundleOf(req: WriteRequest): { target: Address; value: bigint; callData: Hex }[] {
    return req.args[0] as { target: Address; value: bigint; callData: Hex }[];
}

function mkOrder(overrides: Partial<Order> = {}): Order {
    return {
        orderHash: "0x0000000000000000000000000000000000000000000000000000000000000001" as Hex,
        processId: PROCESS,
        buyer: BUYER,
        seller: SELLER,
        token: TOKEN,
        payment: 100n,
        runningTotal: 250n,
        checkoutHash: AGREEMENT,
        salt: 7n,
        commitDeadline: 999n,
        state: OrderState.Active,
        blockNumber: 1,
        ...overrides,
    };
}

/** A root order as its parties signed it, and the action that originates its process. */
const root: Commitment = orderToCommitment(mkOrder({ processId: ZERO_PROCESS_ID }));
const initiate: InitiateProcessAction = { type: "initiate-process", description: "", processId: ZERO_PROCESS_ID, buyer: BUYER, processDesignHash: `0x${"ab".repeat(32)}` as Hex, contentURI: "ipfs://x", registeredBy: SELLER };

describe("orderToCommitment", () => {
    it("maps every Commitment field, with the order's runningTotal as the commitment's", () => {
        const c = orderToCommitment(mkOrder());
        expect(c.buyer).toBe(BUYER);
        expect(c.seller).toBe(SELLER);
        expect(c.payment).toBe(100n);
        expect(c.runningTotal).toBe(250n);
        expect(c.salt).toBe(7n);
        expect(c.commitDeadline).toBe(999n);
    });
});

describe("restoreSignedProcessId", () => {
    it("recovers a root's signed processId=0 from its derived id", () => {
        const { asEvent } = rootUnder(CORE, root);
        expect(asEvent.processId).not.toBe(ZERO_PROCESS_ID);
        // The event/order would carry the derived id — restore should undo it.
        expect(restoreSignedProcessId(asEvent, CHAIN_ID, CORE).processId).toBe(ZERO_PROCESS_ID);
    });

    it("leaves a genuine sub-order (processId != its as-root digest) unchanged", () => {
        const sub: Commitment = orderToCommitment(mkOrder({
            processId: "0x1111111111111111111111111111111111111111111111111111111111111111" as Hex,
        }));
        expect(restoreSignedProcessId(sub, CHAIN_ID, CORE).processId).toBe(sub.processId);
    });
});

describe("executeAction — honest input gates (never fabricate)", () => {
    it("throws on resolve-process with no commitments", async () => {
        await expect(executeAction(wallet, pub, addresses, resolveAction(PROCESS, []))).rejects.toThrow(/no commitments/i);
    });

    it("throws on attest-as-seller without the merkle payload", async () => {
        await expect(executeAction(wallet, pub, addresses, attestAction("attest-as-seller", PROCESS, SELLER))).rejects.toThrow(/inputs\.attestation/i);
    });

    it("files attest-as-seller against the target order alone, the seller's own order", async () => {
        const target = orderToCommitment(mkOrder());
        const attestation = attestationOf(target);
        const { wallet: sellerWallet, calls } = recordingWallet(SELLER);
        const withCoordinator: FigaroAddresses = { core: CORE, attestationCoordinator: COORDINATOR };
        expect(await executeAction(sellerWallet, pub, withCoordinator, attestAction("attest-as-seller", PROCESS, SELLER), { attestation }))
            .toEqual({ sent: "transaction", hash: TX });
        expect(calls).toHaveLength(1);
        expect(calls[0].functionName).toBe("attestAsSeller");
        expect(calls[0].args).toEqual([target, CLAUSE_ID, 1, attestation.clauseDataHash, [], attestation.contentRef]);
    });

    it("throws on attest when the coordinator address is unconfigured", async () => {
        await expect(executeAction(wallet, pub, addresses, attestAction("attest-as-buyer", PROCESS, BUYER), { attestation: attestationOf(orderToCommitment(mkOrder())) })).rejects.toThrow(/attestationCoordinator/i);
    });
});

const BUYER_SIG = `0x${"b1".repeat(65)}` as Hex;
const SELLER_SIG = `0x${"5e".repeat(65)}` as Hex;

describe("resolveProcess — the buyer-only FigaroCore.resolveProcess write", () => {
    const commitments = [orderToCommitment(mkOrder())];

    it("writes resolveProcess(processId, commitments) to FigaroCore from the rootBuyer", async () => {
        const { wallet: buyerWallet, calls } = recordingWallet(BUYER);
        const result = await resolveProcess(buyerWallet, CORE, PROCESS, commitments);
        expect(result).toEqual({ hash: TX });
        expect(calls).toHaveLength(1);
        expect(calls[0].address).toBe(CORE);
        expect(calls[0].abi).toBe(CORE_ABI);
        expect(calls[0].functionName).toBe("resolveProcess");
        expect(calls[0].args).toEqual([PROCESS, commitments]);
    });

    it("matches the rootBuyer whatever the address's letter case", async () => {
        const otherCase = BUYER.toLowerCase() as Address;
        expect(otherCase).not.toBe(BUYER);
        const { wallet: buyerWallet, calls } = recordingWallet(otherCase);
        await resolveProcess(buyerWallet, CORE, PROCESS, commitments);
        expect(calls.map((c) => c.functionName)).toEqual(["resolveProcess"]);
    });

    it("refuses a wallet that is not the rootBuyer, and writes nothing", async () => {
        const { wallet: sellerWallet, calls } = recordingWallet(SELLER);
        await expect(resolveProcess(sellerWallet, CORE, PROCESS, commitments))
            .rejects.toThrow(`wallet account ${SELLER} is not the rootBuyer ${BUYER}`);
        expect(calls).toHaveLength(0);
    });

    it("refuses a wallet with no account, and writes nothing", async () => {
        const { wallet: noAccount, calls } = recordingWallet(undefined);
        await expect(resolveProcess(noAccount, CORE, PROCESS, commitments))
            .rejects.toThrow(/wallet account \(none\) is not the rootBuyer/);
        expect(calls).toHaveLength(0);
    });
});

describe("attestAsBuyer — the buyer's AttestationCoordinator write", () => {
    it("writes attestAsBuyer(target, clauseId, stage, clauseDataHash, proof, contentRef) to the coordinator", async () => {
        const { wallet: buyerWallet, calls } = recordingWallet(BUYER);
        const target = orderToCommitment(mkOrder());
        const clauseDataHash = `0x${"cd".repeat(32)}` as Hex;
        const contentRef = `0x${"ce".repeat(32)}` as Hex;
        const proof = [`0x${"01".repeat(32)}` as Hex];
        const result = await attestAsBuyer(buyerWallet, COORDINATOR, target, CLAUSE_ID, 2, clauseDataHash, proof, contentRef);
        expect(result).toEqual({ hash: TX });
        expect(calls).toHaveLength(1);
        expect(calls[0].address).toBe(COORDINATOR);
        expect(calls[0].abi).toBe(ATTESTATION_COORDINATOR_ABI);
        expect(calls[0].functionName).toBe("attestAsBuyer");
        expect(calls[0].args).toEqual([target, CLAUSE_ID, 2, clauseDataHash, proof, contentRef]);
    });
});

describe("executeAction — the success paths reach the writes", () => {
    it("resolve-process restores a root's signed processId 0 before writing resolveProcess", async () => {
        // The proposer reconstructs commitments from events, which carry the DERIVED id.
        const { asEvent, processId: derived } = rootUnder(CORE, root);
        const { wallet: buyerWallet, calls } = recordingWallet(BUYER);
        await executeAction(buyerWallet, chainPub, addresses, resolveAction(derived, [asEvent]));
        expect(calls).toHaveLength(1);
        expect(calls[0].functionName).toBe("resolveProcess");
        expect(calls[0].args).toEqual([derived, [root]]);
    });

    it("initiate-process sends the commit with the order fee, in one Multicall3 transaction", async () => {
        const { wallet: buyerWallet, calls } = recordingWallet(BUYER);
        expect(await executeAction(buyerWallet, feePub, feeAddresses, initiate, { commitment: root, buyerSig: BUYER_SIG, sellerSig: SELLER_SIG }))
            .toEqual({ sent: "transaction", hash: TX });
        expect(calls).toHaveLength(1);
        expect(calls[0].address).toBe(MULTICALL3_ADDRESS);
        expect(calls[0].functionName).toBe("aggregate3Value");
        const bundle = bundleOf(calls[0]);
        // The designer read from the list of keys, the record's DAO, this
        // release's founder, then the commit.
        expect(bundle.map((c) => c.target)).toEqual([DESIGNER, DAO, founderOf(CHAIN_ID), CORE]);
        expect(bundle.slice(0, 3).reduce((sum, c) => sum + c.value, 0n)).toBe(orderFee(true, 10n ** 9n));
        expect(bundle[3].callData).toBe(encodeFunctionData({ abi: CORE_ABI, functionName: "commit", args: [root, BUYER_SIG, SELLER_SIG] }));
    });

    it("initiate-process sends nothing where the record names no DAO: no commit leaves without its fee", async () => {
        const { wallet: buyerWallet, calls } = recordingWallet(BUYER);
        await expect(executeAction(buyerWallet, feePub, addresses, initiate, { commitment: root, buyerSig: BUYER_SIG, sellerSig: SELLER_SIG }))
            .rejects.toThrow(/names no DAO treasury/);
        expect(calls).toHaveLength(0);
    });

    it("attest-as-buyer writes attestAsBuyer to the configured coordinator", async () => {
        const target = orderToCommitment(mkOrder());
        const attestation = attestationOf(target);
        const { wallet: buyerWallet, calls } = recordingWallet(BUYER);
        expect(await executeAction(buyerWallet, pub, { core: CORE, attestationCoordinator: COORDINATOR }, attestAction("attest-as-buyer", PROCESS, BUYER), { attestation }))
            .toEqual({ sent: "transaction", hash: TX });
        expect(calls).toHaveLength(1);
        expect(calls[0].address).toBe(COORDINATOR);
        expect(calls[0].functionName).toBe("attestAsBuyer");
        expect(calls[0].args).toEqual([target, CLAUSE_ID, 1, attestation.clauseDataHash, [], attestation.contentRef]);
    });
});

describe("prepareAttestationContent — the headless attestation preflight", () => {
    // A clause family no Figaro surface names: the preflight reads the spec it is given.
    const spec = parsedSpec({
        clauseId: "acme-dock-log",
        version: 1,
        title: "Dock log",
        description: "Third-party clause family invented for this test.",
        fields: [{ name: "bay", type: "integer", required: true, min: 1, max: 40 }],
        stages: { 2: [{ name: "checkpoint", type: "string", required: true, minLength: 1, maxLength: 64 }] },
    });

    it("encodes valid content canonically and fingerprints it with keccak256", () => {
        const { content, contentRef } = prepareAttestationContent(spec, { bay: 7 });
        expect(content).toBe(encodeContentFromSpec(spec, { bay: 7 }));
        expect(contentRef).toBe(keccak256(content));
    });

    it("validates and encodes against the stage's field set when a stage is given", () => {
        const { content, contentRef } = prepareAttestationContent(spec, { checkpoint: "gate-3" }, { stage: 2 });
        expect(content).toBe(encodeContentFromSpec(spec, { checkpoint: "gate-3" }, { stage: 2 }));
        expect(contentRef).toBe(keccak256(content));
        // The stage's shape is not the base shape: the base fields are not asked for.
        expect(() => prepareAttestationContent(spec, { checkpoint: "gate-3" })).toThrow(/bay/);
    });

    it("throws naming the failing path rather than encode invalid content", () => {
        expect(() => prepareAttestationContent(spec, { bay: 99 })).toThrow(/bay/);
        expect(() => prepareAttestationContent(spec, {}, { stage: 2 })).toThrow(/checkpoint/);
    });
});

describe("the agent's writes — the edges of each check", () => {
    const second = orderToCommitment(mkOrder({ salt: 8n, runningTotal: 300n }));
    const third = orderToCommitment(mkOrder({ salt: 9n, runningTotal: 100n }));

    it("resolveProcess writes a call with no commitments as it is, and reads no buyer from it", async () => {
        const { wallet: buyerWallet, calls } = recordingWallet(BUYER);
        await resolveProcess(buyerWallet, CORE, PROCESS, []);
        expect(calls.map((c) => c.args)).toEqual([[PROCESS, []]]);
    });

    it("resolveProcess refuses a wallet whose address sorts before the buyer's", async () => {
        const { wallet: other, calls } = recordingWallet(LOW_ADDRESS);
        await expect(resolveProcess(other, CORE, PROCESS, [second])).rejects.toThrow(`wallet account ${LOW_ADDRESS} is not the rootBuyer ${BUYER}`);
        expect(calls).toHaveLength(0);
    });

    it("a resolve takes the caller's commitments before the action's own", async () => {
        const { wallet: buyerWallet, calls } = recordingWallet(BUYER);
        const result = await executeAction(buyerWallet, chainPub, addresses, resolveAction(PROCESS, [third]), { commitments: [second] });
        expect(result).toEqual({ sent: "transaction", hash: TX });
        expect(calls.map((c) => c.args)).toEqual([[PROCESS, [second]]]);
    });

    it("an initiation refuses, in the same words, a missing commitment, a missing buyer signature and a missing seller signature", async () => {
        const words = "initiate-process: requires a signed commitment plus BOTH buyer and seller signatures. " +
            "Originating a process is a two-party handshake — gather the counterparty signature via a coordination channel and pass " +
            "{ commitment, buyerSig, sellerSig }. The SDK will not fabricate a signature.";
        const { wallet: buyerWallet, calls } = recordingWallet(BUYER);
        for (const inputs of [
            undefined,
            { buyerSig: BUYER_SIG, sellerSig: SELLER_SIG },
            { commitment: root, sellerSig: SELLER_SIG },
            { commitment: root, buyerSig: BUYER_SIG },
        ]) {
            const refused = await executeAction(buyerWallet, pub, addresses, initiate, inputs).catch((e: Error) => e.message);
            expect(refused).toBe(words);
        }
        expect(calls).toHaveLength(0);
    });

    it("on the batch path, a relay with no verifier address or no account to sign with is refused by name", async () => {
        const relay = { submitResolve: async () => ({ id: 1 }) } as never;
        const { wallet: buyerWallet } = recordingWallet(BUYER);
        const noVerifier = await executeAction(buyerWallet, chainPub, addresses, resolveAction(PROCESS, [second], { path: "batch" }), {}, { relay }).catch((e: Error) => e.message);
        expect(noVerifier).toBe(
            `resolve-process: process ${PROCESS} is on the batch path, and its operations are ` +
            "signed under the batch verifier's domain: addresses.batchVerifier is not configured.",
        );
        const { wallet: noAccount } = recordingWallet(undefined);
        const unsigned = await executeAction(noAccount, pub, { core: CORE, batchVerifier: VERIFIER }, resolveAction(PROCESS, [second], { path: "batch" }), {}, { relay }).catch((e: Error) => e.message);
        expect(unsigned).toBe("resolve-process: the wallet client has no account to sign with.");
    });

    it("on the batch path, the resolve signs the largest running total wherever it stands, over the caller's commitments", async () => {
        const { wallet: signer, signed } = recordingWallet(BUYER);
        const submitted: unknown[][] = [];
        const relay = { submitResolve: async (...args: unknown[]) => { submitted.push(args); return { id: 3 }; } } as never;
        const result = await executeAction(
            signer, chainPub, { core: CORE, batchVerifier: VERIFIER }, resolveAction(PROCESS, [third], { path: "batch" }), { commitments: [second, third] }, { relay },
        );
        expect(result).toEqual({ sent: "relay", operationId: 3 });
        expect(signed.map((r) => r.message.runningTotal)).toEqual([300n]);
        expect(submitted).toEqual([[PROCESS, 300n, [second, third], SIG]]);
    });
});
