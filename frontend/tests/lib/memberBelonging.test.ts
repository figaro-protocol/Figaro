/**
 * memberBelonging.test.ts — a wallet's belonging keeps its three sources
 * apart: what the profile names, what the wallet took part in, and the
 * balances asked for. A source that was not read leaves its facts unknown,
 * which is never the same as a source that answered with nothing.
 */
import { describe, expect, it } from "vitest";
import {
    belongingCandidates,
    belongingMarketFacts,
    designMarketHref,
    memberBelonging,
    readTokenBalances,
    tokenMarketHref,
} from "@/lib/data/memberBelonging";
import { parseDataExplorerQuery } from "@/lib/data/explorer";
import { ABSENT, FAILED, PENDING, present } from "@/lib/shared/networkRead";
import { BELONGING_PROFILE, GATED, TOKEN_2, TOKEN_3, UNGATED, UNLOADED, belongingCorpus, belongingFacts } from "../support/belongingFacts";
import { BUYER, SELLER, TOKEN } from "../support/parties";

const balances = new Map<string, bigint | null>([[TOKEN, 5n], [TOKEN_2, 0n], [TOKEN_3, null]]);

describe("memberBelonging — three sources, side by side", () => {
    const read = memberBelonging(SELLER, present(BELONGING_PROFILE), present(belongingFacts()), present(balances));
    const token = (address: string) => read.tokens.find((t) => t.token === address)!;
    const design = (hash: string) => read.designs.find((d) => d.design === hash)!;

    it("lists every token and process design a source names, in address and hash order", () => {
        expect(read.sources).toEqual({ profile: "present", participation: "present", holdings: "present" });
        expect(read.hasProfile).toBe(true);
        expect(read.tokens.map((t) => t.token)).toEqual([TOKEN, TOKEN_2, TOKEN_3]);
        expect(read.designs.map((d) => d.design)).toEqual([GATED, UNGATED, UNLOADED]);
        expect(read.balancesAsked).toBe(3);
    });

    it("says of each token what each source says: named, held, took part", () => {
        // The profile wrote the address in capitals: it is the same token.
        expect(token(TOKEN)).toEqual({
            token: TOKEN, symbol: "TKN", named: true, balance: 5n, gates: [GATED],
            tookPart: { processCount: 2, ordersAsBuyer: 2, ordersAsSeller: 1, unattributedProcessCount: 0 },
        });
        // Traded in, not named, and none held now: three separate facts.
        expect(token(TOKEN_2)).toMatchObject({ symbol: "TWO", named: false, balance: 0n, gates: [] });
        expect(token(TOKEN_2).tookPart?.unattributedProcessCount).toBe(1);
        // Named by a design's token gate alone; the token did not answer.
        expect(token(TOKEN_3)).toEqual({ token: TOKEN_3, symbol: null, named: false, balance: null, tookPart: null, gates: [GATED] });
        expect(read.unattributed).toEqual({ processCount: 1, ordersAsBuyer: 0, ordersAsSeller: 1 });
    });

    it("says of each process design whether it is bound, taken part under and token-gated", () => {
        expect(design(GATED)).toEqual({
            design: GATED, name: "Equipment hire", declared: false,
            tookPart: { processCount: 1, ordersAsBuyer: 2, ordersAsSeller: 0 },
            gate: { kind: "gated", tokens: [TOKEN, TOKEN_3] },
        });
        expect(design(UNGATED)).toMatchObject({ declared: true, gate: { kind: "ungated" } });
        // Bound in the profile, no process read, and its gate not read.
        expect(design(UNLOADED)).toEqual({ design: UNLOADED, name: null, declared: true, tookPart: null, gate: { kind: "unread" } });
    });

    it("unread is not empty: with the orders unread, only the profile's facts stand and nothing reads as none", () => {
        for (const unread of [PENDING, FAILED]) {
            const partial = memberBelonging(SELLER, present(BELONGING_PROFILE), unread, PENDING);
            expect(partial.sources).toEqual({ profile: "present", participation: unread.status, holdings: "pending" });
            expect(partial.hasProfile).toBe(true);
            expect(partial.tokens).toEqual([{ token: TOKEN, symbol: "TKN", named: true, balance: undefined, tookPart: null, gates: [] }]);
            expect(partial.designs.map((d) => [d.design, d.gate.kind])).toEqual([[UNGATED, "unread"], [UNLOADED, "unread"]]);
            expect(partial.unattributed).toBeNull();
        }
        // The orders read, and the wallet in none of them: an answer.
        const empty = memberBelonging(BUYER, present({}), present(belongingFacts({
            participation: { boundary: "protocol-derived", wallet: BUYER, designs: [], tokens: [], unattributed: { processCount: 0, ordersAsBuyer: 0, ordersAsSeller: 0 } },
        })), present(new Map()));
        expect(empty).toMatchObject({ tokens: [], designs: [], unattributed: { processCount: 0 }, balancesAsked: 0 });
        expect(empty.sources.participation).toBe("present");
    });

    it("a wallet with no profile: what it took part in and the balances asked for stand, and nothing is named or bound", () => {
        const bare = memberBelonging(SELLER, present(null), present(belongingFacts()), present(balances));
        expect(bare.sources).toEqual({ profile: "present", participation: "present", holdings: "present" });
        expect(bare.hasProfile).toBe(false);
        // TOKEN_3 is there by the gate of a design the wallet took part under.
        expect(bare.tokens.map((t) => [t.token, t.named, t.symbol, t.balance])).toEqual([
            [TOKEN, false, null, 5n], [TOKEN_2, false, "TWO", 0n], [TOKEN_3, false, null, null],
        ]);
        expect(bare.tokens[0].tookPart?.processCount).toBe(2);
        // The design only a profile bound is gone; the two taken part under stay.
        expect(bare.designs.map((d) => [d.design, d.declared])).toEqual([[GATED, false], [UNGATED, false]]);
    });

    it("a profile that was not read is not a wallet with no profile", () => {
        for (const unread of [PENDING, FAILED, ABSENT]) {
            const partial = memberBelonging(SELLER, unread, present(belongingFacts()), PENDING);
            expect(partial.sources.profile).toBe(unread.status);
            expect(partial.hasProfile).toBeNull();
            expect(partial.designs.map((d) => d.design)).toEqual([GATED, UNGATED]);
        }
    });
});

