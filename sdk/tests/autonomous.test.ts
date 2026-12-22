import { describe, it, expect } from "vitest";
import { encodeFunctionData, keccak256, type Abi, type WalletClient, type PublicClient } from "viem";
import { executeAction, commit, resolveProcess, attestAsBuyer, prepareAttestationContent } from "../src/agent/autonomous.js";
import { CORE_ABI, ATTESTATION_COORDINATOR_ABI } from "../src/abis.js";
import { MULTICALL3_ADDRESS, founderOf, orderFee } from "../src/orderFee.js";
import { parseClauseSpec, encodeContentFromSpec } from "../src/clauses/index.js";
import { orderToCommitment, restoreSignedProcessId, computeCommitmentProcessId, ZERO_PROCESS_ID } from "../src/commitments.js";
import { OrderState } from "../src/types.js";
import type { Order, Commitment, FigaroAddresses, Address, Hex } from "../src/types.js";
import type { InitiateProcessAction, ResolveProcessAction, AttestAction } from "../src/agent/proposer.js";

const CORE = "0x000000000000000000000000000000000000c0de" as Address;
const BUYER = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" as Address;
const SELLER = "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" as Address;
const TOKEN = "0xcccccccccccccccccccccccccccccccccccccccc" as Address;
const AGREEMENT = "0x00000000000000000000000000000000000000000000000000000000000a9ee1" as Hex;
const CHAIN = 31337;
const PROCESS = "0x0000000000000000000000000000000000000000000000000000000000000009" as Hex;

const addresses: FigaroAddresses = { core: CORE };
// executeAction throws BEFORE touching either client on every input-missing path.
const wallet = {} as unknown as WalletClient;
const pub = {} as unknown as PublicClient;
const COORDINATOR = "0x000000000000000000000000000000000000a77e" as Address;
const TX = `0x${"11".repeat(32)}` as Hex;

const DAO = "0x00000000000000000000000000000000000da0da" as Address;
const KEYS = "0x00000000000000000000000000000000000004e5" as Address;
const DESIGNER = "0x000000000000000000000000000000000000d351" as Address;
/** The local chain, where this release states a founder, with every read an
 *  order fee's plan makes: the designer of record, a base fee, Multicall3's
 *  code and a simulation in which every call succeeds. */
const feePub = {
    getChainId: async () => 31337,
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

/** One `writeContract` request as the SDK sends it. */
interface WriteRequest {
    chain: unknown;
    account: unknown;
    address: Address;
    abi: Abi;
    functionName: string;
    args: readonly unknown[];
    /** The calldata the request encodes to under its own ABI. */
    data: Hex;
}

/** A wallet that records every write and answers with `TX`; `account` is
 *  what the SDK reads as `walletClient.account`. Each write is ABI-encoded
 *  as a node would encode it, so an argument the function's ABI refuses (a
 *  short bytes32, a missing field of a tuple) throws here as it would in a
 *  real `writeContract`. */
function recordingWallet(account: { address: Address } | undefined): { wallet: WalletClient; calls: WriteRequest[] } {
    const calls: WriteRequest[] = [];
    const wallet = {
        chain: null,
        account,
        writeContract: async (req: Omit<WriteRequest, "data">) => {
            const data = encodeFunctionData({ abi: req.abi, functionName: req.functionName, args: req.args });
            calls.push({ ...req, data });
            return TX;
        },
    } as unknown as WalletClient;
    return { wallet, calls };
}

/** A clause id the coordinator's ABI accepts: 32 bytes. */
const CLAUSE_ID = `0x${"dd".repeat(32)}` as Hex;

function mkOrder(overrides: Partial<Order> = {}): Order {
    return {
        orderHash: "0x0000000000000000000000000000000000000000000000000000000000000001" as Hex,
        processId: "0x0000000000000000000000000000000000000000000000000000000000000009" as Hex,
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
        const root: Commitment = orderToCommitment(mkOrder({ processId: ZERO_PROCESS_ID }));
        const derived = computeCommitmentProcessId(root, CHAIN, CORE);
        expect(derived).not.toBe(ZERO_PROCESS_ID);
        // The event/order would carry the derived id — restore should undo it.
        const asEvent: Commitment = { ...root, processId: derived };
        expect(restoreSignedProcessId(asEvent, CHAIN, CORE).processId).toBe(ZERO_PROCESS_ID);
    });

    it("leaves a genuine sub-order (processId != its as-root digest) unchanged", () => {
        const sub: Commitment = orderToCommitment(mkOrder({
            processId: "0x1111111111111111111111111111111111111111111111111111111111111111" as Hex,
        }));
        expect(restoreSignedProcessId(sub, CHAIN, CORE).processId).toBe(sub.processId);
    });
});

