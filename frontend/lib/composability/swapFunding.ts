/**
 * lib/composability/swapFunding.ts — build the funding leg of a bond (buyer OR
 * seller), and quote a listed price in the process denomination for the
 * buyer to read.
 *
 * A party holds a token that is not the process denomination; the
 * WitnessSwapAndCommitCoordinator swaps it at commit time (the buyer's leg at
 * commit, the seller's leg at accept — the same atomic call) and FigaroCore
 * pulls the bond as always: the funding leg is the party's own act, never a
 * term of the order and never its denomination. This module quotes the
 * venue, builds the exact swap route, and produces the witness-signed
 * `SwapFundingLeg` that rides the `CommitmentPayload` to whoever broadcasts
 * (`@figaro-protocol/sdk` owns the leg type and the Permit2 witness typed data; the
 * route is bound into the signing party's signature, so the relayer is
 * untrusted by construction).
 *
 * Route building is inherently VENUE-specific and lives behind
 * `lib/composability/swapVenue.ts` (the devnet mock and Uniswap v3 through
 * SwapRouter02 as siblings, the venue DERIVED by probing the router). This
 * module owns what is venue-neutral: the quote → witness → leg choreography.
 */
import { getAddress, parseAbi, type PublicClient } from "viem";
import {
    buildSwapWitnessTypedData,
    generateSalt,
    listedPriceInSmallestUnit,
    readSwapCoordinatorContracts,
    type Commitment,
    type Hex,
    type SwapFundingLeg,
    type SwapWitnessTypedDataArgs,
} from "@figaro-protocol/sdk";
import { namedSwapCoordinator } from "@/lib/composability/swapCoordinatorSetting";
import { getWitnessSwapAndCommitCoordinator } from "@/lib/composability/contracts";
import { hexEqual, isEmptyHex, isValidAddress } from "@/lib/shared/evm";
import { capWithSlippage, detectSwapVenue, type SwapVenue } from "@/lib/composability/swapVenue";

const ERC20_DECIMALS_ABI = parseAbi(["function decimals() view returns (uint8)"]);

/** The swap composition of the page: its coordinator, the one this browser
 *  names or else the deployment record's (`namedSwapCoordinator`), and the
 *  Permit2 and router that coordinator states. */
export interface SwapFundingContracts {
    coordinator: `0x${string}`;
    permit2: `0x${string}`;
    router: `0x${string}`;
}

/** Why a coordinator other than the deployment record's is refused for the
 *  Permit2 it names, or null when it names the deployment record coordinator's own.
 *
 *  The page approves the party's input token to the Permit2 the coordinator
 *  names (`useSwapFunding`), so a contract that names a Permit2 of its own
 *  would receive that approval. The deployment record's coordinator is the page's one
 *  reference for Permit2: a named coordinator is held to the Permit2 that one
 *  states, read from it, and with no deployment record coordinator none is accepted. */
async function permit2Refusal(
    publicClient: Pick<PublicClient, "readContract">,
    coordinator: `0x${string}`,
    permit2: `0x${string}`,
): Promise<string | null> {
    const recorded = getWitnessSwapAndCommitCoordinator();
    if (recorded && hexEqual(recorded, coordinator)) return null;
    if (!recorded) {
        return "The deployment record names no swap coordinator on this chain, so the page has no Permit2 to hold this contract's against, and it approves your token to no Permit2 only this contract names.";
    }
    const reference = (await readSwapCoordinatorContracts(publicClient, recorded)).permit2;
    if (hexEqual(reference, permit2)) return null;
    return `This contract names ${permit2} as its Permit2, not ${reference}, the Permit2 the deployment record's coordinator names. The page would approve your token to the address it names, so it is refused.`;
}

/** Read the swap composition: the coordinator this browser names, else the
 *  one the page's deployment record names (`namedSwapCoordinator`), and the
 *  Permit2 and router read from that coordinator itself
 *  (`readSwapCoordinatorContracts`; both are immutable in
 *  `WitnessSwapAndCommitCoordinator`). A named coordinator must state the
 *  Permit2 the deployment record's coordinator states (`permit2Refusal`). Throws when no
 *  coordinator is named, it does not answer, or its Permit2 is refused: no
 *  swap is offered then, and no stored address stands in for the read. */
export async function readSwapFundingContracts(
    publicClient: Pick<PublicClient, "readContract">,
): Promise<SwapFundingContracts> {
    const coordinator = namedSwapCoordinator();
    if (!coordinator) throw new Error("Swap funding is not available: no swap coordinator is named on this chain.");
    const { permit2, router } = await readSwapCoordinatorContracts(publicClient, coordinator);
    const refusal = await permit2Refusal(publicClient, coordinator, permit2);
    if (refusal) throw new Error(refusal);
    return { coordinator, permit2, router };
}

/** What the check of an address a party would name as its swap coordinator
 *  found: it answers as a coordinator, with the Permit2 and router it states,
 *  or it is refused, with the reason. An answer proves only that the contract
 *  answers; it says nothing of what the contract does. */
