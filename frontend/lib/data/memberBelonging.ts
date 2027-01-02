"use client";

/**
 * A wallet's belonging: the tokens and the process designs it stands in, read
 * when a page that draws it is opened and stored nowhere. Two pages draw it:
 * a member's page, and the data explorer's wallet layer, for any wallet. It
 * is the wallet's side of the reading the explorer's market layer makes
 * (`drawMarkets`, lib/data/explorer.ts): that layer asks the SDK's
 * participation reading by market, this one asks it by wallet
 * (`participationOfWallet`).
 *
 * Three sources, kept apart in the result and on the page:
 *
 *   - what the wallet HOLDS: `balanceOf` asked of each token the other two
 *     sources name (`belongingCandidates`), and of no other. One call per
 *     token. It is not every token the wallet holds: that would take the
 *     `Transfer` logs of every token contract over the chain's whole history,
 *     a query with no contract address that a public endpoint serves in
 *     ranges of some thousands of blocks at most, where it serves it at all.
 *   - what the wallet NAMES in its member profile: the accepted tokens, the
 *     default token and the process designs it binds. The page hands in its
 *     read of the profile; a wallet may have none, which is an answer (a
 *     present read of null) and leaves the other two sources standing.
 *   - what the wallet TOOK PART in: the processes it stood in as buyer or as
 *     seller of an order, from the explorer's corpus as the page read it
 *     (`useGraphCorpus`), with the process design each is attributed to and
 *     its token.
 *
 * Whether a process design is token-gated is the corpus's registered fact
 * (`GraphCorpus.pinsByDesign`). A source that was not read is `pending`,
 * `failed` or `absent`, and its facts are then unknown (`null`), never an
 * empty answer. Nothing here is a credential: a wallet holds, names and took
 * part; no reading grants or refuses anything.
 */

import { useMemo } from "react";
import type { Address, PublicClient } from "viem";
import { ERC20_ABI } from "@/lib/core/contracts";
import { participation, participationOfWallet, type ParticipationCounts, type WalletParticipation } from "@figaro-protocol/sdk/derive";
import type { GraphCorpus } from "@/lib/data/graphCorpus";
import { serializeDataExplorerQuery } from "@/lib/data/explorer";
import { openHistoryView } from "@/lib/core/eventCache";
import { mapRead, presentValue, readNetwork, type NetworkRead } from "@/lib/shared/networkRead";
import { useNetworkRead } from "@/lib/shared/useNetworkRead";

/** The part of a member's profile this reading uses, as the pages hold it
 *  (`MemberCatalog`). */
export interface BelongingProfile {
    acceptedTokens?: readonly { address: string; symbol?: string }[];
    defaultTokenAddress?: string;
    /** The process designs the profile binds: those the member has declared
     *  it trades under. */
    processDesignBindings?: readonly { processDesignHash: string }[];
}

/** What the explorer's corpus says of one wallet. */
export interface BelongingMarketFacts {
    /** The SDK's participation reading, asked by this wallet. */
    participation: WalletParticipation;
    /** processDesignHash (lowercased) → the tokens the design pins
     *  (`GraphCorpus.pinsByDesign`); a design absent from it was not loaded. */
    pinsByDesign: ReadonlyMap<string, readonly string[]>;
    /** processDesignHash (lowercased) → the registered process design's name. */
    designNames: ReadonlyMap<string, string>;
    /** token address (lowercased) → the symbol the token answered with. */
    tokenSymbols: ReadonlyMap<string, string>;
    /** True while attested content is still being recovered: a process may
     *  yet be attributed to a process design. */
    recovering: boolean;
}

/** One wallet's facts out of a corpus the explorer read. */
export function belongingMarketFacts(corpus: GraphCorpus, wallet: string): BelongingMarketFacts {
    const reading = participation(corpus.process, (processId) => corpus.attributionByProcess.get(processId.toLowerCase()));
    const tokenSymbols = new Map<string, string>();
    for (const [token, meta] of corpus.tokenMeta) tokenSymbols.set(token, meta.symbol);
    return {
        participation: participationOfWallet(reading, wallet),
        pinsByDesign: corpus.pinsByDesign,
        designNames: corpus.processDesignNames,
        tokenSymbols,
        recovering: corpus.substance.recovering,
    };
}

/** How a process design's token was fixed: `gated` in the tokens it pins,
 *  `ungated` when the loaded design pins none, `unread` when the design is
 *  not among those the page loaded. */
export type BelongingGate =
    | { kind: "gated"; tokens: readonly string[] }
    | { kind: "ungated" }
    | { kind: "unread" };

