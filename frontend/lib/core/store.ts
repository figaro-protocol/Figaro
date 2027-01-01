import { create } from "zustand";
import { calculateBonds, orderToCommitment, OrderState, type Commitment, type Order as SdkOrder, type ResolutionUniverse } from "@figaro-protocol/sdk";

// Re-export so existing consumers keep working
export { OrderState };

// ---------------------------------------------------------------------------
// Domain types (exported for use in hooks, components, tests)
// ---------------------------------------------------------------------------

// The UI projection of the SDK `Order` (@figaro-protocol/sdk), derived from
// it so a field the SDK adds shows up here: the SDK's own fields, less the
// ones whose type differs, plus UI-derived fields (bonds, topology edges,
// resolvedAt). Why each differing field differs:
//   - orderHash, processId, buyer, seller: plain strings, since the designer's
//     drafts and the page's own route params carry them before any is checked
//     as hex;
//   - token, checkoutHash, blockNumber: optional, since a designer draft has
//     no committed token, no agreement root and no block.
type SdkOrderLoosened = "orderHash" | "processId" | "buyer" | "seller" | "token" | "checkoutHash" | "blockNumber";
export type Order = Omit<SdkOrder, SdkOrderLoosened> & {
    /** bytes32 commitment hash (content-addressed from EIP-712 struct). */
    orderHash: string;
    processId: string; // bytes32 from contract
    buyer: string;
    seller: string;
    token?: string;          // ERC-20 token address (from OrderCommitted event)
    checkoutHash?: string;  // bytes32 — opaque off-chain agreement ref
    /** Design-time first-class topology edges: the orders this order follows —
     *  the process design entry's `follows`. Set by the designer when edges
     *  are drawn, so topology is read straight from the order and never
     *  recovered by loading its agreement. Undefined for runtime/chain orders,
     *  whose topology lives in the committed agreement's topology leaf
     *  (`Agreement.follows`, reconstructed off-chain). */
    follows?: string[];
    /** Computed: 2 × runningTotal. Not carried directly on FigaroCore event. */
    sellerBond: bigint;
    /** Computed: 2 × payment. Not carried directly on FigaroCore event. */
    buyerBond: bigint;
    /** Block number when OrderCommitted was mined. */
    blockNumber?: number;
    /** Event-derived: block.timestamp from OrderResolved (seconds). */
    resolvedAt?: number;
};

/**
 * Project the SDK fold's `Order` (what `reconstruct`/`Topology` build from
 * OrderCommitted/OrderResolved) into the UI shape above — the ONE mapping
 * every log-fed hook shares. Bonds are derived by the SDK's FigaroCore math
 * (never read from args that don't exist, never a re-implemented 2× rule).
 * What the fold read of the resolution is carried where it was read: that the
 * process is resolved, and the payouts of the order's own event.
 */
export function orderFromSdk(order: SdkOrder): Order {
    // Destructured, NOT spread — calculateBonds also returns totalLocked,
    // which must not ride along as an extra bigint field on the Order.
    const { sellerBond, buyerBond } = calculateBonds(order.runningTotal, order.payment);
    return {
        orderHash: order.orderHash,
        processId: order.processId,
        buyer: order.buyer,
        seller: order.seller,
        token: order.token,
        checkoutHash: order.checkoutHash,
        payment: order.payment,
        runningTotal: order.runningTotal,
        state: order.state,
        sellerBond,
        buyerBond,
        salt: order.salt,
        commitDeadline: order.commitDeadline,
        blockNumber: order.blockNumber,
        ...(order.processResolved ? { processResolved: true } : {}),
        ...(order.processResolutionUnread ? { processResolutionUnread: true } : {}),
        ...(order.sellerPayout !== undefined ? { sellerPayout: order.sellerPayout } : {}),
        ...(order.buyerPayout !== undefined ? { buyerPayout: order.buyerPayout } : {}),
        ...(order.path ? { path: order.path } : {}),
    };
}

/**
 * A committed order as the chain's own row: the nine fields its
 * `OrderCommitted` carries (the SDK's `orderToCommitment`) and the order hash
 * it names. Null for an order with no token or no `checkoutHash`, which a
 * designer's draft is and no committed order is. The one place the site's
 * looser `Order` is read as a commitment.
 */
export function committedRow(order: Order): (Commitment & { orderHash: string }) | null {
    if (!order.token || !order.checkoutHash) return null;
    return { ...orderToCommitment(order as Commitment), orderHash: order.orderHash };
}

interface ProcessInfo {
    id: string; // bytes32
    orderHashes: string[];
    buyer: string;
    totalValue: bigint;
    totalPayment: bigint;
    resolved: boolean;
    createdAt: number;
}

// ---------------------------------------------------------------------------
// Zustand store — UI-only ephemeral state.
// On-chain order state lives in useProcessOrders (event-based).
// Contract and token addresses come from build-time env vars (CONTRACTS in
// lib/core/contracts.ts) — there is no factory; the singleton addresses are
// baked in at build time and must not be stored here.
// ---------------------------------------------------------------------------

interface OrderStore {
    /** The processId currently displayed in the graph. Set after firstOrder succeeds
     *  (receipt parser) or when the user picks one from ProcessList.  Completely
     *  independent of the create-order form — the form always creates a NEW process. */
    viewedProcessId: string | null;

    /** Incremented whenever a confirmed TX should trigger a fresh getLogs re-scan
     *  in useProcessOrders. Lets any component force a reload without a processId change. */
    processReloadKey: number;

    setViewedProcessId: (id: string | null) => void;
    bumpProcessReload: () => void;
    clear: () => void;
}

export const useOrderStore = create<OrderStore>()((set) => ({
    viewedProcessId: null,
    processReloadKey: 0,
    setViewedProcessId: (id) => set({ viewedProcessId: id }),
    bumpProcessReload: () => set((s) => ({ processReloadKey: s.processReloadKey + 1 })),
    clear: () => set({ viewedProcessId: null }),
}));

