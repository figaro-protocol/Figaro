import { describe, expect, it } from "vitest";
import type { Unread } from "@figaro-protocol/sdk/derive";
import { profileUriInForce, readPartyTaxNumbers, type ProfileRow } from "@/lib/data/audit/partyTaxNumbers";

const SELLER = "0xSeLLer";
const BUYER = "0xbuyer";

const rows: ProfileRow[] = [
    { member: "0xseller", metadataURI: "ipfs://s1", blockNumber: 10, logIndex: 0 },
    { member: "0xseller", metadataURI: "ipfs://s2", blockNumber: 20, logIndex: 1 },
    { member: "0xseller", metadataURI: "ipfs://s3", blockNumber: 20, logIndex: 4 },
    { member: "0xseller", metadataURI: "ipfs://s4", blockNumber: 30, logIndex: 0 },
    { member: "0xbuyer", metadataURI: "ipfs://b1", blockNumber: 5, logIndex: 0 },
];

describe("profileUriInForce", () => {
    it("is the member's last profile at or before the block, by any letter case", () => {
        expect(profileUriInForce(rows, SELLER, 9)).toBeNull();
        expect(profileUriInForce(rows, SELLER, 10)).toBe("ipfs://s1");
        expect(profileUriInForce(rows, SELLER, 19)).toBe("ipfs://s1");
        // Two updates in one block: the later log stands.
        expect(profileUriInForce(rows, SELLER, 25)).toBe("ipfs://s3");
        expect(profileUriInForce(rows, SELLER, 99)).toBe("ipfs://s4");
    });
    it("does not depend on the rows' order", () => {
        expect(profileUriInForce([...rows].reverse(), SELLER, 25)).toBe("ipfs://s3");
    });
});

describe("readPartyTaxNumbers", () => {
    const profiles: Record<string, { taxNumber?: string } | null> = {
        "ipfs://s1": { taxNumber: "IT-OLD" },
        "ipfs://s3": { taxNumber: "IT-NEW" },
        "ipfs://s4": {},
        "ipfs://b1": { taxNumber: "DE123" },
    };
    const fetchProfile = async (uri: string) => {
        if (!(uri in profiles)) throw new Error("no gateway");
        return profiles[uri];
    };
    const order = (orderHash: string, blockNumber?: number) => ({ orderHash, buyer: BUYER, seller: SELLER, blockNumber });

    it("reads each party's profile in force at the order's commit, not the current one", async () => {
        const missing: Unread[] = [];
        const early = order("0xA", 15);
        const later = order("0xB", 25);
        const last = order("0xC", 40);
        const of = await readPartyTaxNumbers([early, later, last], rows, fetchProfile, missing);
        expect(of(early as never, "seller")).toBe("IT-OLD");
        expect(of(later as never, "seller")).toBe("IT-NEW");
        // The profile in force states none: no number, and nothing missing.
        expect(of(last as never, "seller")).toBeUndefined();
        expect(of(early as never, "buyer")).toBe("DE123");
        expect(missing).toEqual([]);
    });

    it("a party with no profile at the commit has no number and is not missing", async () => {
        const missing: Unread[] = [];
        const o = order("0xA", 7);
        const of = await readPartyTaxNumbers([o], rows, fetchProfile, missing);
        expect(of(o as never, "seller")).toBeUndefined();
        expect(of(o as never, "buyer")).toBe("DE123");
        expect(missing).toEqual([]);
    });

    it("names a profile that could not be read, one that is no profile, and an order with no commit block", async () => {
        const missing: Unread[] = [];
        const failed = order("0xA", 22); // ipfs://s3 served below as unreadable
        const noBlock = order("0xB");
        const of = await readPartyTaxNumbers(
            [failed, noBlock],
            rows,
            async (uri) => (uri === "ipfs://s3" ? Promise.reject(new Error("down")) : uri === "ipfs://b1" ? null : fetchProfile(uri)),
            missing,
        );
        expect(of(failed as never, "seller")).toBeUndefined();
        expect(missing.map((m) => m.part)).toEqual([
            "Tax number of the seller of order 0xA",
            "Tax number of the buyer of order 0xA",
            "Tax number of the seller of order 0xB",
            "Tax number of the buyer of order 0xB",
        ]);
        expect(missing[0].reason).toContain("failed");
        expect(missing[1].reason).toContain("not a document");
        expect(missing[2].reason).toContain("commit block");
    });
});
