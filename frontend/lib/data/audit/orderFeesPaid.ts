/**
 * The order fee each order's commit paid, for the audit and evidence reports.
 *
 * The fee is ETH the commit's sender paid beside the commit, in one Multicall3
 * transaction (`docs/DESIGN_DECISIONS.md` § 62). Its transfers leave no event,
 * so a report reads it where the commit is: log → transactionHash →
 * getTransaction → the bundle's calldata (`orderFeePaidIn`), the walk
 * `signatureVerdicts.ts` makes for the signatures. A report states what a
 * party paid, to which addresses; the fee's rule is told elsewhere.
 *
 * On the batch path the fee is paid in the transaction that lands the batch,
 * through the relay operator's own account. This reader does not read that
 * transaction, and names each batched order's fee as unread.
 */
import { formatEther } from "viem";
import { orderFeePaidIn, type OrderFeePaid } from "@figaro-protocol/sdk";
import type { Unread } from "@figaro-protocol/sdk/derive";
import { getBatchVerifier } from "@/lib/core/contracts";
import { getAllOrderCommitted, getStringArg } from "@/lib/core/indexer";
import { openHistoryView, type HistoryView } from "@/lib/core/eventCache";
import { hexEqual } from "@/lib/shared/evm";

type Hex = `0x${string}`;

/** The one read this module makes of a transaction. */
export interface TransactionReader {
    getTransaction(args: { hash: Hex }): Promise<{ from: Hex; to: Hex | null; input: Hex }>;
}

const BATCHED = "the order was committed in a batch, whose fee is paid in the transaction that landed the batch; this report does not read it";

/** Why a batched order's fee is not in a report. */
export function batchedOrderFeeUnread(orderHash: string): Unread {
    return { part: `Order fee of order ${orderHash}`, orderHash, reason: BATCHED };
}

/**
 * The fee the direct-path commit in `transactionHash` paid: null when that
 * transaction carried none (a commit sent to the Core itself, or through
 * another contract). A failed read is pushed to `missing` and gives null.
 */
export async function readOrderFeePaid(
    client: TransactionReader,
    transactionHash: Hex,
    orderHash: string,
    missing: Unread[],
): Promise<OrderFeePaid | null> {
    try {
        const tx = await client.getTransaction({ hash: transactionHash });
        return orderFeePaidIn(tx);
    } catch {
        missing.push({
            part: `Order fee of order ${orderHash}`,
            orderHash,
            reason: `the read of its commit transaction ${transactionHash} failed, so no fee is shown; the order may have paid one`,
        });
        return null;
    }
}

/** The fee as a timeline's details show it: the amount in ETH, who paid it,
 *  and each transfer. Empty for a commit that carried none. */
export function orderFeeDetails(paid: OrderFeePaid | null): Record<string, string> {
    if (!paid) return {};
    return {
        orderFee: `${formatEther(paid.fee)} ETH`,
        orderFeePaidBy: paid.payer,
        orderFeePaidTo: paid.transfers.map((t) => `${t.to} ${formatEther(t.value)} ETH`).join("; "),
    };
}

/** What `readOrderFeesPaid` found. */
export interface OrderFeesPaid {
    /** Lowercased order hash → the fee its commit paid. An order whose commit
     *  carried none has no entry. */
    byOrder: Map<string, OrderFeePaid>;
    /** Each fee that could not be read, and why. */
    missing: Unread[];
}

/**
 * The fees the commits of `orderHashes` paid, on the page's own deployment.
 * A failed scan of the commit events rejects; a failed read of one
 * transaction is named in `missing`.
 */
export async function readOrderFeesPaid(
    chainId: number,
    orderHashes: readonly string[],
    options: { view?: HistoryView } = {},
): Promise<OrderFeesPaid> {
    const view = options.view ?? (await openHistoryView());
    const all = await getAllOrderCommitted(chainId, { view });
    const verifier = getBatchVerifier();
    const byOrder = new Map<string, OrderFeePaid>();
    const missing: Unread[] = [];
    for (const orderHash of orderHashes) {
        const log = all.find((l) => hexEqual(getStringArg(l, "orderHash"), orderHash));
        if (!log?.transactionHash) continue;
        if (verifier && hexEqual(log.address as string, verifier)) {
            missing.push(batchedOrderFeeUnread(orderHash));
            continue;
        }
        const paid = await readOrderFeePaid(view.client as unknown as TransactionReader, log.transactionHash as Hex, orderHash, missing);
        if (paid) byOrder.set(orderHash.toLowerCase(), paid);
    }
    return { byOrder, missing };
}

/** `orders` with each one's fee attached, as the statements read it
 *  (`StatementOrder.orderFee`). */
export function withOrderFees<T extends { orderHash: string }>(
    orders: readonly T[],
    fees: OrderFeesPaid["byOrder"],
): (T & { orderFee?: { payer: string; amount: bigint } })[] {
    return orders.map((o) => {
        const paid = fees.get(o.orderHash.toLowerCase());
        return paid ? { ...o, orderFee: { payer: paid.payer, amount: paid.fee } } : { ...o };
    });
}
