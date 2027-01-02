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
 * the relay operator's call to its own account, which pays three transfers
 * for each order in the order of the commits. This reader takes each order's
 * by its place among the verifier's commit events of that transaction
 * (`batchOrderFeesPaidIn`). A batch landed by a transaction of another layout,
 * a relay built from other source, has its fees named as unread, with the
 * reason. The order's share of the batch's gas, which the operator keeps, is
 * no part of the fee.
 */
import { parseEventLogs } from "viem";
import { EV_ORDER_COMMITTED, batchOrderFeesPaidIn, orderFeePaidIn, type OrderFeePaid } from "@figaro-protocol/sdk";
import type { Unread } from "@figaro-protocol/sdk/derive";
import { committedOrderLog, getAllOrderCommitted } from "@/lib/core/indexer";
import { openHistoryView, type HistoryView } from "@/lib/core/eventCache";
import { hexEqual } from "@/lib/shared/evm";
import { nativeAmountWithSymbol } from "@/lib/shared/nativeAmount";

type Hex = `0x${string}`;

/** The reads this module makes of a transaction: the transaction itself and,
 *  for one that landed a batch, the logs of its receipt. */
export interface TransactionReader {
    getTransaction(args: { hash: Hex }): Promise<{ from: Hex; to: Hex | null; input: Hex }>;
    getTransactionReceipt(args: { hash: Hex }): Promise<{ logs: readonly { address: Hex; topics: readonly Hex[]; data: Hex }[] }>;
}

/** What one transaction that landed a batch holds: each commit's order hash,
 *  in the order of the verifier's `OrderCommitted` logs, and what the
 *  transaction paid for each. */
interface Landing {
    orderHashes: string[];
    paid: ReturnType<typeof batchOrderFeesPaidIn>;
}

/** The batch path's reads of one pass over a report: the verifier whose
 *  commit events name the batched orders, and each landing transaction read
 *  once, however many of the report's orders it committed. */
export interface BatchLandings {
    verifier: Hex;
    read: Map<string, Promise<Landing>>;
}

/** The reads of one pass, none made yet. */
export const batchLandings = (verifier: Hex): BatchLandings => ({ verifier, read: new Map() });

/** The landing transaction `transactionHash`, read once a pass through `batch`. */
function landingOf(client: TransactionReader, transactionHash: Hex, batch: BatchLandings): Promise<Landing> {
    const key = transactionHash.toLowerCase();
    let landing = batch.read.get(key);
    if (!landing) {
        landing = (async () => {
            const [tx, receipt] = await Promise.all([client.getTransaction({ hash: transactionHash }), client.getTransactionReceipt({ hash: transactionHash })]);
            const commits = parseEventLogs({ abi: [EV_ORDER_COMMITTED], logs: receipt.logs as never })
                .filter((log) => hexEqual(log.address, batch.verifier))
                .map((log) => log.args);
            return { orderHashes: commits.map((c) => c.orderHash), paid: batchOrderFeesPaidIn(tx, batch.verifier, commits) };
        })();
        batch.read.set(key, landing);
    }
    return landing;
}

/**
 * The fee the commit in `transactionHash` paid: null when that transaction
 * carried none (a commit sent to the Core itself or through another contract,
 * a batch landed by the `settleBatch` call alone). `batch` is given for a
 * batched order, whose transaction is the one that landed its batch; without
 * it the order is a direct-path one. A failed read, and a landing transaction
 * of a layout this report does not read, are pushed to `missing` and give
 * null.
 */
