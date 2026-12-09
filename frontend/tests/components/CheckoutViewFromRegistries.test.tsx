/**
 * CheckoutView over the registries' own data.
 *
 * The join under test: the members registry's logs, the list of keys' logs
 * and bindings, and the documents pinned behind them → the real
 * `useRegisteredCatalogs` and the real `useMemberBoundAssemblies` → the real
 * `CheckoutView`. Neither hook is doubled. The only stand-ins are the node's
 * log read, the node's `bindings` read and the IPFS transport, each answering
 * with what the network would hold: encoded logs, the list's binding row, and
 * documents served under the CID of their own bytes.
 *
 * The values that differ on a network differ here: the seller is not the
 * designer, the process design's key is not an agreement's key, and the
 * seller's profile, its catalog and the process design are three documents.
 */
import React from "react";
import { createHash } from "node:crypto";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { encodeAbiParameters, encodeEventTopics } from "viem";
import {
    AGREEMENT_KIND,
    KEY_REGISTRY_ABI,
    MEMBERS_REGISTRY_ABI,
    PROCESS_DESIGN_KIND,
    canonicalize,
    processDesignHashOf,
    type Hex,
} from "@figaro-protocol/sdk";
import { primeClauseSpecs, referenceAssembly } from "../lib/primeClauseSpecs";
import { present } from "@/lib/shared/networkRead";
import { ZERO_ADDRESS } from "@/lib/shared/evm";

const SELLER = "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC" as Hex;
const DESIGNER = "0x90F79bf6EB2c4f870365E785982E1f101E93b906" as Hex;
const CURRENCY = `0x${"ab".repeat(20)}` as Hex;
const KEY_REGISTRY = "0x00000000000000000000000000000000000a9e01" as Hex;
const MEMBERS_REGISTRY = "0x1111111111111111111111111111111111111111" as Hex;

type EncodedLog = {
    blockNumber: bigint; logIndex: number; data: Hex; topics: [Hex, ...Hex[]];
    eventName?: string; args?: Record<string, unknown>;
};

const net = vi.hoisted(() => ({
    client: { chain: { id: 31337 } },
    /** The logs each contract emitted, by `<address>:<event name>`. */
    logs: new Map<string, unknown[]>(),
    /** The list of keys' `bindings(kind, key)` rows, by `<kind>:<key>`. */
    bindings: new Map<string, readonly [string, bigint, boolean, string]>(),
    /** The pinned documents, by CID. */
    served: new Map<string, string>(),
    cart: [] as unknown[],
}));

vi.mock("wagmi", () => ({
    useAccount: () => ({ address: undefined }),
    useChainId: () => 31337,
    usePublicClient: () => net.client,
    // No wallet client: the order flow's HandoffMessage signer is then null.
    useWalletClient: () => ({ data: undefined }),
}));
vi.mock("@/lib/core/eventCache", async (importOriginal) => {
    const logsOf = async (_chainId: unknown, opts: { address: string; eventName: string }) =>
        net.logs.get(`${opts.address.toLowerCase()}:${opts.eventName}`) ?? [];
    return {
        ...(await importOriginal<typeof import("@/lib/core/eventCache")>()),
        cachedGetLogs: logsOf,
        cachedGetContractEvents: logsOf,
    };
});
vi.mock("@/lib/registries/contracts", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@/lib/registries/contracts")>();
    return {
        ...actual,
        REGISTRY_CONTRACTS: { keyRegistry: "0x00000000000000000000000000000000000a9e01", membersRegistry: "0x1111111111111111111111111111111111111111" },
        getKeyRegistry: () => "0x00000000000000000000000000000000000a9e01",
        getMembersRegistry: () => "0x1111111111111111111111111111111111111111",
    };
});
vi.mock("@/lib/shared/publicClient", () => ({
    publicClient: {
        chain: { id: 31337 },
        readContract: async ({ args }: { args: [string, string] }) =>
            net.bindings.get(`${args[0].toLowerCase()}:${args[1].toLowerCase()}`)
            ?? [ZERO_ADDRESS, 0n, false, ""],
    },
}));
vi.mock("@/lib/shared/ipfsService", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@/lib/shared/ipfsService")>();
    const fetchPinned = async (u: string) => {
        for (const [cid, body] of net.served) {
            if (u.includes(cid)) return new Response(body, { status: 200 });
        }
        return new Response("not found", { status: 404 });
    };
    return {
        ...actual,
        fetchCappedBinary: (url: string, options?: Parameters<typeof actual.fetchCappedBinary>[1]) =>
            actual.fetchCappedBinary(url, { ...options, fetch: fetchPinned }),
        fetchCappedContent: (url: string, options?: Parameters<typeof actual.fetchCappedContent>[1]) =>
            actual.fetchCappedContent(url, { ...options, fetch: fetchPinned }),
    };
});

