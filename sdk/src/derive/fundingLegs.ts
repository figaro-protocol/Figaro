/**
 * @figaro-protocol/sdk/derive — The funding legs in one commit transaction
 *
 * A party that holds another token funds its bond through a swap-and-commit
 * coordinator: the coordinator pulls the party's input token, a venue swaps it
 * into the commitment's `token`, the coordinator forwards the proceeds to
 * the party, and FigaroCore then pulls the bond from the party. The
 * coordinator emits nothing of its own; the ERC-20 `Transfer` logs in the
 * transaction's receipt are the trail, and this reader decides each leg from
 * their topology alone:
 *
 *   party → coordinator      in a token other than `token`     the input
 *   coordinator → V          in that token, V not the party    V is the venue
 *   coordinator → party      in `token`                        the output
 *   coordinator → party      in the input token                the unspent input
 *
 * No venue address is known in advance: the venue is whichever address the
 * coordinator handed the input token to, so a coordinator over any venue reads
 * the same way. A plain commit (no transfer into the coordinator) yields no
 * legs; each funded party yields one. Pure, no I/O — the caller reads the
 * receipt.
 */

import { decodeEventLog } from "viem";
import type { Hex, Address } from "../types.js";
import { ERC20_ABI } from "../outside/abis.js";
import { forEachConcurrently } from "../boundedConcurrency.js";
import { readSwapCoordinatorContracts } from "../swapFunding.js";
import { addressKey, type VenueEvent, type SwapLeg } from "./composition.js";

/** A swap leg with the party whose bond it funded. Assignable to `SwapLeg`,
 *  so the legs feed `projectValueFlow` as they are. */
export interface FundingLeg extends SwapLeg {
    /** The commitment's buyer or seller whose input token left and whose
     *  denomination arrived. */
    party: Address;
}

/** The fields of a receipt log the reader decodes — a viem `Log` fits. */
export interface ReceiptLogInput {
    address: Address;
    topics: readonly Hex[];
    data: Hex;
    blockNumber: bigint | number | null;
    transactionHash: Hex | null;
}

interface Transfer {
    token: Address;
    from: Address;
    to: Address;
    value: bigint;
}

function decodeTransfer(log: ReceiptLogInput): Transfer | null {
    if (log.topics.length !== 3) return null;
    try {
        const decoded = decodeEventLog({
            abi: ERC20_ABI,
            eventName: "Transfer",
            data: log.data,
            topics: log.topics as [Hex, ...Hex[]],
        });
        const { from, to, value } = decoded.args as { from: Address; to: Address; value: bigint };
        return { token: log.address, from, to, value };
    } catch {
        return null;
    }
}

/**
 * The funding legs one commit transaction carries.
 *
 * @param logs        the transaction receipt's logs, in log order
 * @param commitment  the parties and denomination the commitment names
 *                    (an `OrderCommitted` event's `buyer`, `seller`, `token`)
 * @param coordinator the swap-and-commit coordinator's address (from the
 *                    deployment record)
 * @returns one `VenueEvent<FundingLeg>` per funded party, in the order the
 *          legs ran; empty for a plain commit
 */
export function readFundingLegs(
    logs: readonly ReceiptLogInput[],
    commitment: { buyer: Address; seller: Address; token: Address },
    coordinator: Address,
): VenueEvent<FundingLeg>[] {
    const parties = new Set([addressKey(commitment.buyer), addressKey(commitment.seller)]);
    const bondToken = addressKey(commitment.token);
    const hub = addressKey(coordinator);

    type Open = {
        party: string;
        partyAddress: Address;
        tokenIn: Address;
        pulled: bigint;
        unspent: bigint;
        venue: Address | null;
        amountOut: bigint | null;
        tokenOut: Address | null;
        blockNumber: number;
        transactionHash: Hex | null;
    };
    const legs: VenueEvent<FundingLeg>[] = [];
    let open: Open | null = null;

    const close = () => {
        if (open && open.venue && open.tokenOut && open.amountOut !== null) {
            legs.push({
                venue: open.venue,
                blockNumber: open.blockNumber,
                transactionHash: open.transactionHash,
                payload: {
                    party: open.partyAddress,
                    tokenIn: open.tokenIn,
                    tokenOut: open.tokenOut,
                    amountIn: open.pulled - open.unspent,
                    amountOut: open.amountOut,
                },
            });
        }
        open = null;
    };

    for (const log of logs) {
        const t = decodeTransfer(log);
        if (!t) continue;
        const token = addressKey(t.token);
        const from = addressKey(t.from);
        const to = addressKey(t.to);

        // The input: a party's own token, not the denomination, into the
        // coordinator. It opens the party's leg.
        if (to === hub && parties.has(from) && token !== bondToken) {
            close();
            open = {
                party: from,
                partyAddress: addressKey(commitment.buyer) === from ? commitment.buyer : commitment.seller,
                tokenIn: t.token,
                pulled: t.value,
                unspent: 0n,
                venue: null,
                amountOut: null,
                tokenOut: null,
                blockNumber: Number(log.blockNumber ?? 0),
                transactionHash: log.transactionHash,
            };
            continue;
        }
        const leg: Open | null = open;
        if (!leg || from !== hub) continue;
        const sameToken = token === addressKey(leg.tokenIn);
        if (to === leg.party && token === bondToken && leg.amountOut === null) {
            // The output: the denomination, forwarded to the party.
            leg.tokenOut = t.token;
            leg.amountOut = t.value;
        } else if (to === leg.party && sameToken) {
            // The input the venue did not take, returned to the party.
            leg.unspent += t.value;
        } else if (sameToken && leg.venue === null) {
            // The input handed to the venue.
            leg.venue = t.to;
        }
    }
    close();
    return legs;
}