export async function readOrderFeePaid(
    client: TransactionReader,
    transactionHash: Hex,
    orderHash: string,
    missing: Unread[],
    batch?: BatchLandings,
): Promise<OrderFeePaid | null> {
    const part = `Order fee of order ${orderHash}`;
    try {
        if (!batch) {
            const paid = orderFeePaidIn(await client.getTransaction({ hash: transactionHash }));
            if (paid === null || !("unread" in paid)) return paid;
            missing.push({ part, orderHash, reason: `${paid.unread}; the transaction is ${transactionHash}` });
            return null;
        }
        const { orderHashes, paid } = await landingOf(client, transactionHash, batch);
        const at = orderHashes.findIndex((h) => hexEqual(h, orderHash));
        const read = at < 0 ? { unread: "the receipt of the transaction that landed its batch holds no commit event of this order" } : paid;
        if (read === null) return null;
        if ("fees" in read) return read.fees[at];
        missing.push({ part, orderHash, reason: `${read.unread}; the transaction is ${transactionHash}` });
        return null;
    } catch {
        missing.push({
            part,
            orderHash,
            reason: `the read of its commit transaction ${transactionHash} failed, so no fee is shown; the order may have paid one`,
        });
        return null;
    }
}

/** The fee as a timeline's details show it: the amount in the
 *  chain's native token, who paid it,
 *  and each transfer. Empty for a commit that carried none. */
export function orderFeeDetails(paid: OrderFeePaid | null): Record<string, string> {
    if (!paid) return {};
    return {
        orderFee: nativeAmountWithSymbol(paid.fee),
        orderFeePaidBy: paid.payer,
        orderFeePaidTo: paid.transfers.map((t) => `${t.to} ${nativeAmountWithSymbol(t.value)}`).join("; "),
    };
}

/** What a read of several orders' fees found. */
export interface OrderFeesPaid {
    /** Lowercased order hash → the fee its commit paid. An order whose commit
     *  carried none has no entry. */
    byOrder: Map<string, OrderFeePaid>;
    /** Each fee that could not be read, and why. */
    missing: Unread[];
}

/** One order's commit, as its `OrderCommitted` event gives it: the
 *  transaction, and the batch verifier that emitted it on the batch path. */
export interface FeeCommit {
    orderHash: string;
    transactionHash?: Hex | null;
    verifier?: Hex;
}

/**
 * The fee each of `commits` paid. A batched order's landing is read at the
 * verifier that emitted its commit, the live one or one the deployment
 * replaced, and each landing transaction is read once. A failed read of one
 * transaction, and a batch landed by a transaction of a layout this report
 * does not read, are named in `missing`.
 */
export async function readFeesOfCommits(client: TransactionReader, commits: readonly FeeCommit[]): Promise<OrderFeesPaid> {
    const landingsBy = new Map<Hex, BatchLandings>();
    const byOrder = new Map<string, OrderFeePaid>();
    const missing: Unread[] = [];
    for (const { orderHash, transactionHash, verifier } of commits) {
        if (!transactionHash) continue;
        if (verifier && !landingsBy.has(verifier)) landingsBy.set(verifier, batchLandings(verifier));
        const paid = await readOrderFeePaid(client, transactionHash, orderHash, missing, verifier && landingsBy.get(verifier));
        if (paid) byOrder.set(orderHash.toLowerCase(), paid);
    }
    return { byOrder, missing };
}

/**
 * The fees the commits of `orderHashes` paid, on the page's own deployment
 * (`readFeesOfCommits`). A failed scan of the commit events rejects.
 */
export async function readOrderFeesPaid(
    chainId: number,
    orderHashes: readonly string[],
    options: { view?: HistoryView } = {},
): Promise<OrderFeesPaid> {
    const view = options.view ?? (await openHistoryView());
    const all = await getAllOrderCommitted(chainId, { view });
    return readFeesOfCommits(view.client as unknown as TransactionReader, orderHashes.flatMap((orderHash): FeeCommit[] => {
        const committed = committedOrderLog(all, orderHash);
        if (!committed) return [];
        const { transactionHash, address } = committed.log as { transactionHash?: Hex | null; address?: Hex };
        return [{ orderHash, transactionHash, verifier: committed.path === "batch" ? address : undefined }];
    }));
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