describe("belongingCandidates and readTokenBalances — what a balance is asked of", () => {
    it("asks of the tokens the sources name and of no other", () => {
        expect(belongingCandidates(BELONGING_PROFILE, belongingFacts())).toEqual([TOKEN, TOKEN_2, TOKEN_3]);
        expect(belongingCandidates(BELONGING_PROFILE, null)).toEqual([TOKEN]);
        expect(belongingCandidates({}, null)).toEqual([]);
    });

    it("makes one balanceOf call per token, and a token that does not answer is null", async () => {
        const asked: unknown[] = [];
        const client = {
            readContract: async (call: { address: string; functionName: string; args: readonly unknown[] }) => {
                asked.push([call.address, call.functionName, call.args]);
                if (call.address === TOKEN_2) throw new Error("no code");
                return 7n;
            },
        } as unknown as Parameters<typeof readTokenBalances>[0];
        expect([...await readTokenBalances(client, SELLER, [TOKEN, TOKEN_2])]).toEqual([[TOKEN, 7n], [TOKEN_2, null]]);
        expect(asked).toEqual([[TOKEN, "balanceOf", [SELLER]], [TOKEN_2, "balanceOf", [SELLER]]]);
    });
});

describe("belongingMarketFacts — the explorer's corpus, asked by wallet", () => {
    it("reads the wallet's participation, the pins and the names out of the corpus", () => {
        const corpus = belongingCorpus();
        const facts = belongingMarketFacts(corpus, SELLER);
        expect(facts.participation.designs).toEqual([{ design: GATED, tokens: [TOKEN], processCount: 1, ordersAsBuyer: 0, ordersAsSeller: 1 }]);
        expect(facts.tokenSymbols.get(TOKEN)).toBe("TKN");
        expect(memberBelonging(SELLER, present({}), present(facts), PENDING).designs[0].gate).toEqual({ kind: "gated", tokens: [TOKEN] });
        // A wallet in no order of the corpus: read, and in nothing.
        expect(belongingMarketFacts(corpus, TOKEN_2).participation.tokens).toEqual([]);
    });
});

describe("the links into the data explorer", () => {
    it("open the market layer by token and by process design, narrowed to the one", () => {
        expect(tokenMarketHref(TOKEN)).toBe(`/data/explore?view=market&by=token&q=${TOKEN}`);
        expect(parseDataExplorerQuery(new URLSearchParams(designMarketHref(GATED).split("?")[1]))).toEqual({
            view: "market", by: "design", sort: "first", wallet: "", q: GATED,
        });
    });
});
