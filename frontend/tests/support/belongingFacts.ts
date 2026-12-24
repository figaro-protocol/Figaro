/**
 * One wallet's belonging facts, as the member page's reading takes them: the
 * seller of `parties.ts` bought under a token-gated process design and sold
 * under one that pins no token, both in one token, and sold once more in a
 * second token in a process no design is known for. Constants only.
 */
import type { BelongingMarketFacts, BelongingProfile } from "@/lib/data/memberBelonging";
import { SELLER, TOKEN } from "./parties";

export const TOKEN_2 = "0x00000000000000000000000000000000000000c2" as const;
/** A token only the gated design names: the wallet took part in no process in it. */
export const TOKEN_3 = "0x00000000000000000000000000000000000000c3" as const;
export const GATED = `0x${"a1".repeat(32)}` as const;
export const UNGATED = `0x${"b2".repeat(32)}` as const;
/** A design the profile binds and the page did not load. */
export const UNLOADED = `0x${"c3".repeat(32)}` as const;

export const BELONGING_PROFILE: BelongingProfile = {
    acceptedTokens: [{ address: TOKEN.toUpperCase().replace("0X", "0x"), symbol: "TKN" }],
    defaultTokenAddress: TOKEN,
    processBindings: [{ processDesignHash: UNGATED }, { processDesignHash: UNLOADED }],
};

export function belongingFacts(over: Partial<BelongingMarketFacts> = {}): BelongingMarketFacts {
    return {
        participation: {
            boundary: "protocol-derived",
            wallet: SELLER,
            designs: [
                { design: GATED, tokens: [TOKEN], processCount: 1, ordersAsBuyer: 2, ordersAsSeller: 0 },
                { design: UNGATED, tokens: [TOKEN], processCount: 1, ordersAsBuyer: 0, ordersAsSeller: 1 },
            ],
            tokens: [
                { token: TOKEN, designs: [GATED, UNGATED], unattributedProcessCount: 0, processCount: 2, ordersAsBuyer: 2, ordersAsSeller: 1 },
                { token: TOKEN_2, designs: [], unattributedProcessCount: 1, processCount: 1, ordersAsBuyer: 0, ordersAsSeller: 1 },
            ],
            unattributed: { processCount: 1, ordersAsBuyer: 0, ordersAsSeller: 1 },
        },
        pinsByDesign: new Map<string, readonly string[]>([[GATED, [TOKEN, TOKEN_3]], [UNGATED, []]]),
        designNames: new Map([[GATED, "Equipment hire"]]),
        tokenSymbols: new Map([[TOKEN_2, "TWO"]]),
        recovering: false,
        ...over,
    };
}