export type SwapCoordinatorCheck =
    | { status: "answers"; coordinator: `0x${string}`; permit2: `0x${string}`; router: `0x${string}` }
    | { status: "refused"; reason: string };

/** Check `address` before a party names it as its swap coordinator on the
 *  chain `publicClient` reads: it has code there, it answers `permit2()` and
 *  `router()` (what `readSwapFundingContracts` reads from it), and its Permit2
 *  is the one the deployment record's coordinator states (`permit2Refusal`). A read that
 *  fails refuses, with the reason. */
export async function checkSwapCoordinator(
    publicClient: Pick<PublicClient, "readContract" | "getCode">,
    address: string,
): Promise<SwapCoordinatorCheck> {
    const trimmed = address.trim();
    if (!isValidAddress(trimmed)) return { status: "refused", reason: `Not an address: ${trimmed || "(empty)"}.` };
    const coordinator = getAddress(trimmed);
    let code: `0x${string}` | undefined;
    try {
        code = await publicClient.getCode({ address: coordinator });
    } catch {
        return { status: "refused", reason: "The chain could not be read for this address's code. Try again." };
    }
    if (isEmptyHex(code)) return { status: "refused", reason: "No contract code is at this address on the connected chain." };
    let stated: { permit2: `0x${string}`; router: `0x${string}` };
    try {
        stated = await readSwapCoordinatorContracts(publicClient, coordinator);
    } catch {
        return { status: "refused", reason: "This contract does not answer permit2() and router(), so it does not answer as a swap coordinator." };
    }
    let refusal: string | null;
    try {
        refusal = await permit2Refusal(publicClient, coordinator, stated.permit2);
    } catch {
        return { status: "refused", reason: "The deployment record's coordinator did not answer its Permit2, so this contract's cannot be held against it. Try again." };
    }
    if (refusal) return { status: "refused", reason: refusal };
    return { status: "answers", coordinator, ...stated };
}

/** A listed price stated in the process denomination: the input of the
 *  denomination the venue quotes for exactly the listed amount of the token
 *  the seller lists in. It is a figure the buyer reads and may change; the
 *  amount the parties sign is the buyer's, never this quote's. */
export interface ListedPriceTranslation {
    /** The listed amount, in the listed token's own units. */
    listedAmount: bigint;
    /** The denomination the venue quotes for it, in the denomination's units. */
    amount: bigint;
    /** Where the quote comes from. */
    source: { venue: SwapVenue["kind"]; router: Hex };
}

/** Quote one listed price in the denomination: `listedPrice` is the catalog's
 *  human decimal in `listedToken` (the seller's default), parsed at that
 *  token's own decimals; the venue quotes the `denomination` input that
 *  yields exactly that amount. Null when the router is no venue, the venue
 *  gives no price for the pair, or the listed price is no amount the listed
 *  token carries exactly (`listedPriceInSmallestUnit`). */
export async function translateListedPrice(
    publicClient: PublicClient,
    router: Hex,
    args: { denomination: Hex; listedToken: Hex; listedPrice: string },
): Promise<ListedPriceTranslation | null> {
    const venue = await detectSwapVenue(publicClient, router);
    if (!venue) return null;
    const listedDecimals = Number(await publicClient.readContract({ address: args.listedToken, abi: ERC20_DECIMALS_ABI, functionName: "decimals" }));
    // The listed amount exactly, at the listed token's decimals: a price that
    // token cannot carry has no translation, never a zero or rounded one.
    const listedAmount = listedPriceInSmallestUnit(args.listedPrice, listedDecimals);
    if (listedAmount === null) return null;
    if (listedAmount === 0n) return { listedAmount, amount: 0n, source: { venue: venue.kind, router } };
    const quote = await venue.quote(args.denomination, args.listedToken, listedAmount);
    if (!quote) return null;
    return { listedAmount, amount: quote.amountIn, source: { venue: venue.kind, router } };
}

/** What the funding-token chooser shows before the sign: the venue, its own
 *  margin, and the input it quotes now for exactly `bondAmount` of the
 *  denomination. The sign quotes again (`quoteFundingLeg`); this figure lets
 *  the party see the cap its margin yields and whether its balance covers it.
 *  Null when the router is no venue or the venue gives no price. */
export async function quoteFundingInput(
    publicClient: PublicClient,
    router: Hex,
    args: { inputToken: Hex; currency: Hex; bondAmount: bigint },
): Promise<{ venue: SwapVenue["kind"]; slippageBps: number; quotedInput: bigint } | null> {
    const venue = await detectSwapVenue(publicClient, router);
    const quote = venue && await venue.quote(args.inputToken, args.currency, args.bondAmount);
    if (!venue || !quote) return null;
    return { venue: venue.kind, slippageBps: venue.slippageBps, quotedInput: quote.amountIn };
}