describe("executeAction — honest input gates (never fabricate)", () => {
    it("throws on resolve-process with no commitments", async () => {
        const action: ResolveProcessAction = { type: "resolve-process", description: "", processId: PROCESS, caller: BUYER, commitments: [], settlements: [], totalBuyerPayout: 0n, totalSellerPayout: 0n };
        await expect(executeAction(wallet, pub, addresses, action)).rejects.toThrow(/no commitments/i);
    });

    it("throws on initiate-process without a counterparty signature", async () => {
        const action: InitiateProcessAction = { type: "initiate-process", description: "", processId: ZERO_PROCESS_ID, buyer: BUYER, processDesignHash: `0x${"ab".repeat(32)}` as Hex, contentURI: "ipfs://x", registeredBy: SELLER };
        await expect(executeAction(wallet, pub, addresses, action)).rejects.toThrow(/two-party handshake|counterparty/i);
    });

    it("throws on attest-as-seller without the merkle payload", async () => {
        const action: AttestAction = { type: "attest-as-seller", description: "", processId: PROCESS, attester: SELLER, orderHashes: [] };
        await expect(executeAction(wallet, pub, addresses, action)).rejects.toThrow(/inputs\.attestation/i);
    });

    it("files attest-as-seller against the target order alone, the seller's own order", async () => {
        const action: AttestAction = { type: "attest-as-seller", description: "", processId: PROCESS, attester: SELLER, orderHashes: [] };
        const target = orderToCommitment(mkOrder());
        const attestation = { target, clauseId: CLAUSE_ID, stage: 1, clauseDataHash: `0x${"00".repeat(32)}` as Hex, proof: [], contentRef: `0x${"00".repeat(32)}` as Hex };
        const { wallet: sellerWallet, calls } = recordingWallet({ address: SELLER });
        const withCoordinator: FigaroAddresses = { core: CORE, attestationCoordinator: COORDINATOR };
        await executeAction(sellerWallet, pub, withCoordinator, action, { attestation });
        expect(calls).toHaveLength(1);
        expect(calls[0].functionName).toBe("attestAsSeller");
        expect(calls[0].args).toEqual([target, CLAUSE_ID, 1, attestation.clauseDataHash, [], attestation.contentRef]);
    });

    it("throws on attest when the coordinator address is unconfigured", async () => {
        const action: AttestAction = { type: "attest-as-buyer", description: "", processId: PROCESS, attester: BUYER, orderHashes: [] };
        const attestation = { target: orderToCommitment(mkOrder()), clauseId: CLAUSE_ID, stage: 1, clauseDataHash: `0x${"00".repeat(32)}` as Hex, proof: [], contentRef: `0x${"00".repeat(32)}` as Hex };
        await expect(executeAction(wallet, pub, addresses, action, { attestation })).rejects.toThrow(/attestationCoordinator/i);
    });
});

const BUYER_SIG = `0x${"b1".repeat(65)}` as Hex;
const SELLER_SIG = `0x${"5e".repeat(65)}` as Hex;

/** The resolve-cap reads `assertOrderFitsResolveCap` makes for a sub-order:
 *  the chain's gas limit and FigaroCore's `processes(id)` tuple, whose last
 *  word is the live process's active order count. */
function capReader(activeOrderCount: bigint): PublicClient {
    return {
        getBlock: async () => ({ gasLimit: 30_000_000n }),
        readContract: async () => [BUYER, TOKEN, 0n, activeOrderCount],
    } as unknown as PublicClient;
}

describe("commit — the SDK's FigaroCore.commit write", () => {
    it("writes commit(commitment, buyerSig, sellerSig) to FigaroCore and returns the hash", async () => {
        const { wallet: buyerWallet, calls } = recordingWallet({ address: BUYER });
        const root = orderToCommitment(mkOrder({ processId: ZERO_PROCESS_ID }));
        // A root (processId 0) opens a new process: the cap check reads nothing.
        const result = await commit(buyerWallet, pub, CORE, root, BUYER_SIG, SELLER_SIG);
        expect(result).toEqual({ hash: TX });
        expect(calls).toHaveLength(1);
        expect(calls[0].address).toBe(CORE);
        expect(calls[0].abi).toBe(CORE_ABI);
        expect(calls[0].functionName).toBe("commit");
        expect(calls[0].args).toEqual([root, BUYER_SIG, SELLER_SIG]);
    });

    it("writes a sub-order into a process below the resolve ceiling", async () => {
        const { wallet: buyerWallet, calls } = recordingWallet({ address: BUYER });
        const sub = orderToCommitment(mkOrder());
        await commit(buyerWallet, capReader(10n), CORE, sub, BUYER_SIG, SELLER_SIG);
        expect(calls.map((c) => c.functionName)).toEqual(["commit"]);
        expect(calls[0].args).toEqual([sub, BUYER_SIG, SELLER_SIG]);
    });

    it("refuses, and writes nothing, a sub-order that would leave the process unresolvable", async () => {
        const { wallet: buyerWallet, calls } = recordingWallet({ address: BUYER });
        const sub = orderToCommitment(mkOrder());
        await expect(commit(buyerWallet, capReader(221n), CORE, sub, BUYER_SIG, SELLER_SIG))
            .rejects.toThrow(/permanently unresolvable/);
        expect(calls).toHaveLength(0);
    });
});

