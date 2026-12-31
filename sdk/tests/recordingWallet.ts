/**
 * What the tests of `executeAction` and of the writes under it stand in for:
 * a wallet that records what the SDK sends or signs, a public client that
 * answers the chain id alone, and the actions and attestation inputs a
 * proposer and a party hand over. No chain: nothing is sent.
 */
import { encodeFunctionData, type Abi, type PublicClient, type WalletClient } from "viem";
import type { AttestAction, ResolveProcessAction } from "../src/agent/proposer.js";
import { computeCommitmentProcessId } from "../src/commitments.js";
import type { Address, Commitment, Hex } from "../src/types.js";
import { word } from "./hex.js";
import { BUYER, CHAIN_ID } from "./parties.js";

/** The hash the wallet answers every write with. */
export const TX = `0x${"11".repeat(32)}` as Hex;
/** The signature the wallet answers every typed-data request with. */
export const SIG = `0x${"ab".repeat(64)}1b` as Hex;

/** One `writeContract` request as the SDK sends it. */
export interface WriteRequest {
    chain: unknown;
    account: unknown;
    address: Address;
    abi: Abi;
    functionName: string;
    args: readonly unknown[];
    /** The calldata the request encodes to under its own ABI. */
    data: Hex;
}

/** One `signTypedData` request as the SDK sends it. */
export interface SignRequest {
    domain: unknown;
    primaryType: string;
    message: Record<string, unknown>;
}

/** A wallet that records every write and every typed-data signature. `address`
 *  is its account's, and undefined for a wallet with no account. Each write is
 *  ABI-encoded as a node would encode it, so an argument the function's ABI
 *  refuses (a short bytes32, a missing field of a tuple) throws here as it
 *  would in a real `writeContract`. */
export function recordingWallet(address: Address | undefined): { wallet: WalletClient; calls: WriteRequest[]; signed: SignRequest[] } {
    const calls: WriteRequest[] = [];
    const signed: SignRequest[] = [];
    const wallet = {
        chain: null,
        account: address && { address },
        signTypedData: async (req: SignRequest) => {
            signed.push(req);
            return SIG;
        },
        writeContract: async (req: Omit<WriteRequest, "data">) => {
            const data = encodeFunctionData({ abi: req.abi, functionName: req.functionName, args: req.args });
            calls.push({ ...req, data });
            return TX;
        },
    } as unknown as WalletClient;
    return { wallet, calls, signed };
}

/** A public client that answers only the chain id. */
export const chainPub = { getChainId: async () => CHAIN_ID } as unknown as PublicClient;

/** The buyer's resolve of `processId` over `commitments`; `over` adds what a
 *  test looks at, the path among them. */
export const resolveAction = (processId: Hex, commitments: Commitment[], over: Partial<ResolveProcessAction> = {}): ResolveProcessAction => ({
    type: "resolve-process", description: "", processId, caller: BUYER, commitments, settlements: [], totalBuyerPayout: 0n, totalSellerPayout: 0n, ...over,
});

/** `attester`'s attestation in `processId`. */
export const attestAction = (type: AttestAction["type"], processId: Hex, attester: Address, over: Partial<AttestAction> = {}): AttestAction =>
    ({ type, description: "", processId, attester, orderHashes: [], ...over });

/** A clause id the coordinator's ABI accepts: 32 bytes. */
export const CLAUSE_ID = word(0xdd);

/** What a party attests about `target`: stage 1 of `CLAUSE_ID`, unless `over` says otherwise. */
export const attestationOf = (target: Commitment, over: { stage?: number; proof?: Hex[] } = {}) =>
    ({ target, clauseId: CLAUSE_ID, stage: 1, clauseDataHash: word(0xcd), proof: [] as Hex[], contentRef: word(0xce), ...over });

/** A root as its parties signed it, its process id under `contract` (the
 *  commitment's digest there), and the commitment as the event carries it. */
export function rootUnder(contract: Address, signed: Commitment): { signed: Commitment; asEvent: Commitment; processId: Hex } {
    const processId = computeCommitmentProcessId(signed, CHAIN_ID, contract);
    return { signed, asEvent: { ...signed, processId }, processId };
}
