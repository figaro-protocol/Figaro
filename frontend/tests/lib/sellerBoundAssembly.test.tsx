/**
 * A seller accepts only orders under an assembly its own profile binds.
 * Every accept path of `useOrderCommitmentFlow` — `acceptOrder` (the seller
 * counter-signing a buyer-signed order: /sign and the /orders accept card),
 * `counterSignAndReturn` (a race draft) and `quoteAndReturn` (a quote request)
 * — reads the seller's OWN profile at accept time (MembersRegistry →
 * metadataURI → IPFS, through `profileReaderForChain`) and refuses, before
 * anything is signed, an order whose agreement carries no provenance leaf, an
 * order under an assembly the profile does not bind, and any order while the
 * profile cannot be read. The refusal names the assembly by its derived slug
 * and its full assembly hash. `acceptOrder` and `commitOrder` run the
 * caller's `beforeBroadcast` (the seller's bond approval) only after their
 * confirm, so a declined confirm approves nothing.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { renderHook } from "@testing-library/react";
import {
    AGREEMENT_KIND,
    PROCESS_DESIGN_KIND,
    agreementHashOf,
    processDesignHashOf,
    buildOrderAgreement,
    computeCheckoutHash,
    deriveProcessDesignSlug,
    type Agreement,
    type ProcessDesign,
    type Commitment,
    type Hex,
    type MemberProfileMetadata,
    type RegisteredAgreement,
} from "@figaro-protocol/sdk";
import type { CommitmentPayload } from "@figaro-protocol/sdk/agent";
import { generateOrderKeypair } from "@figaro-protocol/sdk/handoff";
import { keyOf, primeClauseSpecs } from "./primeClauseSpecs";
import { specSource } from "@/lib/shared/clauseSpecSource";
import { _setSignPreviewMode_TESTING_ONLY } from "@/lib/checkout/orderPreview";

const BUYER = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8" as Hex;
const SELLER = "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC" as Hex;
const CURRENCY = `0x${"ab".repeat(20)}` as Hex;
/** The one list of keys every kind is read from. */
const KEY_REGISTRY = `0x${"a5".repeat(20)}` as Hex;

// The order of the accept path's acts: the sign (which follows the terms
// confirm), the caller's pre-broadcast step, the broadcast.
const callOrder: string[] = [];

vi.mock("wagmi", async () => (await import("../support/wagmiMock")).wagmiMock({ address: () => SELLER, client: () => ({}) }, {
    useWalletClient: () => ({ data: null }),
    useSignTypedData: () => ({ signTypedDataAsync: async () => { callOrder.push("sign"); return `0x${"11".repeat(65)}`; } }),
}));

vi.mock("@/lib/core/contracts", async (importOriginal) =>
    (await import("../support/contractsMock")).contractsMock(await importOriginal<typeof import("@/lib/core/contracts")>(), { core: "0x00000000000000000000000000000000000000c0" }));
vi.mock("@/lib/registries/contracts", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@/lib/registries/contracts")>();
    return { ...actual, REGISTRY_CONTRACTS: { ...actual.REGISTRY_CONTRACTS, keyRegistry: KEY_REGISTRY }, getKeyRegistry: () => KEY_REGISTRY };
});

// The chain: the list's `bindings(kind, key)` → the contentURI the key is
// pinned at.
const bindings = new Map<string, string>();
vi.mock("@/lib/shared/publicClient", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@/lib/shared/publicClient")>();
    return {
        ...actual,
        publicClient: {
            readContract: async ({ args }: { args: [Hex, Hex] }) => {
                // Keyed by kind and key, as the contract is: a read under the wrong
                // kind finds nothing.
                const uri = bindings.get(`${args[0]}:${args[1]}`.toLowerCase());
                return uri ? [BUYER, 1n, false, uri] : [`0x${"00".repeat(20)}`, 0n, false, ""];
            },
        },
    };
});

const pinned = new Map<string, string>();
vi.mock("@/lib/shared/ipfsService", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@/lib/shared/ipfsService")>();
    return {
        ...actual,
        fetchCappedContent: async (url: string) => {
            const body = pinned.get(url);
            return body === undefined ? new Response("", { status: 404 }) : new Response(body, { status: 200 });
        },
        DEFAULT_IPFS_SERVICE: { ...actual.DEFAULT_IPFS_SERVICE, resolveFetchUrl: (uri: string) => uri },
    };
});

vi.mock("@figaro-protocol/sdk", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@figaro-protocol/sdk")>();
    return { ...actual, verifyCommitmentSignature: async () => true };
});