export interface QuoteFundingLegArgs {
    publicClient: PublicClient;
    chainId: number;
    /** The token the party swaps from. */
    inputToken: Hex;
    /** The process denomination the swap must yield. */
    currency: Hex;
    /** The signing party's bond for this order (FigaroCore pull: 2·payment
     *  for the buyer, 2·runningTotal for the seller). */
    bondAmount: bigint;
    /** Signature window — the order's own deadline. */
    deadline: bigint;
    /** The slippage margin the party set in the funding-token chooser, in
     *  basis points; absent, the venue's own (`SwapVenue.slippageBps`).
     *  Refused outside [0, MAX_SLIPPAGE_BPS] (`capWithSlippage`). */
    slippageBps?: number;
}

/** Everything about a swap-funded leg EXCEPT the party's witness signature —
 *  the quote surfaced to the confirm gate before the wallet opens. `maxInput`
 *  is the cap the party is about to authorize (the Permit2 `permitted.amount`),
 *  so it is the figure a Figaro-side review must show. */
export interface FundingQuote {
    inputToken: Hex;
    currency: Hex;
    router: Hex;
    /** The margin `maxInput` carries over the venue's quote, in basis points —
     *  shown beside it before the party signs. Not itself a witness field:
     *  the `maxInput` and the `swapData` built from it are. */
    slippageBps: number;
    maxInput: bigint;
    nonce: bigint;
    deadline: bigint;
    chainId: number;
    permit2: Hex;
    coordinator: Hex;
    swapData: Hex;
}

/** Quote the venue and build the exact route — NO signature yet. This is the
 *  half whose `maxInput` the confirm gate surfaces; `signFundingLeg` binds the
 *  SAME quote, so what the party reviews is exactly what they witness-sign.
 *  Throws when no coordinator is recorded or it does not answer, or when the
 *  venue gives no price: the sign step names why it cannot sign. */
export async function quoteFundingLeg(
    args: QuoteFundingLegArgs,
): Promise<FundingQuote> {
    // The Permit2 and the router the witness binds are the coordinator's own,
    // read from it, never from the deployment record.
    const contracts = await readSwapFundingContracts(args.publicClient);
    // The venue quotes the exact bond as output; the cap the party signs is
    // that quote plus the party's chosen margin, else the venue's own (0 on
    // the fixed-rate mock), refused outside [0, MAX_SLIPPAGE_BPS]. The
    // exact route the witness binds: input → the process denomination,
    // proceeds to the coordinator (it forwards them to the funded party
    // before FigaroCore pull, and refunds any input the swap did not spend).
    const venue = await detectSwapVenue(args.publicClient, contracts.router);
    const quote = venue && await venue.quote(args.inputToken, args.currency, args.bondAmount);
    if (!venue || !quote) throw new Error("The swap venue gives no price for this token now, so the bond cannot be funded through a swap.");
    const slippageBps = args.slippageBps ?? venue.slippageBps;
    const maxInput = capWithSlippage(quote.amountIn, slippageBps);
    const swapData = quote.route(maxInput, contracts.coordinator);
    return {
        inputToken: args.inputToken,
        currency: args.currency,
        router: contracts.router,
        slippageBps,
        maxInput,
        // A never-used unordered Permit2 nonce: 256 bits of client
        // randomness — the SDK's salt generator, which is the same draw.
        nonce: generateSalt(),
        deadline: args.deadline,
        // The page's chain (the caller's `useChainId()`), never the
        // wallet's: it is the witness's EIP-712 domain `chainId`.
        chainId: args.chainId,
        permit2: contracts.permit2,
        coordinator: contracts.coordinator,
        swapData,
    };
}

/** Witness-sign a previously quoted leg. The signature binds the quote's exact
 *  route + `maxInput`, the one commitment whose bond the leg pays and the party's role
 *  in it, so the relayer is untrusted by construction, the leg pays for no other
 *  order, and the party signs precisely what the confirm gate showed. */
export async function signFundingLeg(
    quote: FundingQuote,
    binding: { commitment: Commitment; role: SwapWitnessTypedDataArgs["role"] },
    signTypedData: (typedData: ReturnType<typeof buildSwapWitnessTypedData>) => Promise<Hex>,
): Promise<SwapFundingLeg> {
    const permitSignature = await signTypedData(
        buildSwapWitnessTypedData({
            chainId: quote.chainId,
            permit2: quote.permit2,
            coordinator: quote.coordinator,
            router: quote.router,
            inputToken: quote.inputToken,
            maxInput: quote.maxInput,
            nonce: quote.nonce,
            deadline: quote.deadline,
            swapData: quote.swapData,
            commitment: binding.commitment,
            role: binding.role,
        }),
    );
    return {
        enabled: true,
        inputToken: quote.inputToken,
        maxInput: quote.maxInput,
        permitNonce: quote.nonce,
        permitDeadline: quote.deadline,
        permitSignature,
        swapData: quote.swapData,
    };
}
