/**
 * The member pages over the registries' and the Core's own data.
 *
 * The joins under test: the members registry's logs, the list of keys' logs
 * and bindings, the documents pinned behind them and the Core's logs → the
 * real `useMemberListings` → the real `MemberDiscovery`; and the same data →
 * the real `useRegisteredCatalogs` and the real `useMemberResolutionHistory`
 * → the real `MemberDetailView` and its resolution history. No hook of the
 * three is doubled. The stand-ins are the node's log read (which decodes a
 * log by the event it was asked for, as a node client does), the node's
 * `bindings` read, its block read and the IPFS transport.
 *
 * What differs on a network differs here: two members are registered and one
 * binds a process design nobody registered; the member under test sold two
 * orders to two buyers in two processes, one of them resolved, and bought one
 * order from another seller; and the Core's logs carry an order between two
 * other wallets.
 */
import React from "react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { encodeEventTopics } from "viem";
import {
    AGREEMENT_KIND,
    EV_ORDER_SELLER,
    PROCESS_DESIGN_KIND,
    canonicalize,
    processDesignHashOf,
    type Hex,
} from "@figaro-protocol/sdk";
import { primeClauseSpecs, referenceAssembly } from "../lib/primeClauseSpecs";
import { orderCommittedLog, orderResolvedLog, word } from "../lib/__fixtures__/coreLogs";

const SELLER = ANVIL_ACCOUNTS[2] as Hex;
const UNANCHORED = ANVIL_ACCOUNTS[4] as Hex;
const BUYER_1 = "0x00000000000000000000000000000000000000b1" as Hex;
const BUYER_2 = "0x00000000000000000000000000000000000000b2" as Hex;
const OTHER_SELLER = "0x00000000000000000000000000000000000000a9" as Hex;
const CURRENCY = `0x${"ab".repeat(20)}` as Hex;
const CORE = "0x2222222222222222222222222222222222222222" as Hex;

const node = vi.hoisted(() => ({
    client: {
        chain: { id: 31337 },
        getBlock: async ({ blockNumber }: { blockNumber: bigint }) => ({ timestamp: 1_700_000_000n + blockNumber }),
    },
}));

vi.mock("wagmi", () => ({
    useAccount: () => ({ address: undefined }),
    useChainId: () => 31337,
    usePublicClient: () => node.client,
}));
vi.mock("@/lib/core/eventCache", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/core/eventCache")>()),
    ...(await import("../support/registryNet")).logReads(),
}));
vi.mock("@/lib/core/contracts", async (importOriginal) =>
    (await import("../support/contractsMock")).contractsMock(await importOriginal<typeof import("@/lib/core/contracts")>(), {
        contracts: { core: "0x2222222222222222222222222222222222222222", batchVerifier: "" },
        batchVerifier: () => null,
        coordinator: () => "0x3333333333333333333333333333333333333333",
    }));
vi.mock("@/lib/registries/contracts", async (importOriginal) =>
    (await import("../support/registryNet")).registryContracts(await importOriginal<typeof import("@/lib/registries/contracts")>()));
vi.mock("@/lib/shared/publicClient", async () => (await import("../support/registryNet")).bindingsClient());
vi.mock("@/lib/shared/ipfsService", async (importOriginal) =>
    (await import("../support/registryNet")).pinnedDocuments(await importOriginal<typeof import("@/lib/shared/ipfsService")>()));

// The pages' other reads, as their own tests stand them in.
vi.mock("@/lib/registries/useClauseSpecs", () => ({ useClauseSpecs: () => ({ loaded: true, version: 0 }) }));
vi.mock("@/hooks/useTokenSymbol", () => ({ useTokenSymbol: () => ({ data: "DNM" }) }));
vi.mock("@/lib/core/useTokenDecimals", async () => (await import("../support/tokenDecimalsMock")).tokenDecimalsMock(0));
vi.mock("@/lib/checkout", () => ({ useCommerce: () => ({ address: undefined }) }));
vi.mock("@/lib/checkout/cartStore", () => ({
    useCartStore: () => ({ items: [], addItem: vi.fn(), removeItem: vi.fn(), clearCart: vi.fn() }),
}));
vi.mock("@/lib/shared/useMounted", () => ({ useMounted: () => true }));
vi.mock("@/app/(app)/discover/_components/useDeviceLocation", () => ({
    useDeviceLocation: () => ({ status: "idle", geohash: null, error: null, request: () => undefined, clear: () => undefined }),
}));
vi.mock("@/components/modules/MemberBrandingModule", () => ({ MemberLogo: () => null }));
vi.mock("@/components/members/MemberAgentIdentity", () => ({ MemberAgentIdentity: () => null }));

import { MemberDiscovery } from "@/app/(app)/discover/_components/MemberDiscovery";
import { MemberDetailView } from "@/app/(app)/s/view/_components/MemberDetailView";
import { ANVIL_ACCOUNTS } from "../anvilAccounts";
import { clearNet, emit, keyRegistered, memberRegistered, net, pin, pinText } from "../support/registryNet";

/** One order as the Core logs it at commit: `OrderCommitted` and its `OrderSeller`. */
function committed(order: { n: number; process: Hex; buyer: Hex; seller: Hex; payment: bigint; block: bigint }) {
    const orderHash = word(0x0bd0 + order.n);
    emit(CORE, "OrderCommitted", orderCommittedLog({
        address: CORE, blockNumber: order.block, orderHash, processId: order.process, buyer: order.buyer, seller: order.seller, payment: order.payment,
    }));
    const topics = encodeEventTopics({ abi: [EV_ORDER_SELLER], eventName: "OrderSeller", args: { orderHash, seller: order.seller } }) as Hex[];
    emit(CORE, "OrderSeller", { address: CORE, topics, data: "0x", blockNumber: order.block, logIndex: 1, transactionHash: orderHash, blockHash: word(Number(order.block)) });
    return orderHash;
}

