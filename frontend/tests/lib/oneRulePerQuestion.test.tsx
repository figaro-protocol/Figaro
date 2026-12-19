/**
 * Rules the site used to answer in two ways, each held to its one answer:
 * what an address in a link is, which picture of a member's is fetched, which
 * bond is the reader's, what a co-seller's order costs at the buyer's own
 * price, and the hints the SDK reads from a clause.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { renderHook } from "@testing-library/react";
import { canonicalize, computeClauseKey } from "@figaro-protocol/sdk";
import { pricedByBuyer } from "@/lib/checkout/checkoutDerivations";
import { deriveSignState } from "@/lib/checkout/signState";
import { memberCover } from "@/lib/data/explorer";
import { memberPictureUri } from "@/lib/registries/memberListing";
import { _resetClauseSpecCache_TESTING_ONLY, loadClauseSpec, setClauseSpecFetcher, specSource } from "@/lib/shared/clauseSpecSource";
import { normalizeAddressParam } from "@/lib/shared/evm";
import { useViewedWallet } from "@/lib/shared/viewedWallet";
import { ANVIL_ACCOUNTS } from "../anvilAccounts";

const WALLET = ANVIL_ACCOUNTS[1];
const CID = "bafkreigh2akiscaildcqabsyg3dfr6chu3fgpregiymsck7e7aqa4s52zy";

describe("an address in a link", () => {
    it("is read whatever its letter case, and is nothing when it is no address", () => {
        const wrongCase = `0x${WALLET.slice(2).toLowerCase().replace("c", "C")}`;
        window.history.replaceState(null, "", `/?wallet=${wrongCase}`);
        expect(renderHook(() => useViewedWallet(undefined)).result.current).toBe(wrongCase);
        window.history.replaceState(null, "", "/?wallet=0x1");
        expect(renderHook(() => useViewedWallet(undefined)).result.current).toBeUndefined();
        expect(normalizeAddressParam(wrongCase).typed).toBe(WALLET.toLowerCase());
        expect(normalizeAddressParam("0x1").typed).toBeUndefined();
    });
});

describe("a member's picture", () => {
    it("is content on IPFS, and never a host the member picked", () => {
        expect(memberPictureUri(`ipfs://${CID}`)).toBe(`ipfs://${CID}`);
        expect(memberPictureUri("https://host.example/px.png")).toBeUndefined();
        expect(memberPictureUri(undefined)).toBeUndefined();
        expect(memberCover({ branding: { coverImageURI: "https://host.example/px.png" } } as never)).toBeNull();
    });
});

describe("the reader's bond", () => {
    it("is the buyer's, with the buyer's label, for a wallet named on both sides", () => {
        const payload = { commitment: { buyer: WALLET, seller: WALLET, payment: 100n, runningTotal: 250n, processId: `0x${"11".repeat(32)}` }, agreement: { clauses: [] } };
        const state = deriveSignState(payload as never, WALLET);
        expect([state.myBondLabel, state.myBondAmount]).toEqual(["Your Buyer Bond (2x)", 200n]);
    });
});

describe("a co-seller's order at the buyer's price", () => {
    const listed = { unitPrice: 5n, billedQuantity: 3, payment: 15n, item: { id: "i", name: "Item", price: "5" } } as never;

    it("is that price by the billed quantity, and the listed pricing without one", () => {
        expect(pricedByBuyer(listed, 7n)).toMatchObject({ unitPrice: 7n, billedQuantity: 3, payment: 21n });
        expect(pricedByBuyer(listed, undefined)).toBe(listed);
    });

    it("never prices a row that resolved no item", () => {
        const refused = { unitPrice: 0n, billedQuantity: 0, payment: 0n, issue: "no-item" } as never;
        expect(pricedByBuyer(refused, 7n)).toBe(refused);
    });
});

describe("the hints the SDK reads from a clause", () => {
    beforeEach(() => _resetClauseSpecCache_TESTING_ONLY());

    it("reach every projection, the data-source mark among them, beside a hint this version does not know", async () => {
        const spec = {
            clauseId: "grant", version: 1, title: "Grant", description: "d",
            fields: [
                { name: "sources", type: "array", required: true, items: { type: "string", format: "bytes32-hex" } },
                { name: "density", type: "integer", required: true },
            ],
            block: {
                design: { article: "data" },
                checkout: { dataSources: "sources", catalogueMeasures: { density: { from: "density", combine: "average" } } },
            },
        };
        setClauseSpecFetcher(async () => canonicalize(spec));
        const key = computeClauseKey(spec as never);
        await loadClauseSpec(key, "ipfs://x");
        expect(specSource().get(key)?.hints).toEqual({ article: "data", dataSources: "sources" });
    });
});