// Each member's own profile as MembersRegistry → IPFS returns it: present,
// absent (no live profile), or a read that fails. Every read is recorded, so
// a test sees WHOSE profile the accept path read.
const profiles = new Map<string, MemberProfileMetadata | "fails">();
const profileReads: string[] = [];
// The buyer's member profile, read for where an answer goes: it publishes a
// sealing key, so a countersigned draft or a quote goes sealed to it.
const BUYER_SEALING_KEY = generateOrderKeypair().publicKeyHex;
vi.mock("@/lib/registries/membersRegistryIndexer", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/registries/membersRegistryIndexer")>()),
    getMemberMetadataURI: async () => "ipfs://buyer-profile",
}));
vi.mock("@/lib/registries/profileFetcher", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@/lib/registries/profileFetcher")>();
    return {
        ...actual,
        fetchMemberProfile: async () => ({ name: "Buyer", handoffSealingKey: await (await import("../support/signedSealingKey")).signedKeyFor("0x70997970C51812dc3A010C7d01b50e0d17dc79C8", BUYER_SEALING_KEY) }),
        profileReaderForChain: () => async (member: string) => {
            profileReads.push(member.toLowerCase());
            const p = profiles.get(member.toLowerCase());
            if (p === "fails") throw new Error("gateway unreachable");
            return p ?? null;
        },
    };
});