// The rest of the page's reads, as `CheckoutSignReadStates.test.tsx` stands them in.
vi.mock("@/lib/registries/useClauseSpecs", () => ({ useClauseSpecs: () => ({ loaded: true, version: 0 }) }));
vi.mock("@/hooks/useTokenSymbol", () => ({ useTokenSymbol: () => ({ data: "DNM" }) }));
vi.mock("@/lib/core/useTokenDecimals", async () => (await import("../support/tokenDecimalsMock")).tokenDecimalsMock(18));
vi.mock("@/lib/core/useTokenBalance", () => ({ default: () => ({ read: present(10n ** 30n), refetch: () => undefined }) }));
vi.mock("@/lib/core/useTokenApproval", () => ({ default: () => ({ needsApproval: () => false }) }));
vi.mock("@/lib/checkout", () => ({
    useCommerce: () => ({ address: undefined }),
    useCheckout: () => ({
        decimals: 18, decimalsReady: true, balance: undefined, needsAuthorization: () => false, authorize: vi.fn(),
        authorization: { isPending: false, isConfirming: false, isSuccess: false, isError: false },
        signRoot: vi.fn(), signAndShare: vi.fn(),
        order: { step: "idle", error: null, payload: null },
    }),
}));
vi.mock("@/lib/checkout/cartStore", () => ({ useCartStore: () => ({ items: net.cart }) }));
vi.mock("@/lib/checkout/dispatchRace", () => ({ useDispatchRace: () => ({ result: null }), postToAgentEndpoint: vi.fn() }));
vi.mock("@/hooks/useApproveThenAct", () => ({ useApproveThenAct: () => ({ runWithApproval: vi.fn() }) }));
vi.mock("@/hooks/useConnectInjected", () => ({ useConnectInjected: () => vi.fn() }));
vi.mock("@/components/runtime/DispatchRacePanel", () => ({ DispatchRacePanel: () => null }));
vi.mock("@/components/runtime/SellerCatalogPicker", () => ({ SellerCatalogPicker: () => null }));
vi.mock("@/components/runtime/CommitmentSharePanel", () => ({ CommitmentSharePanel: () => null }));

import { CheckoutView } from "@/app/(app)/s/checkout/_components/CheckoutView";

/** Pins `text` and returns the URI a registrant records for it: the CID of its own bytes. */
function pinText(text: string): string {
    const cid = `f01551220${createHash("sha256").update(text).digest("hex")}`;
    net.served.set(cid, text);
    return `ipfs://${cid}`;
}
const pin = (body: unknown) => pinText(JSON.stringify(body));

function emit(address: Hex, eventName: string, log: EncodedLog) {
    const key = `${address.toLowerCase()}:${eventName}`;
    net.logs.set(key, [...(net.logs.get(key) ?? []), log]);
}

function memberRegistered(member: Hex, metadataURI: string, blockNumber: bigint) {
    const topics = encodeEventTopics({ abi: MEMBERS_REGISTRY_ABI, eventName: "MemberRegistered", args: { member } } as Parameters<typeof encodeEventTopics>[0]) as EncodedLog["topics"];
    emit(MEMBERS_REGISTRY, "MemberRegistered", { blockNumber, logIndex: 0, topics, data: encodeAbiParameters([{ type: "string" }], [metadataURI]) });
}

/** One entry of the list of keys: its `Registered` log and its `bindings` row. */
function keyRegistered(kind: Hex, key: Hex, contentURI: string, blockNumber: bigint) {
    const args = { kind, key, registeredBy: DESIGNER };
    const topics = encodeEventTopics({ abi: KEY_REGISTRY_ABI, eventName: "Registered", args } as Parameters<typeof encodeEventTopics>[0]) as EncodedLog["topics"];
    emit(KEY_REGISTRY, "Registered", {
        blockNumber, logIndex: 0, topics, data: encodeAbiParameters([{ type: "string" }], [contentURI]),
        eventName: "Registered", args: { ...args, contentURI },
    });
    net.bindings.set(`${kind.toLowerCase()}:${key.toLowerCase()}`, [DESIGNER, blockNumber, false, contentURI]);
}

