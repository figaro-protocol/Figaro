/**
 * A two-order process for the readers that name a process's root. The root
 * is the order whose `runningTotal` equals its `payment`, as the
 * `OrderCommitted` event carries it on both paths; the sub-order's cumulative
 * value is the root's payment plus its own. The sub-order's hash sorts
 * before the root's, so a reader that takes "the first order with no edges"
 * names the sub-order. Each agreement carries a stranger's modality clause,
 * served from memory, whose spec marks its field under a name of its own
 * (`block.runtime.modality`), so a reader that shows the root's modality
 * shows the root's value. Each order's `checkoutHash` is the merkle root of
 * the agreement the reader is handed for it, as a commit binds it: a reader
 * takes an order's edges only from an agreement that hashes to it.
 */
import { computeCheckoutHash, type Agreement } from "@figaro-protocol/sdk";
import { pinSpec } from "./primeClauseSpecs";
import { loadPinned } from "../support/pinnedSpec";
import { leafAgreement } from "../support/leafAgreement";
import { OrderState, type Order } from "@/lib/core/store";
import type { ProcessSummary } from "@/lib/core/walletProcessQueries";

export const BUYER = "0x1111111111111111111111111111111111111111";
export const ROOT_SELLER = "0x2222222222222222222222222222222222222222";
export const SUB_SELLER = "0x5555555555555555555555555555555555555555";
export const PROCESS = `0x${"ab".repeat(32)}`;
/** Sorts after the sub-order's hash. */
export const ROOT_HASH = `0x${"02".repeat(32)}`;
export const SUB_HASH = `0x${"01".repeat(32)}`;

const MODALITY_SPEC = {
    clauseId: "test-modality",
    version: 1,
    title: "Modality",
    description: "One single-select modality value.",
    fields: [{ name: "servedAs", type: "string", required: true }],
    stages: {},
    block: { design: { article: "coordination" }, runtime: { modality: "servedAs" } },
};
const pinned = pinSpec(MODALITY_SPEC);

/** Serve the modality spec to the spec cache, as the registry read does. */
export async function loadModalitySpec(): Promise<void> {
    await loadPinned(pinned, "mem://test-modality");
}

const agreementOf = (seller: `0x${string}`, modality: string, follows?: Agreement["follows"]): Agreement =>
    leafAgreement({ buyer: BUYER, seller }, follows, [{ clause: pinned.clauseKey, data: { servedAs: modality } }]);

export const ROOT_MODALITY = "root-modality";
export const SUB_MODALITY = "sub-order-modality";

const ROOT_AGREEMENT = agreementOf(ROOT_SELLER, ROOT_MODALITY, []);
const SUB_NO_LEAF = agreementOf(SUB_SELLER, SUB_MODALITY);
const SUB_EMPTY_LEAF = agreementOf(SUB_SELLER, SUB_MODALITY, []);
const ROOT_CHECKOUT = computeCheckoutHash(ROOT_AGREEMENT);

const base = {
    processId: PROCESS,
    buyer: BUYER,
    token: `0x${"33".repeat(20)}`,
    state: OrderState.Active,
    salt: 1n,
    commitDeadline: 0n,
};

export const rootOrder: Order = {
    ...base,
    orderHash: ROOT_HASH,
    seller: ROOT_SELLER,
    payment: 3n,
    runningTotal: 3n,
    sellerBond: 6n,
    buyerBond: 6n,
    checkoutHash: ROOT_CHECKOUT,
};

/** The sub-order committed over the agreement of the case: with no topology
 *  leaf (also where the agreement is not loaded), or with an empty one. */
export const subOrderFor = (sub: SubOrderAgreement): Order => ({
    ...base,
    orderHash: SUB_HASH,
    seller: SUB_SELLER,
    payment: 2n,
    runningTotal: 5n,
    sellerBond: 10n,
    buyerBond: 4n,
    checkoutHash: computeCheckoutHash(sub === "empty-leaf" ? SUB_EMPTY_LEAF : SUB_NO_LEAF),
});

/** The sub-order whose agreement carries no topology leaf. */
export const subOrder: Order = subOrderFor("no-leaf");

/** How the sub-order's agreement reaches the reader. */
export type SubOrderAgreement =
    /** Read, and carrying no topology leaf. */
    | "no-leaf"
    /** Not in the map: a failed read and a read in flight leave no entry. */
    | "not-loaded"
    /** Read, and its leaf is the empty list. */
    | "empty-leaf";

export const SUB_ORDER_CASES: SubOrderAgreement[] = ["no-leaf", "not-loaded", "empty-leaf"];

/** The agreements map a reader is handed, keyed by checkout hash. */
export function agreementsFor(sub: SubOrderAgreement): Map<string, Agreement> {
    const map = new Map<string, Agreement>([[ROOT_CHECKOUT, ROOT_AGREEMENT]]);
    if (sub === "no-leaf") map.set(computeCheckoutHash(SUB_NO_LEAF), SUB_NO_LEAF);
    if (sub === "empty-leaf") map.set(computeCheckoutHash(SUB_EMPTY_LEAF), SUB_EMPTY_LEAF);
    return map;
}

export const summary: ProcessSummary = {
    processId: PROCESS,
    orderCount: 2,
    hasActive: true,
    createdAt: 0,
    orders: [],
};

/** The root order committed alone, over a made-up checkout hash: for the
 *  readers that derive an order's cards from the agreements map they are
 *  handed and never check an agreement against the order's hash. */
export const LONE_HASH = `0x${"cd".repeat(32)}`;
export const LONE_CHECKOUT = `0x${"ef".repeat(32)}`;
export const loneOrder: Order = { ...rootOrder, orderHash: LONE_HASH, checkoutHash: LONE_CHECKOUT };
export const loneSummary: ProcessSummary = { ...summary, orderCount: 1 };