const commitSignedOrder = vi.fn(async () => { callOrder.push("broadcast"); return `0x${"cc".repeat(32)}` as Hex; });
vi.mock("@/lib/core/orderCommitted", () => ({ commitSignedOrder: (...args: unknown[]) => commitSignedOrder(...(args as [])) }));
vi.mock("@/lib/core/useFigaroActions", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/core/useFigaroActions")>()), useFigaroActions: () => ({ commit: vi.fn() }) }));
vi.mock("@/lib/composability/useSwapAndCommitActions", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/composability/useSwapAndCommitActions")>()), useSwapAndCommitActions: () => ({ swapAndCommit: vi.fn() }) }));
vi.mock("@/lib/data/runtimeServicesContext", () => ({ useRuntimeServices: () => ({}) }));
const relayed = vi.fn(async () => undefined);
vi.mock("@/lib/data/handoff/relayChannel", () => ({ relayCommitmentPayload: (...args: unknown[]) => relayed(...(args as [])) }));

const { useOrderCommitmentFlow } = await import("@/lib/checkout/orderCommitmentFlow");

/** A design of its own per case (a distinct consent document, so a distinct
 *  assembly hash), anchored on the registries and pinned. */
let caseId = 0;
function design() {
    caseId += 1;
    const documents = [{ documentHash: `0x${"d0".repeat(32)}`, documentVersion: "1.0.0", documentTitle: `Terms ${caseId}` }];
    const registered: RegisteredAgreement = { clauses: { [keyOf("figaro-commerce")]: {}, [keyOf("figaro-consent")]: { documents } } };
    const agreementHash = agreementHashOf(registered);
    const assembly: ProcessDesign = { agreements: [{ id: "agreement-0", agreementHash, clauses: {} }] };
    const processDesignHash = processDesignHashOf(assembly);
    bindings.set(`${PROCESS_DESIGN_KIND}:${processDesignHash}`.toLowerCase(), `ipfs://bound-assembly-${caseId}`);
    bindings.set(`${AGREEMENT_KIND}:${agreementHash}`.toLowerCase(), `ipfs://bound-agreement-${caseId}`);
    pinned.set(`ipfs://bound-assembly-${caseId}`, JSON.stringify(assembly));
    pinned.set(`ipfs://bound-agreement-${caseId}`, JSON.stringify(registered));
    return { agreementHash, processDesignHash, documents };
}

function profileBinding(...processDesignHashes: Hex[]): MemberProfileMetadata {
    return {
        name: "Seller",
        processBindings: processDesignHashes.map((processDesignHash, i) => ({ bindingId: `b-${i}`, subjectAddress: SELLER, processDesignHash })),
    };
}

function payloadUnder(d: ReturnType<typeof design> | null, opts: { buyerSig?: boolean; payment?: bigint } = {}): CommitmentPayload {
    const payment = opts.payment ?? 1000n;
    const { agreement: built } = buildOrderAgreement(BUYER, SELLER, {
        [keyOf("figaro-commerce")]: {
            lineItems: [{ itemId: "item-1", name: "Item", quantity: 1, unitPrice: payment.toString() }],
        },
        ...(d ? { [keyOf("figaro-consent")]: { documents: d.documents } } : {}),
    }, specSource());
    const agreement: Agreement = d ? { ...built, follows: [], provenance: { agreementHash: d.agreementHash, processDesignHash: d.processDesignHash } } : built;
    const commitment: Commitment = {
        processId: `0x${"00".repeat(32)}` as Hex,
        buyer: BUYER,
        seller: SELLER,
        token: CURRENCY,
        payment,
        runningTotal: payment,
        checkoutHash: computeCheckoutHash(agreement),
        salt: 1n,
        commitDeadline: 9_999_999_999n,
    };
    return opts.buyerSig === false
        ? { commitment, agreement }
        : { commitment, agreement, buyerSig: `0x${"22".repeat(65)}` as Hex };
}

function quoteRequestUnder(d: ReturnType<typeof design>): CommitmentPayload {
    return {
        ...payloadUnder(d, { buyerSig: false }),
        quoteRequest: { pricedFields: [{ clause: keyOf("figaro-commerce"), path: "lineItems.0.unitPrice" }] },
    };
}

const named = (h: Hex) => new RegExp(`has not bound assembly ${deriveProcessDesignSlug(h)} \\(${h}\\)`);

describe("every seller accept path reads the seller's own bound assemblies", () => {
    beforeAll(async () => { await primeClauseSpecs(["figaro-commerce", "figaro-consent"]); });
    beforeEach(() => {
        commitSignedOrder.mockClear();
        relayed.mockClear();
        profiles.clear();
        profileReads.length = 0;
    });

    it("acceptOrder counter-signs and broadcasts an order under an assembly the seller binds, reading the seller's own profile", async () => {
        const d = design();
        profiles.set(SELLER.toLowerCase(), profileBinding(d.processDesignHash));
        const { result } = renderHook(() => useOrderCommitmentFlow());
        await expect(result.current.acceptOrder(payloadUnder(d))).resolves.toMatch(/^0x/);
        expect(commitSignedOrder).toHaveBeenCalledTimes(1);
        expect(profileReads).toEqual([SELLER.toLowerCase()]);
    });

    it("acceptOrder runs the caller's beforeBroadcast after the sign and before the broadcast", async () => {
        const d = design();
        profiles.set(SELLER.toLowerCase(), profileBinding(d.processDesignHash));
        callOrder.length = 0;
        const beforeBroadcast = vi.fn(async () => { callOrder.push("approve"); });
        const { result } = renderHook(() => useOrderCommitmentFlow());
        await expect(result.current.acceptOrder(payloadUnder(d), undefined, { beforeBroadcast })).resolves.toMatch(/^0x/);
        expect(callOrder).toEqual(["sign", "approve", "broadcast"]);
    });

    it("acceptOrder broadcasts nothing when beforeBroadcast fails", async () => {
        const d = design();
        profiles.set(SELLER.toLowerCase(), profileBinding(d.processDesignHash));
        const beforeBroadcast = vi.fn(async () => { throw new Error("The bond approval was refused or failed."); });
        const { result } = renderHook(() => useOrderCommitmentFlow());
        await expect(result.current.acceptOrder(payloadUnder(d), undefined, { beforeBroadcast })).rejects.toThrow(/bond approval/);
        expect(commitSignedOrder).not.toHaveBeenCalled();
    });

    it("acceptOrder never runs beforeBroadcast when the terms confirm is declined", async () => {
        const d = design();
        profiles.set(SELLER.toLowerCase(), profileBinding(d.processDesignHash));
        const beforeBroadcast = vi.fn(async () => undefined);
        const { result } = renderHook(() => useOrderCommitmentFlow());
        _setSignPreviewMode_TESTING_ONLY("auto-reject");
        try {
            await expect(result.current.acceptOrder(payloadUnder(d), undefined, { beforeBroadcast })).rejects.toThrow(/canceled/);
        } finally {
            _setSignPreviewMode_TESTING_ONLY("auto-approve");
        }
        expect(beforeBroadcast).not.toHaveBeenCalled();
        expect(commitSignedOrder).not.toHaveBeenCalled();
    });

    it("acceptOrder refuses an order under an assembly the seller has not bound, naming it by slug and full hash", async () => {
        const d = design();
        const other = design();
        profiles.set(SELLER.toLowerCase(), profileBinding(other.processDesignHash));
        const { result } = renderHook(() => useOrderCommitmentFlow());
        await expect(result.current.acceptOrder(payloadUnder(d))).rejects.toThrow(named(d.processDesignHash));
        expect(commitSignedOrder).not.toHaveBeenCalled();
    });

    it("acceptOrder refuses an order whose agreement carries no provenance leaf", async () => {
        const d = design();
        profiles.set(SELLER.toLowerCase(), profileBinding(d.processDesignHash));
        const { result } = renderHook(() => useOrderCommitmentFlow());
        await expect(result.current.acceptOrder(payloadUnder(null))).rejects.toThrow(/names no assembly/);
        expect(commitSignedOrder).not.toHaveBeenCalled();
    });

    it("acceptOrder refuses while the seller's profile cannot be read, and refuses a seller that publishes no profile for that reason", async () => {
        const d = design();
        profiles.set(SELLER.toLowerCase(), "fails");
        const { result } = renderHook(() => useOrderCommitmentFlow());
        await expect(result.current.acceptOrder(payloadUnder(d))).rejects.toThrow(/could not be read/);
        profiles.delete(SELLER.toLowerCase());
        await expect(result.current.acceptOrder(payloadUnder(d))).rejects.toThrow(/publishes no member profile/);
        expect(commitSignedOrder).not.toHaveBeenCalled();
    });

    it("counterSignAndReturn countersigns a race draft under a bound assembly and refuses one under an assembly the seller has not bound", async () => {
        const d = design();
        const other = design();
        profiles.set(SELLER.toLowerCase(), profileBinding(d.processDesignHash));
        const { result } = renderHook(() => useOrderCommitmentFlow());
        await expect(result.current.counterSignAndReturn(payloadUnder(d, { buyerSig: false }))).resolves.toHaveProperty("sellerSig");
        expect(relayed).toHaveBeenCalledTimes(1);
        await expect(result.current.counterSignAndReturn(payloadUnder(other, { buyerSig: false }))).rejects.toThrow(named(other.processDesignHash));
        expect(relayed).toHaveBeenCalledTimes(1);
    });

    it("quoteAndReturn quotes a request under a bound assembly and refuses one under an assembly the seller has not bound", async () => {
        const d = design();
        const other = design();
        profiles.set(SELLER.toLowerCase(), profileBinding(d.processDesignHash));
        const { result } = renderHook(() => useOrderCommitmentFlow());
        await expect(result.current.quoteAndReturn(quoteRequestUnder(d), 700n)).resolves.toHaveProperty("sellerSig");
        expect(relayed).toHaveBeenCalledTimes(1);
        await expect(result.current.quoteAndReturn(quoteRequestUnder(other), 700n)).rejects.toThrow(named(other.processDesignHash));
        expect(relayed).toHaveBeenCalledTimes(1);
    });
});

// The broadcast of a fully signed payload (the /orders ready-to-submit card)
// pulls the seller's bond as accept does, so its allowance is approved the
// same way: after the commit confirm, before the broadcast.
describe("commitOrder approves through the caller's beforeBroadcast, after the commit confirm", () => {
    beforeAll(async () => { await primeClauseSpecs(["figaro-commerce", "figaro-consent"]); });
    beforeEach(() => {
        commitSignedOrder.mockClear();
        callOrder.length = 0;
    });
    const fullySigned = (d: ReturnType<typeof design>): CommitmentPayload => ({ ...payloadUnder(d), sellerSig: `0x${"33".repeat(65)}` as Hex });

    it("runs beforeBroadcast after the confirm and before the broadcast", async () => {
        const d = design();
        const beforeBroadcast = vi.fn(async () => { callOrder.push("approve"); });
        const { result } = renderHook(() => useOrderCommitmentFlow());
        await expect(result.current.commitOrder(fullySigned(d), { beforeBroadcast })).resolves.toMatch(/^0x/);
        expect(callOrder).toEqual(["approve", "broadcast"]);
    });

    it("never runs beforeBroadcast when the commit confirm is declined", async () => {
        const d = design();
        const beforeBroadcast = vi.fn(async () => undefined);
        const { result } = renderHook(() => useOrderCommitmentFlow());
        _setSignPreviewMode_TESTING_ONLY("auto-reject");
        try {
            await expect(result.current.commitOrder(fullySigned(d), { beforeBroadcast })).rejects.toThrow(/canceled/);
        } finally {
            _setSignPreviewMode_TESTING_ONLY("auto-approve");
        }
        expect(beforeBroadcast).not.toHaveBeenCalled();
        expect(commitSignedOrder).not.toHaveBeenCalled();
    });

    it("broadcasts nothing when beforeBroadcast fails", async () => {
        const d = design();
        const beforeBroadcast = vi.fn(async () => { throw new Error("The bond approval was refused or failed."); });
        const { result } = renderHook(() => useOrderCommitmentFlow());
        await expect(result.current.commitOrder(fullySigned(d), { beforeBroadcast })).rejects.toThrow(/bond approval/);
        expect(commitSignedOrder).not.toHaveBeenCalled();
    });
});