export interface BelongingToken {
    /** The token address, lowercased. */
    token: string;
    /** The profile's own word for it, else the symbol the token answered
     *  with, else null. */
    symbol: string | null;
    /** The profile names it, as an accepted token or as the default. */
    named: boolean;
    /** The balance the token answered for this wallet; null when the token
     *  did not answer; undefined when the balances were not read. */
    balance: bigint | null | undefined;
    /** The wallet's processes in this token; null when it took part in none
     *  that was read, or the orders were not read (`sources.participation`). */
    tookPart: (ParticipationCounts & { unattributedProcessCount: number }) | null;
    /** The process designs of this reading that pin this token, in hash order. */
    gates: string[];
}

export interface BelongingDesign {
    /** The processDesignHash, lowercased. */
    design: string;
    /** The registered process design's name, null where it was not loaded. */
    name: string | null;
    /** The profile binds it. */
    declared: boolean;
    /** The wallet's processes under this design; null as for a token. */
    tookPart: ParticipationCounts | null;
    gate: BelongingGate;
}

/** A source's state: a `NetworkRead`'s status. Only `present` was read. */
export type BelongingSourceState = NetworkRead<unknown>["status"];

export interface MemberBelonging {
    /** The wallet, lowercased. */
    wallet: string;
    sources: {
        profile: BelongingSourceState;
        participation: BelongingSourceState;
        holdings: BelongingSourceState;
    };
    /** Whether the wallet has a member profile: false when the profiles were
     *  read and none is this wallet's; null when they were not read. */
    hasProfile: boolean | null;
    /** Every token a source names, in address order. */
    tokens: BelongingToken[];
    /** Every process design a source names, in hash order. */
    designs: BelongingDesign[];
    /** The wallet's processes with no known process design; null when the
     *  orders were not read. */
    unattributed: ParticipationCounts | null;
    /** How many tokens a balance was asked of. */
    balancesAsked: number;
    recovering: boolean;
}

const lc = (hex: string) => hex.toLowerCase();

/** What a wallet with no profile, or one whose profile was not read, names. */
const NO_PROFILE: BelongingProfile = {};

function profileTokens(profile: BelongingProfile): Map<string, string | null> {
    const named = new Map<string, string | null>();
    for (const t of profile.acceptedTokens ?? []) if (!named.has(lc(t.address))) named.set(lc(t.address), t.symbol ?? null);
    if (profile.defaultTokenAddress && !named.has(lc(profile.defaultTokenAddress))) named.set(lc(profile.defaultTokenAddress), null);
    return named;
}

/** The process designs the profile declares, lowercased. */
function declaredDesigns(profile: BelongingProfile): Set<string> {
    return new Set((profile.processDesignBindings ?? []).map((b) => lc(b.processDesignHash)));
}

/** The counts of one entry of the wallet's participation, without what it counts for. */
function countsOf({ processCount, ordersAsBuyer, ordersAsSeller }: { processCount: number; ordersAsBuyer: number; ordersAsSeller: number }) {
    return { processCount, ordersAsBuyer, ordersAsSeller };
}

function designsOf(profile: BelongingProfile, facts: BelongingMarketFacts | null): string[] {
    return [...new Set([
        ...declaredDesigns(profile),
        ...(facts?.participation.designs ?? []).map((d) => d.design),
    ])].sort();
}

/**
 * The tokens a balance is asked of: those the profile names, those of the
 * processes the wallet took part in, and those pinned by a process design the
 * wallet declared or took part under. Lowercased, in address order. With the
 * orders unread (`facts` null), the profile's tokens alone.
 */
export function belongingCandidates(profile: BelongingProfile, facts: BelongingMarketFacts | null): string[] {
    const tokens = new Set(profileTokens(profile).keys());
    for (const t of facts?.participation.tokens ?? []) tokens.add(t.token);
    for (const design of designsOf(profile, facts)) {
        for (const pin of facts?.pinsByDesign.get(design) ?? []) tokens.add(lc(pin));
    }
    return [...tokens].sort();
}

/**
 * Put the three sources side by side for one wallet. Each token and each
 * process design carries what every source says of it; a source that was not
 * read says nothing, and its state is in `sources`. A wallet with no profile
 * (`profileRead` present and null) has what it took part in and the balances
 * asked for.
 */
