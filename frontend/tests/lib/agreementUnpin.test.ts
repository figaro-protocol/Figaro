/**
 * unpinAgreement — controller-erasure of the committed-agreement pin.
 *
 * The agreement body is the highest-PII IPFS artifact. unpinAgreement
 * best-effort unpins THIS wallet's
 * copy and forgets the witnessed-URI pointer (unpin + forget), never throwing
 * on a node hiccup; a forgotten pointer means a later fetch is absent. A
 * refused unpin keeps the pointer, so a retry reaches the same CID.
 */
import { describe, expect, it, vi } from "vitest";
import { fetchAgreement, unpinAgreement } from "@/lib/core/agreementFetch";
import { publishAgreement } from "@/lib/data/agreementPublish";
import type { Agreement } from "@figaro-protocol/sdk";

/** The wallet that witnessed the agreement, on the devnet chain. */
const HOLDER = { address: "0x23618e81E3f5cdF7f54C3d65f7FBc0aBf5B21E8f", chainId: 31337 };

const AGREEMENT: Agreement = {
    version: "a1",
    buyer: "0x23618e81E3f5cdF7f54C3d65f7FBc0aBf5B21E8f",
    seller: "0x70997970C51812dc3A010C7d01b50e0d17dc79C8",
    clauses: [{ clause: `0x${"0c".repeat(32)}`, data: { payment: "1" } }],
};

function seedTransport(cid: string) {
    return {
        pinJSON: vi.fn().mockResolvedValue(cid),
        buildURI: (c: string) => `ipfs://${c}`,
        resolveFetchUrl: (uri: string) => uri,
    };
}

describe("unpinAgreement", () => {
    it("unpins the pinned CID and forgets the pointer (a later fetch is absent)", async () => {
        const transport = seedTransport("bafyfixagreementbody");
        const { checkoutHash } = await publishAgreement(AGREEMENT, { evidenceTransport: transport, holder: HOLDER });

        const unpin = vi.fn().mockResolvedValue(undefined);
        await unpinAgreement(HOLDER, checkoutHash, { unpin });

        expect(unpin).toHaveBeenCalledExactlyOnceWith("bafyfixagreementbody");
        // Pointer forgotten: with no URI, fetch can no longer resolve a body.
        expect(await fetchAgreement(checkoutHash, undefined, { evidenceTransport: transport, holder: HOLDER })).toEqual({ status: "absent" });
    });

    it("rejects a refused unpin with the service's answer and keeps the pointer, so a retry unpins the same CID", async () => {
        const transport = seedTransport("bafyfixrefusedbody");
        const { checkoutHash } = await publishAgreement(AGREEMENT, { evidenceTransport: transport, holder: HOLDER });

        const refusal = new Error("403 Forbidden");
        const refused = vi.fn().mockRejectedValue(refusal);

        await expect(unpinAgreement(HOLDER, checkoutHash, { unpin: refused })).rejects.toBe(refusal);
        expect(refused).toHaveBeenCalledExactlyOnceWith("bafyfixrefusedbody");

        // The retry finds the pointer, unpins the same CID, then forgets it.
        const retry = vi.fn().mockResolvedValue(undefined);
        await unpinAgreement(HOLDER, checkoutHash, { unpin: retry });
        expect(retry).toHaveBeenCalledExactlyOnceWith("bafyfixrefusedbody");
        expect(await fetchAgreement(checkoutHash, undefined, { evidenceTransport: transport, holder: HOLDER })).toEqual({ status: "absent" });

        // Forgotten after the successful unpin: a third erase has nothing to unpin.
        const third = vi.fn().mockResolvedValue(undefined);
        await unpinAgreement(HOLDER, checkoutHash, { unpin: third });
        expect(third).not.toHaveBeenCalled();
    });

    it("is a no-op with no witnessed URI (nothing to unpin)", async () => {
        const unpin = vi.fn().mockResolvedValue(undefined);
        await expect(
            unpinAgreement(HOLDER, "0xdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef0", { unpin }),
        ).resolves.toBeUndefined();
        expect(unpin).not.toHaveBeenCalled();
    });
});