function keyWithdrawn(kind: Hex, key: Hex, blockNumber: bigint) {
    const args = { kind, key, registeredBy: DESIGNER };
    const topics = encodeEventTopics({ abi: KEY_REGISTRY_ABI, eventName: "DepositWithdrawn", args } as Parameters<typeof encodeEventTopics>[0]) as EncodedLog["topics"];
    emit(KEY_REGISTRY, "DepositWithdrawn", {
        blockNumber, logIndex: 0, topics, data: encodeAbiParameters([{ type: "uint256" }], [1n]),
        eventName: "DepositWithdrawn", args: { ...args, amount: 1n },
    });
}

const CART_LINE = { sellerId: SELLER.toLowerCase(), catalogItemId: "meal", name: "Meal", price: "5", quantity: 1 };

describe("CheckoutView — the seller's catalog and bound process design, read from the registries", () => {
    let designHash: Hex;

    beforeAll(async () => {
        await primeClauseSpecs();
    });

    beforeEach(() => {
        cleanup();
        net.logs.clear();
        net.bindings.clear();
        net.served.clear();
        net.cart = [CART_LINE];

        // The designer's registrations: each agreement, then the process design over them.
        const { assembly, agreements } = referenceAssembly("pos.json");
        let block = 10n;
        for (const [agreementHash, doc] of Object.entries(agreements)) {
            keyRegistered(AGREEMENT_KIND, agreementHash as Hex, pinText(canonicalize(doc)), block++);
        }
        designHash = processDesignHashOf(assembly);
        keyRegistered(PROCESS_DESIGN_KIND, designHash, pinText(canonicalize(assembly)), block++);

        // The seller's registration: a profile that binds the design and names a catalog.
        const catalogURI = pin({
            subjectAddress: SELLER, version: "1",
            items: [{ id: "meal", name: "Meal", price: "5", category: "Goods", available: true }],
        });
        memberRegistered(SELLER, pin({
            name: "Kitchen",
            defaultTokenAddress: CURRENCY,
            acceptedTokens: [{ address: CURRENCY, symbol: "DNM", decimals: 18 }],
            processBindings: [{ bindingId: "b1", subjectAddress: SELLER, processDesignHash: designHash, coSellerBindings: [] }],
            catalogURI,
        }), 50n);
    });

    it("names the seller from its profile and offers the process design its profile binds", async () => {
        render(<CheckoutView sellerAddress={SELLER} />);
        const method = await waitFor(() => screen.getByTestId("method-static"), { timeout: 5000 });
        expect(screen.getByTestId("checkout-view").textContent).toMatch(/Order from Kitchen/);
        // The page labels the method by the slug of the process design's own key.
        expect(method.getAttribute("data-method")).toBe(`asm-${designHash.slice(2, 18)}`);
        expect(screen.getByTestId("checkout-agreement-terms")).toBeTruthy();
    });

    it("offers no method once the designer has withdrawn the process design's stake; the member, whose own stake is live, is still found", async () => {
        keyWithdrawn(PROCESS_DESIGN_KIND, designHash, 90n);
        const { container } = render(<CheckoutView sellerAddress={SELLER} />);
        await waitFor(() => expect(screen.getByTestId("checkout-view")).toBeTruthy(), { timeout: 5000 });
        expect(screen.queryByTestId("method-static")).toBeNull();
        expect(container.textContent ?? "").not.toMatch(/No member page for/);
    });

    it("renders nothing when the process design's pinned document is not the one its key names", async () => {
        const { assembly } = referenceAssembly("pos.json");
        const uri = net.bindings.get(`${PROCESS_DESIGN_KIND.toLowerCase()}:${designHash.toLowerCase()}`)![3];
        net.served.set(uri.slice("ipfs://".length), canonicalize({ ...assembly, agreements: [] }));
        render(<CheckoutView sellerAddress={SELLER} />);
        await waitFor(() => expect(screen.getByTestId("checkout-view")).toBeTruthy(), { timeout: 5000 });
        expect(screen.queryByTestId("method-static")).toBeNull();
        expect(screen.queryByTestId("checkout-agreement-terms")).toBeNull();
    });
});
