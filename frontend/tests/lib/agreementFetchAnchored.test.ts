/**
 * A signed agreement read from IPFS is used only when its body hashes to the
 * `checkoutHash` the chain holds (`fetchAgreement`, through the SDK's
 * `anchorAgreement`). A body that does not is absent: never shown, never
 * remembered as the agreement's location.
 *
 * Proves: the served body of the agreement is present; a body with one clause
 * changed, served under the same hash, is absent, and its URI is not kept.
 * And: the address an agreement was read at is the witnessing wallet's own.
 * A second wallet in the same browser reads none of it and makes no read; a
 * pointer left under the earlier key, which names no wallet, is read as no
 * one's.
 * Does not prove: anything about the gateway, which is untrusted by design.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { computeCheckoutHash, type Agreement } from "@figaro-protocol/sdk";
import { fetchAgreement, saveAgreementUri, witnessedAgreementUri } from "@/lib/core/agreementFetch";
import { publishAgreement } from "@/lib/data/agreementPublish";
import { ANVIL_ACCOUNTS } from "../anvilAccounts";
import { SELLER_2 } from "../support/parties";
import { limitsReachedAtOnce, silentFetch } from "../support/silentGateway";
import { IMAGE_CID } from "../support/contentAddress";
import { AGREEMENT, evidenceTransport } from "../support/witnessedAgreement";

const TAMPERED: Agreement = { ...AGREEMENT, clauses: [{ clause: `0x${"0c".repeat(32)}`, data: { payment: "2" } }] };

const HOLDER = { address: ANVIL_ACCOUNTS[1], chainId: 31337 };
const transport = evidenceTransport({ resolveFetchUrl: (u) => `https://gw.example/${u}` });

function serve(body: unknown) {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } })));
}

describe("fetchAgreement keeps only a body that hashes to its checkoutHash", () => {
    afterEach(() => vi.unstubAllGlobals());

    it("the agreement's own body is present", async () => {
        const checkoutHash = computeCheckoutHash(AGREEMENT);
        serve(AGREEMENT);
        const read = await fetchAgreement(checkoutHash, "ipfs://QmTheAgreement", { evidenceTransport: transport });
        expect(read.status).toBe("present");
    });

    it("a changed body served under the same hash is absent, and its URI is not kept", async () => {
        const checkoutHash = computeCheckoutHash(AGREEMENT);
        serve(TAMPERED);
        expect(await fetchAgreement(checkoutHash, "ipfs://QmSwapped", { evidenceTransport: transport, holder: HOLDER }))
            .toEqual({ status: "absent" });
        expect(witnessedAgreementUri(HOLDER, checkoutHash)).not.toBe("ipfs://QmSwapped");
    });
});

describe("fetchAgreement when no gateway serves the agreement", () => {
    afterEach(() => {
        vi.unstubAllGlobals();
        vi.unstubAllEnvs();
        vi.restoreAllMocks();
    });

    it.each([404, 500, 504])("the first gateway stays silent and the last answers %d: the read failed, never an agreement that is not there", async (status) => {
        vi.stubEnv("NEXT_PUBLIC_IPFS_FALLBACK_GATEWAY_URL", "https://public.example");
        limitsReachedAtOnce();
        const asked: string[] = [];
        vi.stubGlobal("fetch", (url: string, init?: RequestInit) => {
            asked.push(new URL(url).origin);
            return asked.length === 1 ? silentFetch(url, init) : Promise.resolve(new Response("", { status }));
        });
        expect(await fetchAgreement(computeCheckoutHash(AGREEMENT), `ipfs://${IMAGE_CID}`)).toEqual({ status: "failed" });
        expect(asked).toHaveLength(2);
    });
});

describe("the address an agreement was read at belongs to the wallet that witnessed it, on its chain", () => {
    const SECOND = { address: SELLER_2, chainId: 31337 };
    const HOLDER_ON_OTHER_CHAIN = { address: HOLDER.address, chainId: 11155111 };
    beforeEach(() => window.localStorage.clear());
    afterEach(() => vi.unstubAllGlobals());

    it("two wallets in one browser: the second reads nothing of the first's pointer and makes no read", async () => {
        const checkoutHash = computeCheckoutHash(AGREEMENT);
        const pinned = { ...transport, pinJSON: vi.fn().mockResolvedValue("QmWitnessed") };
        await publishAgreement(AGREEMENT, { evidenceTransport: pinned, holder: HOLDER });
        expect(witnessedAgreementUri(HOLDER, checkoutHash)).toBe("ipfs://QmWitnessed");

        const fetchMock = vi.fn(async () => new Response(JSON.stringify(AGREEMENT), { status: 200 }));
        vi.stubGlobal("fetch", fetchMock);
        for (const other of [SECOND, HOLDER_ON_OTHER_CHAIN, null, undefined]) {
            expect(witnessedAgreementUri(other, checkoutHash)).toBeNull();
            expect(await fetchAgreement(checkoutHash, undefined, { evidenceTransport: transport, holder: other })).toEqual({ status: "absent" });
        }
        expect(fetchMock).not.toHaveBeenCalled();
        expect((await fetchAgreement(checkoutHash, undefined, { evidenceTransport: transport, holder: HOLDER })).status).toBe("present");
    });

    it("a read made for one wallet keeps the address for that wallet only", async () => {
        const checkoutHash = computeCheckoutHash(AGREEMENT);
        serve(AGREEMENT);
        expect((await fetchAgreement(checkoutHash, "ipfs://QmCarried", { evidenceTransport: transport, holder: SECOND })).status).toBe("present");
        expect(witnessedAgreementUri(SECOND, checkoutHash)).toBe("ipfs://QmCarried");
        expect(witnessedAgreementUri(HOLDER, checkoutHash)).toBeNull();
    });

    it("with no wallet connected no pointer is kept", async () => {
        const checkoutHash = computeCheckoutHash(AGREEMENT);
        saveAgreementUri(null, checkoutHash, "ipfs://QmNobody");
        await publishAgreement(AGREEMENT, { evidenceTransport: { ...transport, pinJSON: vi.fn().mockResolvedValue("QmNobody") } });
        expect(window.localStorage.length).toBe(0);
    });

    it("a pointer left under the earlier key, which names no wallet, is read as no one's and left where it is", async () => {
        const checkoutHash = computeCheckoutHash(AGREEMENT);
        window.localStorage.setItem(`figaro:agreement-uri:${checkoutHash}`, "ipfs://QmLegacy");
        const fetchMock = vi.fn();
        vi.stubGlobal("fetch", fetchMock);
        for (const holder of [HOLDER, SECOND]) {
            expect(witnessedAgreementUri(holder, checkoutHash)).toBeNull();
            expect(await fetchAgreement(checkoutHash, undefined, { evidenceTransport: transport, holder })).toEqual({ status: "absent" });
        }
        expect(fetchMock).not.toHaveBeenCalled();
        expect(window.localStorage.getItem(`figaro:agreement-uri:${checkoutHash}`)).toBe("ipfs://QmLegacy");
    });
});