const stat = (name: string) => screen.getByTestId(`track-stat-${name}`).textContent;

describe("the member pages — the registries' members and the Core's history, read by the real hooks", () => {
    let designHash: Hex;

    beforeAll(async () => {
        await primeClauseSpecs();
    });

    beforeEach(() => {
        cleanup();
        clearNet();

        // The designer's registrations: each agreement, then the process design over them.
        const { assembly, agreements } = referenceAssembly("pos.json");
        let block = 10n;
        for (const [agreementHash, doc] of Object.entries(agreements)) {
            keyRegistered(AGREEMENT_KIND, agreementHash as Hex, pinText(canonicalize(doc)), block++);
        }
        designHash = processDesignHashOf(assembly);
        keyRegistered(PROCESS_DESIGN_KIND, designHash, pinText(canonicalize(assembly)), block++);

        // Two members. The first binds the registered design and names a catalog.
        const catalogURI = pin({
            subjectAddress: SELLER, version: "1",
            items: [{ id: "meal", name: "Meal", price: "5", category: "Goods", available: true }],
        });
        memberRegistered(SELLER, pin({
            name: "Kitchen",
            description: "Warm meals",
            defaultTokenAddress: CURRENCY,
            acceptedTokens: [{ address: CURRENCY, symbol: "DNM", decimals: 0 }],
            processBindings: [{ bindingId: "b1", subjectAddress: SELLER, processDesignHash: designHash, coSellerBindings: [] }],
            catalogURI,
        }), 50n);
        // The second binds a process design the list of keys does not hold.
        memberRegistered(UNANCHORED, pin({
            name: "Ghost",
            defaultTokenAddress: CURRENCY,
            acceptedTokens: [{ address: CURRENCY, symbol: "DNM", decimals: 0 }],
            processBindings: [{ bindingId: "b1", subjectAddress: UNANCHORED, processDesignHash: word(0x77), coSellerBindings: [] }],
        }), 51n);

        // The Core's history. The member sold two orders, in two processes, to two buyers.
        const sold1 = committed({ n: 1, process: word(0xa1), buyer: BUYER_1, seller: SELLER, payment: 300n, block: 60n });
        committed({ n: 2, process: word(0xa2), buyer: BUYER_2, seller: SELLER, payment: 200n, block: 61n });
        // It bought one order from another seller.
        committed({ n: 3, process: word(0xa3), buyer: SELLER, seller: OTHER_SELLER, payment: 40n, block: 62n });
        // An order between two other wallets.
        committed({ n: 4, process: word(0xa4), buyer: BUYER_1, seller: OTHER_SELLER, payment: 9n, block: 63n });
        // The first process resolved; so did the strangers' one.
        emit(CORE, "OrderResolved", orderResolvedLog({ address: CORE, blockNumber: 70n, orderHash: sold1, processId: word(0xa1) }));
        emit(CORE, "OrderResolved", orderResolvedLog({ address: CORE, blockNumber: 71n, orderHash: word(0x0bd4), processId: word(0xa4) }));
    });

    it("/discover lists every member with a live stake, the one whose bound process design is not registered included, with a member's completed processes", async () => {
        render(<MemberDiscovery />);
        await waitFor(() => expect(screen.getByText("Kitchen")).toBeInTheDocument(), { timeout: 5000 });
        expect(screen.getByText("2 members shown of 2 total.")).toBeInTheDocument();
        expect(screen.getByText("Ghost")).toBeInTheDocument();
        expect(screen.getAllByTestId("member-card")).toHaveLength(2);
        const record = await screen.findByTestId("card-track-record", undefined, { timeout: 5000 });
        expect(record.textContent).toBe("1 processes completed on the public graph");
    });

    it("/discover shows no member and no count when the node refuses the log read", async () => {
        net.logsFail = true;
        render(<MemberDiscovery />);
        await new Promise((r) => setTimeout(r, 300));
        expect(screen.queryByText("Kitchen")).toBeNull();
        expect(screen.queryByText(/members? shown of/)).toBeNull();
        expect(screen.queryByTestId("discover-empty-cta")).toBeNull();
    });

    it("/s/view shows the member's catalog from its pinned document and its history from the Core's logs", async () => {
        render(<MemberDetailView sellerAddress={SELLER} />);
        await waitFor(() => expect(screen.getByTestId("catalog-item-meal")).toBeInTheDocument(), { timeout: 5000 });
        expect(screen.getByTestId("member-detail-view").textContent).toContain("Kitchen");
        await waitFor(() => expect(screen.getByTestId("track-stat-completed")).toBeInTheDocument(), { timeout: 5000 });
        expect(stat("completed")).toBe("1");
        expect(stat("active")).toBe("2");
        expect(stat("orders-sold")).toBe("2");
        expect(stat("orders-bought")).toBe("1");
        expect(stat("buyers-served")).toBe("2");
        expect(stat("sellers-used")).toBe("1");
        // The value it transacted as seller: its two orders' payments, and no other order's.
        expect(screen.getByTestId("track-record-value").textContent).toContain("500");
    });
});