describe("resolveProcess — the buyer-only FigaroCore.resolveProcess write", () => {
    const commitments = [orderToCommitment(mkOrder())];

    it("writes resolveProcess(processId, commitments) to FigaroCore from the rootBuyer", async () => {
        const { wallet: buyerWallet, calls } = recordingWallet({ address: BUYER });
        const result = await resolveProcess(buyerWallet, CORE, PROCESS, commitments);
        expect(result).toEqual({ hash: TX });
        expect(calls).toHaveLength(1);
        expect(calls[0].address).toBe(CORE);
        expect(calls[0].abi).toBe(CORE_ABI);
        expect(calls[0].functionName).toBe("resolveProcess");
        expect(calls[0].args).toEqual([PROCESS, commitments]);
    });

    it("matches the rootBuyer whatever the address's letter case", async () => {
        const checksummed = "0xAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA" as Address;
        const { wallet: buyerWallet, calls } = recordingWallet({ address: checksummed });
        await resolveProcess(buyerWallet, CORE, PROCESS, commitments);
        expect(calls.map((c) => c.functionName)).toEqual(["resolveProcess"]);
    });

    it("refuses a wallet that is not the rootBuyer, and writes nothing", async () => {
        const { wallet: sellerWallet, calls } = recordingWallet({ address: SELLER });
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
        const { wallet: buyerWallet, calls } = recordingWallet({ address: BUYER });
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
        const root = orderToCommitment(mkOrder({ processId: ZERO_PROCESS_ID }));
        const derived = computeCommitmentProcessId(root, CHAIN, CORE);
        // The proposer reconstructs commitments from events, which carry the DERIVED id.
        const asEvent: Commitment = { ...root, processId: derived };
        const action: ResolveProcessAction = { type: "resolve-process", description: "", processId: derived, caller: BUYER, commitments: [asEvent], settlements: [], totalBuyerPayout: 0n, totalSellerPayout: 0n };
        const { wallet: buyerWallet, calls } = recordingWallet({ address: BUYER });
        const chainPub = { getChainId: async () => CHAIN } as unknown as PublicClient;
        await executeAction(buyerWallet, chainPub, addresses, action);
        expect(calls).toHaveLength(1);
        expect(calls[0].functionName).toBe("resolveProcess");
        expect(calls[0].args).toEqual([derived, [root]]);
    });

    it("initiate-process sends the commit with the order fee, in one Multicall3 transaction", async () => {
        const design = `0x${"ab".repeat(32)}` as Hex;
        const action: InitiateProcessAction = { type: "initiate-process", description: "", processId: ZERO_PROCESS_ID, buyer: BUYER, processDesignHash: design, contentURI: "ipfs://x", registeredBy: SELLER };
        const root = orderToCommitment(mkOrder({ processId: ZERO_PROCESS_ID }));
        const { wallet: buyerWallet, calls } = recordingWallet({ address: BUYER });
        await executeAction(buyerWallet, feePub, feeAddresses, action, { commitment: root, buyerSig: BUYER_SIG, sellerSig: SELLER_SIG });
        expect(calls).toHaveLength(1);
        expect(calls[0].address).toBe(MULTICALL3_ADDRESS);
        expect(calls[0].functionName).toBe("aggregate3Value");
        const bundle = bundleOf(calls[0]);
        // The designer read from the list of keys, the record's DAO, this
        // release's founder, then the commit.
        expect(bundle.map((c) => c.target)).toEqual([DESIGNER, DAO, founderOf(31337), CORE]);
        expect(bundle.slice(0, 3).reduce((sum, c) => sum + c.value, 0n)).toBe(orderFee(true, 10n ** 9n));
        expect(bundle[3].callData).toBe(encodeFunctionData({ abi: CORE_ABI, functionName: "commit", args: [root, BUYER_SIG, SELLER_SIG] }));
    });

    it("initiate-process sends nothing where the record names no DAO: no commit leaves without its fee", async () => {
        const action: InitiateProcessAction = { type: "initiate-process", description: "", processId: ZERO_PROCESS_ID, buyer: BUYER, processDesignHash: `0x${"ab".repeat(32)}` as Hex, contentURI: "ipfs://x", registeredBy: SELLER };
        const root = orderToCommitment(mkOrder({ processId: ZERO_PROCESS_ID }));
        const { wallet: buyerWallet, calls } = recordingWallet({ address: BUYER });
        await expect(executeAction(buyerWallet, feePub, addresses, action, { commitment: root, buyerSig: BUYER_SIG, sellerSig: SELLER_SIG }))
            .rejects.toThrow(/names no DAO treasury/);
        expect(calls).toHaveLength(0);
    });

    it("attest-as-buyer writes attestAsBuyer to the configured coordinator", async () => {
        const action: AttestAction = { type: "attest-as-buyer", description: "", processId: PROCESS, attester: BUYER, orderHashes: [] };
        const target = orderToCommitment(mkOrder());
        const attestation = { target, clauseId: CLAUSE_ID, stage: 1, clauseDataHash: `0x${"cd".repeat(32)}` as Hex, proof: [], contentRef: `0x${"ce".repeat(32)}` as Hex };
        const { wallet: buyerWallet, calls } = recordingWallet({ address: BUYER });
        await executeAction(buyerWallet, pub, { core: CORE, attestationCoordinator: COORDINATOR }, action, { attestation });
        expect(calls).toHaveLength(1);
        expect(calls[0].address).toBe(COORDINATOR);
        expect(calls[0].functionName).toBe("attestAsBuyer");
        expect(calls[0].args).toEqual([target, CLAUSE_ID, 1, attestation.clauseDataHash, [], attestation.contentRef]);
    });
});