/** The receipt read `readCommitFundingLegs` needs — a viem `PublicClient`
 *  fits. */
export interface ReceiptReader {
    getTransactionReceipt(args: { hash: Hex }): Promise<{ logs: readonly ReceiptLogInput[] }>;
}

/** The fields of an `OrderCommitted` event the funding-leg readers take. */
export interface FundedCommit {
    buyer: Address;
    seller: Address;
    token: Address;
    transactionHash: Hex | null;
}

/** The commits of each transaction (hash lowercased), in the order the
 *  transactions were first committed. A commit with no transaction hash is
 *  left out. */
function ordersByTransaction<C extends FundedCommit>(orderCommitted: readonly C[]): Map<string, C[]> {
    const ordersByTx = new Map<string, C[]>();
    for (const order of orderCommitted) {
        if (!order.transactionHash) continue;
        const tx = order.transactionHash.toLowerCase();
        const sameTx = ordersByTx.get(tx);
        if (sameTx) sameTx.push(order);
        else ordersByTx.set(tx, [order]);
    }
    return ordersByTx;
}

/** The logs of a commit transaction's receipt, or null when it cannot be read. */
async function receiptLogs(client: ReceiptReader, tx: string): Promise<readonly ReceiptLogInput[] | null> {
    try {
        return (await client.getTransactionReceipt({ hash: tx as Hex })).logs;
    } catch {
        return null;
    }
}

/** The cache a reading carries its legs in, and how many receipts it reads at a time. */
function readingOf(params: { cache?: Map<string, VenueEvent<FundingLeg>[]>; concurrency?: number }) {
    return {
        cache: params.cache ?? new Map<string, VenueEvent<FundingLeg>[]>(),
        concurrency: Math.max(1, params.concurrency ?? 8),
    };
}

/**
 * The funding legs of every commit transaction the given `OrderCommitted`
 * events came from: each transaction's receipt read once, each of its orders
 * read with `readFundingLegs`, and a leg two orders of one transaction both
 * yield (one party, one input token) kept once. A receipt that cannot be read
 * yields no leg and is counted in `unreadReceipts`, never fabricated. `cache`
 * (transaction hash, lowercased → its legs) carries the reads across calls;
 * an unread receipt is not cached, so the next call reads it again. Reads run
 * `concurrency` at a time (default 8). No coordinator, no legs.
 */
export async function readCommitFundingLegs(params: {
    client: ReceiptReader;
    orderCommitted: readonly FundedCommit[];
    coordinator: Address | undefined;
    cache?: Map<string, VenueEvent<FundingLeg>[]>;
    concurrency?: number;
}): Promise<{ legs: VenueEvent<FundingLeg>[]; unreadReceipts: number }> {
    const { client, orderCommitted, coordinator } = params;
    if (!coordinator) return { legs: [], unreadReceipts: 0 };
    const { cache, concurrency } = readingOf(params);
    const ordersByTx = ordersByTransaction(orderCommitted);
    const txs = [...ordersByTx.keys()];
    let unreadReceipts = 0;
    await forEachConcurrently(txs, concurrency, async (tx) => {
        if (cache.has(tx)) return;
        const logs = await receiptLogs(client, tx);
        if (logs === null) {
            unreadReceipts += 1;
            return;
        }
        const seen = new Set<string>();
        const txLegs: VenueEvent<FundingLeg>[] = [];
        for (const order of ordersByTx.get(tx) ?? []) {
            for (const leg of readFundingLegs(logs, order, coordinator)) {
                const legKey = `${addressKey(leg.payload.party)}|${addressKey(leg.payload.tokenIn)}`;
                if (seen.has(legKey)) continue;
                seen.add(legKey);
                txLegs.push(leg);
            }
        }
        cache.set(tx, txLegs);
    });
    // In the order the transactions were first committed.
    const legs = txs.flatMap((tx) => cache.get(tx) ?? []);
    return { legs, unreadReceipts };
}

/** The contracts a commit transaction's receipt names as the receiver of a
 *  party's token other than its order's: each is the contract a funding leg
 *  would run through. A contract that emits the commits is never one: what
 *  it pulls is a bond, and on the batch path a party's other process may be
 *  in another token. Lowercased. */
