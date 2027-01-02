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
import { recoverTypedDataAddress, type PublicClient } from "viem";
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
import { checkContractCode, type ContractCheckRefusal } from "@/lib/composability/contractSetting";
import { hexEqual, isEmptyHex } from "@/lib/shared/evm";
import { readTokenDecimals } from "@/lib/shared/tokenSymbolAndDecimals";
import { capWithSlippage, detectSwapVenue, type SwapVenue } from "@/lib/composability/swapVenue";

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
    | ContractCheckRefusal;

/** Check `address` before a party names it as its swap coordinator on the
 *  chain `publicClient` reads: it has code there, it answers `permit2()` and
 *  `router()` (what `readSwapFundingContracts` reads from it), and its Permit2
 *  is the one the deployment record's coordinator states (`permit2Refusal`). A read that
 *  fails refuses, with the reason. */
export async function checkSwapCoordinator(
    publicClient: Pick<PublicClient, "readContract" | "getCode">,
    address: string,
): Promise<SwapCoordinatorCheck> {
    const at = await checkContractCode(publicClient, address);
    if (at.status === "refused") return at;
    const coordinator = at.address;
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
    const listedDecimals = await readTokenDecimals(publicClient, args.listedToken);
    // The listed amount exactly, at the listed token's decimals: a price that
    // token cannot carry has no translation, never a zero or rounded one.
    const listedAmount = listedPriceInSmallestUnit(args.listedPrice, listedDecimals);
    if (listedAmount === null) return null;
    if (listedAmount === 0n) return { listedAmount, amount: 0n, source: { venue: venue.kind, router } };
    const quote = await venue.quote(args.denomination, args.listedToken, listedAmount);
    if (!quote) return null;
    return { listedAmount, amount: quote.amountIn, source: { venue: venue.kind, router } };
}

/** The venue behind `router` and the input of `inputToken` it quotes now for
 *  exactly `bondAmount` of `token`; null when the router is no venue or the
 *  venue gives no price. */
async function venueQuote(publicClient: PublicClient, router: Hex, { inputToken, token, bondAmount }: { inputToken: Hex; token: Hex; bondAmount: bigint }) {
    const venue = await detectSwapVenue(publicClient, router);
    const quote = venue && await venue.quote(inputToken, token, bondAmount);
    return venue && quote ? { venue, quote } : null;
}

/** What the funding-token chooser shows before the sign: the venue, its own
 *  margin, and the input it quotes now for exactly `bondAmount` of the
 *  denomination. The sign quotes again (`quoteFundingLeg`); this figure lets
 *  the party see the cap its margin yields and whether its balance covers it.
 *  Null when the router is no venue or the venue gives no price. */
export async function quoteFundingInput(
    publicClient: PublicClient,
    router: Hex,
    args: { inputToken: Hex; token: Hex; bondAmount: bigint },
): Promise<{ venue: SwapVenue["kind"]; slippageBps: number; quotedInput: bigint } | null> {
    const found = await venueQuote(publicClient, router, args);
    return found && { venue: found.venue.kind, slippageBps: found.venue.slippageBps, quotedInput: found.quote.amountIn };
}

/** A quote of one payment in another token: the input of `quoteToken` the
 *  venue says it takes now to buy exactly the payment's amount of the
 *  process's token, with the venue it comes from. It is a figure one venue
 *  gives at one moment, not the payment's worth. */
export interface PaymentQuote {
    /** The input of the quote token, in its own units. */
    amount: bigint;
    source: { venue: SwapVenue["kind"]; router: Hex };
}

/** Quote `amount` of `token` in `quoteToken` through the venue behind
 *  `router`: the input of `quoteToken` that buys exactly `amount` of `token`
 *  (`quoteFundingInput`, the venue's exact-output quote). The direction is
 *  the buying one, since the venues quote exact output only. Null when the
 *  two tokens are one, the amount is zero, the router is no venue, the venue
 *  gives no price for the pair, or a read fails: nothing is shown then. */
export async function quotePaymentInToken(
    publicClient: PublicClient,
    router: Hex,
    args: { token: Hex; amount: bigint; quoteToken: Hex },
): Promise<PaymentQuote | null> {
    if (hexEqual(args.token, args.quoteToken) || args.amount <= 0n) return null;
    try {
        const quote = await quoteFundingInput(publicClient, router, { inputToken: args.quoteToken, token: args.token, bondAmount: args.amount });
        if (!quote || quote.quotedInput <= 0n) return null;
        return { amount: quote.quotedInput, source: { venue: quote.venue, router } };
    } catch {
        return null;
    }
}


export interface QuoteFundingLegArgs {
    publicClient: PublicClient;
    chainId: number;
    /** The token the party swaps from. */
    inputToken: Hex;
    /** The process denomination the swap must yield. */
    token: Hex;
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
    token: Hex;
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
    const found = await venueQuote(args.publicClient, contracts.router, args);
    if (!found) throw new Error("The swap venue gives no price for this token now, so the bond cannot be funded through a swap.");
    const { venue, quote } = found;
    const slippageBps = args.slippageBps ?? venue.slippageBps;
    const maxInput = capWithSlippage(quote.amountIn, slippageBps);
    const swapData = quote.route(maxInput, contracts.coordinator);
    return {
        inputToken: args.inputToken,
        token: args.token,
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

/** Why a leg already signed (the buyer's, relayed in the payload) cannot be
 *  sent through the coordinator this browser names, or null when it can. The
 *  commitment names no coordinator and the leg carries none: each party's
 *  browser names its own (`namedSwapCoordinator`), and Permit2 checks the
 *  leg's signature with its `spender` set to the coordinator that sends the
 *  transaction and its witness `router` set to that coordinator's. So the
 *  leg's signature is recovered against this browser's coordinator, its
 *  Permit2 and its router; a signer other than the party refuses. A party
 *  whose address holds code is answered by that code in Permit2, which no
 *  recovery here can stand in for, so the transaction's own dry run decides
 *  for it. Throws, as `readSwapFundingContracts` does, when this browser
 *  names no coordinator or its read fails. */
export async function carriedLegRefusal(
    publicClient: Pick<PublicClient, "readContract" | "getCode">,
    chainId: number,
    commitment: Commitment,
    leg: SwapFundingLeg | undefined,
    role: SwapWitnessTypedDataArgs["role"],
): Promise<string | null> {
    if (!leg?.enabled) return null;
    const contracts = await readSwapFundingContracts(publicClient);
    const party = role === "buyer" ? commitment.buyer : commitment.seller;
    let signer: string | null = null;
    try {
        signer = await recoverTypedDataAddress({
            ...buildSwapWitnessTypedData({
                chainId,
                permit2: contracts.permit2,
                coordinator: contracts.coordinator,
                router: contracts.router,
                inputToken: leg.inputToken,
                maxInput: leg.maxInput,
                nonce: leg.permitNonce,
                deadline: leg.permitDeadline,
                swapData: leg.swapData,
                commitment,
                role,
            }),
            signature: leg.permitSignature,
        });
    } catch {
        signer = null;
    }
    if (signer && hexEqual(signer, party)) return null;
    const code = await publicClient.getCode({ address: party as `0x${string}` });
    if (!isEmptyHex(code)) return null;
    return `The ${role}'s swap leg was not signed for the swap coordinator this browser names (${contracts.coordinator}, with its router ${contracts.router}). The order names no coordinator, and each party's browser names its own, so the ${role} signed its leg for another one. Sent through ${contracts.coordinator}, Permit2 would refuse the leg and the commit would revert, so nothing was signed or sent. Name on /endpoints the coordinator the ${role} used, and send the order again.`;
}
