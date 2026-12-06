/**
 * @figaro-protocol/sdk — swap-funded bond legs (WitnessSwapAndCommitCoordinator)
 *
 * A party who does not hold the process bond currency funds their bond from a
 * token they do hold: the coordinator pulls the input token via a Permit2
 * WITNESS signature, swaps it through an immutable venue, forwards the
 * proceeds to the party's EOA, then calls `FigaroCore.commit` — FigaroCore
 * pulls the bond from the party as always, so the bilateral commitment is
 * untouched and the coordinator is never a counterparty.
 *
 * The witness binds `{router, inputToken, maxInput, keccak256(swapData),
 * commitmentHash, role}` into the digest the party signs, so a relayer cannot
 * substitute the swap route, and no one can spend the leg on another
 * commitment naming the party, or in the other party's place.
 * This module is the off-chain half of that convention: the funding-leg wire
 * type and the EIP-712 typed data whose hash equals the digest Permit2
 * verifies (`swapWitness` on the coordinator recomputes the same witness
 * on-chain; the mainnet-fork Foundry suite proves the convention against the
 * canonical Permit2 deployment).
 */
import { getAddress, keccak256, type PublicClient, type TypedDataDomain } from "viem";
import { WITNESS_SWAP_AND_COMMIT_COORDINATOR_ABI } from "./abis.js";
import { hashCommitmentStruct } from "./commitments.js";
import type { Commitment, Hex } from "./types.js";

/** One funding leg of `swapAndCommit` — mirrors the coordinator's
 *  `SwapFunding` struct. `enabled = false` skips the leg (the party
 *  self-funds the bond currency, exactly as in the plain FigaroCore flow). */
export interface SwapFundingLeg {
    enabled: boolean;
    inputToken: Hex;
    maxInput: bigint;
    permitNonce: bigint;
    permitDeadline: bigint;
    permitSignature: Hex;
    swapData: Hex;
}

/** The disabled leg — all fields inert; the coordinator never reads them. */
export const DISABLED_SWAP_FUNDING_LEG: SwapFundingLeg = {
    enabled: false,
    inputToken: "0x0000000000000000000000000000000000000000",
    maxInput: 0n,
    permitNonce: 0n,
    permitDeadline: 0n,
    permitSignature: "0x",
    swapData: "0x",
};

/** The funding leg's bigint field names — one list shared by the payload
 *  serializer/deserializer so the wire format has a single definition. */
export const SWAP_FUNDING_BIGINT_FIELDS = ["maxInput", "permitNonce", "permitDeadline"] as const;

/** EIP-712 types for Permit2's `PermitWitnessTransferFrom` carrying the
 *  coordinator's `SwapWitness`. Field order matches Permit2's stub exactly
 *  (witness member last); EIP-712's alphabetical sub-type ordering reproduces
 *  the coordinator's `WITNESS_TYPE_STRING` (SwapWitness before
 *  TokenPermissions). */
export const SWAP_WITNESS_PERMIT_TYPES = {
    PermitWitnessTransferFrom: [
        { name: "permitted", type: "TokenPermissions" },
        { name: "spender", type: "address" },
        { name: "nonce", type: "uint256" },
        { name: "deadline", type: "uint256" },
        { name: "witness", type: "SwapWitness" },
    ],
    SwapWitness: [
        { name: "router", type: "address" },
        { name: "inputToken", type: "address" },
        { name: "maxInput", type: "uint256" },
        { name: "swapDataHash", type: "bytes32" },
        { name: "commitmentHash", type: "bytes32" },
        { name: "role", type: "uint8" },
    ],
    TokenPermissions: [
        { name: "token", type: "address" },
        { name: "amount", type: "uint256" },
    ],
} as const;

/** The role a leg funds, as the coordinator's witness encodes it
 *  (the coordinator's internal `BUYER_ROLE` / `SELLER_ROLE`). */
export const SWAP_WITNESS_ROLE = { buyer: 0, seller: 1 } as const;

export interface SwapWitnessTypedDataArgs {
    /** Chain the Permit2 deployment lives on. */
    chainId: number;
    /** The Permit2 contract verifying the signature (canonical on mainnet,
     *  the witness-verifying mock on devnet). */
    permit2: Hex;
    /** The coordinator — Permit2's `spender` (it performs the pull). */
    coordinator: Hex;
    /** The coordinator's immutable swap venue. */
    router: Hex;
    inputToken: Hex;
    maxInput: bigint;
    /** Unordered Permit2 nonce — any never-used uint256 for this owner. */
    nonce: bigint;
    deadline: bigint;
    /** The exact swap calldata the venue will receive — route-bound. */
    swapData: Hex;
    /** The one commitment this leg funds; its EIP-712 struct hash is bound. */
    commitment: Commitment;
    /** The party's place in that commitment; the leg funds that bond only. */
    role: keyof typeof SWAP_WITNESS_ROLE;
}

/** Build the EIP-712 typed data a party signs to authorize one swap-funded
 *  bond leg. Pass directly to `signTypedData`; `hashTypedData` of this value
 *  equals the digest Permit2 recomputes on-chain. Permit2's domain carries no
 *  `version` field — do not add one. */
export function buildSwapWitnessTypedData(args: SwapWitnessTypedDataArgs) {
    return {
        domain: {
            name: "Permit2",
            chainId: args.chainId,
            verifyingContract: args.permit2,
        } satisfies TypedDataDomain,
        types: SWAP_WITNESS_PERMIT_TYPES,
        primaryType: "PermitWitnessTransferFrom" as const,
        message: {
            permitted: { token: args.inputToken, amount: args.maxInput },
            spender: args.coordinator,
            nonce: args.nonce,
            deadline: args.deadline,
            witness: {
                router: args.router,
                inputToken: args.inputToken,
                maxInput: args.maxInput,
                swapDataHash: keccak256(args.swapData),
                commitmentHash: hashCommitmentStruct(args.commitment),
                role: SWAP_WITNESS_ROLE[args.role],
            },
        },
    } as const;
}

/** The Permit2 and the swap router a swap-and-commit coordinator states. */
export interface SwapCoordinatorContracts {
    /** The Permit2 the coordinator pulls a party's input token through: the
     *  witness signature's `verifyingContract`, and the spender a party
     *  approves. */
    permit2: Hex;
    /** The venue the coordinator hands the input token to: the witness's
     *  `router`. */
    router: Hex;
}

/** Read from the coordinator itself the Permit2 and the router it was created
 *  with. Both are immutable in `WitnessSwapAndCommitCoordinator`, so a tool
 *  that knows the coordinator's address knows the two others by asking it,
 *  and needs no record of them. Throws when either read fails; a caller
 *  offers no swap then, and never stands an address of its own in. */
export async function readSwapCoordinatorContracts(
    client: Pick<PublicClient, "readContract">,
    coordinator: Hex,
): Promise<SwapCoordinatorContracts> {
    const stated = async (functionName: "permit2" | "router") =>
        getAddress(await client.readContract({ address: coordinator, abi: WITNESS_SWAP_AND_COMMIT_COORDINATOR_ABI, functionName })) as Hex;
    const [permit2, router] = await Promise.all([stated("permit2"), stated("router")]);
    return { permit2, router };
}