function candidateCoordinators(
    logs: readonly ReceiptLogInput[],
    orders: readonly FundedCommit[],
    emitters: ReadonlySet<string>,
): Set<string> {
    const candidates = new Set<string>();
    for (const log of logs) {
        const transfer = decodeTransfer(log);
        if (!transfer) continue;
        const to = addressKey(transfer.to);
        if (emitters.has(to)) continue;
        const from = addressKey(transfer.from);
        const fromAParty = orders.some((o) =>
            (addressKey(o.buyer) === from || addressKey(o.seller) === from) && addressKey(o.token) !== addressKey(transfer.token));
        if (fromAParty) candidates.add(to);
    }
    return candidates;
}

/** What `discoverCommitFundingLegs` reads with: the receipts, and the two
 *  getters a swap coordinator answers. A viem `PublicClient` fits. */
export type FundingLegClient = ReceiptReader & Parameters<typeof readSwapCoordinatorContracts>[0];

/**
 * The funding legs beside the commits, derived from each commit transaction
 * alone, with no list of known coordinators. Anyone may deploy a swap
 * coordinator, and the party's Permit2 signature binds the one it used, so
 * the coordinator is read from the receipt: the contract a party's other
 * token went to. It counts as a coordinator when it answers `permit2()` and
 * `router()` from its own state (`readSwapCoordinatorContracts`), asked once
 * a call; the legs through it are then `readCommitFundingLegs`'s.
 *
 * What is not read is counted, never shown as no swap: a receipt that cannot
 * be read (`unreadReceipts`), and a transaction in which a party's other
 * token went to a contract that does not answer as a coordinator
 * (`unreadTransactions`). `emitters` are the contracts that emit the commits
 * (FigaroCore, and the batch verifier where there is one). `cache`
 * (transaction hash, lowercased → its legs) carries the reads across calls;
 * neither kind of unread transaction is cached, so the next call reads it
 * again. Each receipt is read once a call, `concurrency` at a time
 * (default 8). The legs come in the order the transactions were first
 * committed.
 */
export async function discoverCommitFundingLegs(params: {
    client: FundingLegClient;
    orderCommitted: readonly FundedCommit[];
    emitters: readonly (Address | string | null | undefined)[];
    cache?: Map<string, VenueEvent<FundingLeg>[]>;
    concurrency?: number;
}): Promise<{ legs: VenueEvent<FundingLeg>[]; unreadReceipts: number; unreadTransactions: number }> {
    const { client, orderCommitted } = params;
    const { cache, concurrency } = readingOf(params);
    const emitters = new Set(params.emitters.filter((e): e is string => !!e).map(addressKey));
    const ordersByTx = ordersByTransaction(orderCommitted);
    const txs = [...ordersByTx.keys()];

    // 1. Each new commit transaction's candidate coordinators, from its receipt.
    const receipts = new Map<string, readonly ReceiptLogInput[]>();
    const txsByCandidate = new Map<string, string[]>();
    let unreadReceipts = 0;
    await forEachConcurrently(txs.filter((tx) => !cache.has(tx)), concurrency, async (tx) => {
        const logs = await receiptLogs(client, tx);
        if (logs === null) unreadReceipts += 1;
        else receipts.set(tx, logs);
    });
    for (const [tx, logs] of receipts) {
        for (const candidate of candidateCoordinators(logs, ordersByTx.get(tx) ?? [], emitters)) {
            txsByCandidate.set(candidate, [...(txsByCandidate.get(candidate) ?? []), tx]);
        }
    }

    // 2. Each candidate asked once whether it states a Permit2 and a router.
    const candidates = [...txsByCandidate.keys()];
    const answers = await Promise.all(candidates.map((candidate) =>
        readSwapCoordinatorContracts(client, candidate as Hex).then(() => true, () => false)));

    // 3. The legs through each coordinator, from the receipts already read.
    const read: ReceiptReader = {
        async getTransactionReceipt({ hash }) {
            const logs = receipts.get(hash.toLowerCase());
            if (!logs) throw new Error(`no receipt for ${hash}`);
            return { logs };
        },
    };
    const legsByTx = new Map<string, VenueEvent<FundingLeg>[]>();
    const unreadTxs = new Set<string>();
    for (const [i, candidate] of candidates.entries()) {
        const itsTxs = txsByCandidate.get(candidate) ?? [];
        if (!answers[i]) {
            for (const tx of itsTxs) unreadTxs.add(tx);
            continue;
        }
        const through = new Map<string, VenueEvent<FundingLeg>[]>();
        await readCommitFundingLegs({
            client: read,
            orderCommitted: itsTxs.flatMap((tx) => ordersByTx.get(tx) ?? []),
            coordinator: candidate as Address,
            cache: through,
            concurrency,
        });
        for (const [tx, legs] of through) legsByTx.set(tx, [...(legsByTx.get(tx) ?? []), ...legs]);
    }
    for (const tx of receipts.keys()) {
        if (!unreadTxs.has(tx)) cache.set(tx, legsByTx.get(tx) ?? []);
    }
    const legs = txs.flatMap((tx) => cache.get(tx) ?? legsByTx.get(tx) ?? []);
    return { legs, unreadReceipts, unreadTransactions: unreadTxs.size };
}