describe("prepareAttestationContent — the headless attestation preflight", () => {
    // A clause family no Figaro surface names: the preflight reads the spec it is given.
    const parsed = parseClauseSpec({
        clauseId: "acme-dock-log",
        version: 1,
        title: "Dock log",
        description: "Third-party clause family invented for this test.",
        fields: [{ name: "bay", type: "integer", required: true, min: 1, max: 40 }],
        stages: { 2: [{ name: "checkpoint", type: "string", required: true, minLength: 1, maxLength: 64 }] },
    });
    if (!parsed.ok) throw new Error("test spec failed to parse");
    const spec = parsed.spec;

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
    const VERIFIER = "0x000000000000000000000000000000000000ba7c" as Address;
    const resolveAction = (commitments: Commitment[], path?: "batch"): ResolveProcessAction => ({
        type: "resolve-process", description: "", processId: PROCESS, caller: BUYER, commitments, settlements: [],
        totalBuyerPayout: 0n, totalSellerPayout: 0n, ...(path ? { path } : {}),
    });
    const initiate: InitiateProcessAction = { type: "initiate-process", description: "", processId: ZERO_PROCESS_ID, buyer: BUYER, processDesignHash: `0x${"ab".repeat(32)}` as Hex, contentURI: "ipfs://x", registeredBy: SELLER };
    const chainPub = { getChainId: async () => CHAIN } as unknown as PublicClient;
    const second = orderToCommitment(mkOrder({ salt: 8n, runningTotal: 300n }));
    const third = orderToCommitment(mkOrder({ salt: 9n, runningTotal: 100n }));

    it("resolveProcess writes a call with no commitments as it is, and reads no buyer from it", async () => {
        const { wallet: buyerWallet, calls } = recordingWallet({ address: BUYER });
        await resolveProcess(buyerWallet, CORE, PROCESS, []);
        expect(calls.map((c) => c.args)).toEqual([[PROCESS, []]]);
    });

    it("resolveProcess refuses a wallet whose address sorts before the buyer's", async () => {
        const low = "0x0000000000000000000000000000000000000001" as Address;
        const { wallet: other, calls } = recordingWallet({ address: low });
        await expect(resolveProcess(other, CORE, PROCESS, [second])).rejects.toThrow(`wallet account ${low} is not the rootBuyer ${BUYER}`);
        expect(calls).toHaveLength(0);
    });

    it("a resolve takes the caller's commitments before the action's own", async () => {
        const { wallet: buyerWallet, calls } = recordingWallet({ address: BUYER });
        const result = await executeAction(buyerWallet, chainPub, addresses, resolveAction([third]), { commitments: [second] });
        expect(result).toEqual({ sent: "transaction", hash: TX });
        expect(calls.map((c) => c.args)).toEqual([[PROCESS, [second]]]);
    });

    it("an initiation refuses, in the same words, a missing commitment, a missing buyer signature and a missing seller signature", async () => {
        const root = orderToCommitment(mkOrder({ processId: ZERO_PROCESS_ID }));
        const words = "initiate-process: requires a signed commitment plus BOTH buyer and seller signatures. " +
            "Originating a process is a two-party handshake — gather the counterparty signature via a coordination channel and pass " +
            "{ commitment, buyerSig, sellerSig }. The SDK will not fabricate a signature.";
        const { wallet: buyerWallet, calls } = recordingWallet({ address: BUYER });
        for (const inputs of [
            { buyerSig: BUYER_SIG, sellerSig: SELLER_SIG },
            { commitment: root, sellerSig: SELLER_SIG },
            { commitment: root, buyerSig: BUYER_SIG },
        ]) {
            const refused = await executeAction(buyerWallet, pub, addresses, initiate, inputs).catch((e: Error) => e.message);
            expect(refused).toBe(words);
        }
        expect(calls).toHaveLength(0);
    });

    it("an initiation and each attestation give back the transaction's hash, and the commit goes through Multicall3 to FigaroCore", async () => {
        const root = orderToCommitment(mkOrder({ processId: ZERO_PROCESS_ID }));
        const { wallet: buyerWallet, calls } = recordingWallet({ address: BUYER });
        const withCoordinator: FigaroAddresses = { ...feeAddresses, attestationCoordinator: COORDINATOR };
        expect(await executeAction(buyerWallet, feePub, withCoordinator, initiate, { commitment: root, buyerSig: BUYER_SIG, sellerSig: SELLER_SIG }))
            .toEqual({ sent: "transaction", hash: TX });
        expect(calls[0].address).toBe(MULTICALL3_ADDRESS);
        expect(bundleOf(calls[0]).at(-1)?.target).toBe(CORE);
        const attestation = { target: orderToCommitment(mkOrder()), clauseId: CLAUSE_ID, stage: 1, clauseDataHash: `0x${"cd".repeat(32)}` as Hex, proof: [], contentRef: `0x${"ce".repeat(32)}` as Hex };
        for (const type of ["attest-as-seller", "attest-as-buyer"] as const) {
            const action: AttestAction = { type, description: "", processId: PROCESS, attester: BUYER, orderHashes: [] };
            expect(await executeAction(buyerWallet, pub, withCoordinator, action, { attestation })).toEqual({ sent: "transaction", hash: TX });
        }
        expect(calls.map((c) => c.functionName)).toEqual(["aggregate3Value", "attestAsSeller", "attestAsBuyer"]);
    });

    it("on the batch path, a relay with no verifier address or no account to sign with is refused by name", async () => {
        const relay = { submitResolve: async () => ({ id: 1 }) } as never;
        const { wallet: buyerWallet } = recordingWallet({ address: BUYER });
        const noVerifier = await executeAction(buyerWallet, chainPub, addresses, resolveAction([second], "batch"), {}, { relay }).catch((e: Error) => e.message);
        expect(noVerifier).toBe(
            `resolve-process: process ${PROCESS} is on the batch path, and its operations are ` +
            "signed under the batch verifier's domain: addresses.batchVerifier is not configured.",
        );
        const { wallet: noAccount } = recordingWallet(undefined);
        const unsigned = await executeAction(noAccount, pub, { core: CORE, batchVerifier: VERIFIER }, resolveAction([second], "batch"), {}, { relay }).catch((e: Error) => e.message);
        expect(unsigned).toBe("resolve-process: the wallet client has no account to sign with.");
    });

    it("on the batch path, the resolve signs the largest running total wherever it stands, over the caller's commitments", async () => {
        const signed: { message: { runningTotal: bigint } }[] = [];
        const signer = {
            account: { address: BUYER },
            signTypedData: async (request: { message: { runningTotal: bigint } }) => { signed.push(request); return BUYER_SIG; },
        } as unknown as WalletClient;
        const submitted: unknown[][] = [];
        const relay = { submitResolve: async (...args: unknown[]) => { submitted.push(args); return { id: 3 }; } } as never;
        const result = await executeAction(
            signer, chainPub, { core: CORE, batchVerifier: VERIFIER }, resolveAction([third], "batch"), { commitments: [second, third] }, { relay },
        );
        expect(result).toEqual({ sent: "relay", operationId: 3 });
        expect(signed.map((r) => r.message.runningTotal)).toEqual([300n]);
        expect(submitted).toEqual([[PROCESS, 300n, [second, third], BUYER_SIG]]);
    });
});