export function memberBelonging(
    wallet: string,
    profileRead: NetworkRead<BelongingProfile | null>,
    market: NetworkRead<BelongingMarketFacts>,
    holdings: NetworkRead<ReadonlyMap<string, bigint | null>>,
): MemberBelonging {
    const profile = presentValue(profileRead) ?? NO_PROFILE;
    const facts = presentValue(market);
    const balances = presentValue(holdings);
    const named = profileTokens(profile);
    const declared = declaredDesigns(profile);

    const designs = designsOf(profile, facts).map((design): BelongingDesign => {
        const took = facts?.participation.designs.find((d) => d.design === design);
        const pins = facts?.pinsByDesign.get(design);
        return {
            design,
            name: facts?.designNames.get(design) ?? null,
            declared: declared.has(design),
            tookPart: took ? countsOf(took) : null,
            gate: pins === undefined ? { kind: "unread" } : pins.length === 0 ? { kind: "ungated" } : { kind: "gated", tokens: pins.map(lc) },
        };
    });

    const tokens = belongingCandidates(profile, facts).map((token): BelongingToken => {
        const took = facts?.participation.tokens.find((t) => t.token === token);
        return {
            token,
            symbol: named.get(token) ?? facts?.tokenSymbols.get(token) ?? null,
            named: named.has(token),
            balance: balances === null ? undefined : balances.get(token) ?? null,
            tookPart: took
                ? { ...countsOf(took), unattributedProcessCount: took.unattributedProcessCount }
                : null,
            gates: designs.filter((d) => d.gate.kind === "gated" && d.gate.tokens.includes(token)).map((d) => d.design),
        };
    });

    return {
        wallet: lc(wallet),
        sources: { profile: profileRead.status, participation: market.status, holdings: holdings.status },
        hasProfile: profileRead.status === "present" ? profileRead.value !== null : null,
        tokens,
        designs,
        unattributed: facts?.participation.unattributed ?? null,
        balancesAsked: balances?.size ?? 0,
        recovering: facts?.recovering ?? false,
    };
}

/** The off-hook `balanceOf(owner)` of each token in a set, through one of the
 *  page's own endpoints. A token that does not answer is null; nothing stands
 *  in for its balance. (`useTokenBalance` is the hook, for one token on the
 *  connected chain.) */
export async function readTokenBalances(
    client: Pick<PublicClient, "readContract">,
    owner: Address,
    tokens: readonly string[],
): Promise<Map<string, bigint | null>> {
    const balances = await Promise.all(tokens.map(async (token) => {
        try {
            return BigInt(await client.readContract({ address: token as Address, abi: ERC20_ABI, functionName: "balanceOf", args: [owner] }));
        } catch {
            return null;
        }
    }));
    return new Map(tokens.map((token, i) => [token, balances[i]]));
}

/**
 * The belonging of one wallet, from the reads the page hands in: its read of
 * the wallet's profile, and the explorer's corpus as the page read it
 * (`useGraphCorpus`), so the rosette and the market layer read one thing and
 * the explorer, which holds the corpus already, does not read it twice. The
 * balances are asked once the profile and the corpus have each answered or
 * failed, of the tokens then known (`belongingCandidates`). Both reads must
 * be stable across renders while unchanged.
 */
export function useMemberBelonging(
    wallet: `0x${string}`,
    profile: NetworkRead<BelongingProfile | null>,
    corpus: NetworkRead<GraphCorpus>,
): MemberBelonging {
    const market = useMemo(() => mapRead(corpus, (c) => belongingMarketFacts(c, wallet)), [corpus, wallet]);
    const candidates = useMemo(
        () => (market.status === "pending" || profile.status === "pending"
            ? null
            : belongingCandidates(presentValue(profile) ?? NO_PROFILE, presentValue(market))),
        [market, profile],
    );
    const asked = candidates?.join(",");
    const holdings = useNetworkRead(
        candidates === null ? null : [wallet, asked],
        // With no token named there is nothing to ask the chain: the answer
        // is the empty set, and no endpoint is opened for it.
        () => readNetwork("useMemberBelonging", async () => (candidates?.length
            ? readTokenBalances((await openHistoryView()).client, wallet, candidates)
            : new Map<string, bigint | null>())),
    );
    return useMemo(() => memberBelonging(wallet, profile, market, holdings), [wallet, profile, market, holdings]);
}

/** The explorer's market layer, drawn by one kind and narrowed to one of it. */
const marketHref = (by: "token" | "design", q: string): string =>
    `/data/explore?${serializeDataExplorerQuery({ view: "market", by, sort: "first", wallet: "", q })}`;

/** The explorer's market layer, drawn by token and narrowed to one token. */
export function tokenMarketHref(token: string): string {
    return marketHref("token", token);
}

/** The explorer's market layer, drawn by process design and narrowed to one. */
export function designMarketHref(design: string): string {
    return marketHref("design", design);
}
