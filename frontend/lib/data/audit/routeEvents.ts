/**
 * A route's events, for the process timeline.
 *
 * A process made by a route (`RouteDeposits`, `docs/DESIGN_DECISIONS.md` § 63)
 * has a history before the Core holds it: the route's creation, the pledges
 * and the trucks, the outcome, the orders the route made and each party's
 * hand-in. This reader adds those logs to the one timeline
 * (`processTimeline.ts`), which the audit report and the evidence page both
 * read. The route process's attestations are not read here: they are the
 * coordinator's `Attestation` logs, which the timeline already reads for
 * every clause.
 *
 * The route contract is the one the page's deployment record names
 * (`lib/composability/contracts.ts`, `getRouteDeposits`), and no other
 * contract's logs are read. Any contract can emit logs shaped as a route's
 * and copy a process's public orders into them, so the shape of a log and
 * the order's hash do not tell a route from another contract: only the
 * address does. Where the record names none, no row is shown.
 *
 * Whether that route made this process is read from the process itself: the
 * transaction of a commit carries the route's `ProcessCommitted` beside the
 * Core's `OrderCommitted`, and the route is held to the process by its own
 * `OrderMade` logs, each order's hash computed here and compared with the
 * Core's. A process whose commit went through no route has no such log and
 * gains no row.
 *
 * `Pledged`, `TruckDeposited` and `Paid` carry no process: the rows kept are
 * those of this process's own parties, and a `Paid` row is a payment of the
 * route to that party, for whichever of its processes on the route.
 */
import { parseEventLogs, type Abi, type Log } from "viem";
import { ROUTE_DEPOSITS_ABI, computeOrderHash, type Commitment } from "@figaro-protocol/sdk";
import type { Unread } from "@figaro-protocol/sdk/derive";
import { hexEqual } from "@/lib/shared/evm";
import { CONTRACTS, getBatchVerifier } from "@/lib/core/contracts";
import { getRouteDeposits } from "@/lib/composability/contracts";
import { getAllOrderCommitted, getStringArg } from "@/lib/core/indexer";
import { cachedGetContractEvents, openHistoryView, type HistoryView } from "@/lib/core/eventCache";
import type { TimelineEvent } from "./processTimeline";
import { readProcessDecimals } from "./tokenDecimals";
import { amountIn, getBlockTimestamp, type BlockReader } from "./timelineReads";

type Hex = `0x${string}`;

/** The one read this module makes of a transaction. */
export interface ReceiptReader {
    getTransactionReceipt(args: { hash: Hex }): Promise<{ logs: Log[] }>;
}

/** A log as the timeline's scans return it. */
export interface RouteScanLog {
    args?: Record<string, unknown>;
    blockNumber?: number | bigint | null;
    transactionHash?: Hex | null;
}

/** A process's place on a route. */
export interface RouteOfProcess {
    /** The `RouteDeposits` contract. */
    address: Hex;
    /** The route's id in that contract. */
    id: Hex;
    /** The process's number on the route. */
    p: string;
}

export interface RouteEventsInput {
    client: ReceiptReader;
    chainId: number;
    coreAddress: Hex;
    /** The route contract the deployment record names; null when it names
     *  none, and then no receipt is read and no row is shown. */
    routeContract: Hex | null;
    /** The process's direct-path commits, as the timeline read them. */
    commits: readonly { transactionHash?: Hex | null; orderHash: string }[];
    /** The timeline's own scan of one event of one contract. */
    scanEvents(params: { address: Hex; abi: Abi | readonly unknown[]; eventName: string }): Promise<RouteScanLog[]>;
    timestampOf(blockNumber: bigint): Promise<number>;
    /** An amount in the process token's units. */
    amount(v: unknown): string;
    missing: Unread[];
}

export const ROUTE_CONTRACT = "RouteDeposits";

const str = (v: unknown): string => (v === undefined || v === null ? "" : String(v));

/** The route contract, if it emitted its `ProcessCommitted` in one of the
 *  commits' transactions. A log of that shape from any other address is not
 *  the route's and is left unread. */
async function routeContractsOf(input: RouteEventsInput): Promise<Hex[]> {
    const route = input.routeContract;
    if (!route) return [];
    const found = new Map<string, Hex>();
    const seen = new Set<string>();
    for (const commit of input.commits) {
        const hash = commit.transactionHash;
        if (!hash || seen.has(hash)) continue;
        seen.add(hash);
        try {
            const receipt = await input.client.getTransactionReceipt({ hash });
            for (const log of parseEventLogs({ abi: ROUTE_DEPOSITS_ABI, logs: receipt.logs, eventName: "ProcessCommitted" })) {
                if (hexEqual(log.address, route)) found.set(route.toLowerCase(), route);
            }
        } catch {
            input.missing.push({
                part: "The route's events, if a route made this process",
                orderHash: commit.orderHash,
                reason: `the read of the receipt of its commit transaction ${hash} failed, so the timeline cannot tell whether a route sent it`,
            });
        }
    }
    return [...found.values()];
}

/**
 * The rows a route adds to a process's timeline, and the process's place on
 * each route found. Empty when no commit went through a route.
 */
export async function readRouteEvents(input: RouteEventsInput): Promise<{ events: TimelineEvent[]; routes: RouteOfProcess[] }> {
    const events: TimelineEvent[] = [];
    const routes: RouteOfProcess[] = [];
    const processOrders = new Set(input.commits.map((c) => c.orderHash.toLowerCase()));

    for (const address of await routeContractsOf(input)) {
        const scan = (eventName: string) => input.scanEvents({ address, abi: ROUTE_DEPOSITS_ABI, eventName });
        const row = async (
            log: RouteScanLog,
            eventName: string,
            label: string,
            orderHash: string,
            details: Record<string, string>,
        ): Promise<void> => {
            const blockNumber = BigInt(log.blockNumber ?? 0);
            const timestamp = await input.timestampOf(blockNumber);
            events.push({
                label,
                blockNumber,
                timestamp,
                iso: new Date(timestamp * 1000).toISOString(),
                txHash: log.transactionHash ?? "",
                orderHash,
                eventName,
                universe: "direct",
                emitter: { contract: ROUTE_CONTRACT, address },
                details,
            });
        };

        // The orders the route made for this process: each `OrderMade` whose
        // order hash, computed from the order it carries, the Core committed.
        const made = (await scan("OrderMade")).flatMap((log) => {
            const c = log.args?.c as Commitment | undefined;
            if (!c) return [];
            const orderHash = computeOrderHash(c, input.chainId, input.coreAddress);
            return processOrders.has(orderHash.toLowerCase()) ? [{ log, c, orderHash }] : [];
        });
        if (made.length === 0) continue;
        const id = str(made[0].log.args?.id) as Hex;
        const p = str(made[0].log.args?.p);
        routes.push({ address, id, p });

        const ofRoute = (logs: RouteScanLog[]) => logs.filter((l) => hexEqual(str(l.args?.id), id));
        const ofProcess = (logs: RouteScanLog[]) => ofRoute(logs).filter((l) => str(l.args?.p) === p);
        const parties = new Set(made.flatMap((m) => [m.c.buyer.toLowerCase(), m.c.seller.toLowerCase()]));
        const isParty = (v: unknown) => parties.has(str(v).toLowerCase());
        const orderHashAt = (o: unknown) => made.find((m) => str(m.log.args?.o) === str(o))?.orderHash ?? "";
        const place = { route: id, process: p };

        for (const log of ofRoute(await scan("RouteCreated"))) {
            const r = (log.args?.route ?? {}) as Record<string, unknown> & { legs?: unknown[] };
            await row(log, "RouteCreated", "Route created", "", {
                route: id,
                currency: str(r.token),
                legs: str(r.legs?.length),
                closeAt: str(r.closeAt),
                outcomeEnd: str(r.outcomeEnd),
                signEnd: str(r.signEnd),
                commitEnd: str(r.commitEnd),
            });
        }
        for (const log of ofRoute(await scan("Pledged"))) {
            const pledge = (log.args?.pledge ?? {}) as Record<string, unknown>;
            if (!isParty(pledge.shipper)) continue;
            await row(log, "Pledged", "Load pledged on the route", "", {
                route: id,
                pledge: str(log.args?.i),
                shipper: str(pledge.shipper),
                units: str(pledge.q),
                legs: str(pledge.mask),
                dataHash: str(pledge.data),
            });
        }
        for (const log of ofRoute(await scan("TruckDeposited"))) {
            if (!isParty(log.args?.haulier)) continue;
            await row(log, "TruckDeposited", "Truck deposited on the route", "", {
                route: id,
                leg: str(log.args?.leg),
                truck: str(log.args?.j),
                haulier: str(log.args?.haulier),
                least: str(log.args?.least),
            });
        }
        for (const log of ofRoute(await scan("OutcomeStands"))) {
            await row(log, "OutcomeStands", "Route outcome stated", "", {
                route: id,
                n: str(log.args?.n),
                takers: str(log.args?.takers),
                loads: str(log.args?.loads),
                carried: str(log.args?.carried),
            });
        }
        for (const m of made) {
            await row(m.log, "OrderMade", "Order made by the route", m.orderHash, {
                ...place,
                order: str(m.log.args?.o),
                buyer: m.c.buyer,
                seller: m.c.seller,
                payment: input.amount(m.c.payment),
                orderHash: m.orderHash,
            });
        }
        for (const log of ofProcess(await scan("HandedIn"))) {
            await row(log, "HandedIn", "Order handed in to the route", orderHashAt(log.args?.o), {
                ...place,
                order: str(log.args?.o),
                party: str(log.args?.party),
                orderHash: orderHashAt(log.args?.o),
            });
        }
        for (const log of ofProcess(await scan("NotReady"))) {
            await row(log, "NotReady", "Party named not ready on the route", orderHashAt(log.args?.o), {
                ...place,
                order: str(log.args?.o),
                side: log.args?.haulier ? "haulier" : "shipper",
                orderHash: orderHashAt(log.args?.o),
            });
        }
        for (const log of ofProcess(await scan("ProcessCommitted"))) {
            await row(log, "ProcessCommitted", "Process committed by the route", "", place);
        }
        for (const log of ofRoute(await scan("Paid"))) {
            if (!isParty(log.args?.party)) continue;
            await row(log, "Paid", "Paid by the route", "", {
                route: id,
                party: str(log.args?.party),
                amount: input.amount(log.args?.amount),
            });
        }
    }
    return { events, routes };
}

/**
 * The rows of the route that made `processId`, on the page's own deployment:
 * the read a page makes that shows the route's rows without the whole
 * timeline (the order page). Its commits come from the scan every order page
 * shares; the rows are `readRouteEvents`'s, in block order. The route
 * contract is the page's deployment record's.
 */
export async function readProcessRouteEvents(
    chainId: number,
    processId: string,
    options: { view?: HistoryView } = {},
): Promise<{ events: TimelineEvent[]; routes: RouteOfProcess[]; missing: Unread[] }> {
    const view = options.view ?? (await openHistoryView());
    const verifier = getBatchVerifier();
    const commits = (await getAllOrderCommitted(chainId, { view }))
        .filter((l) => hexEqual(getStringArg(l, "processId"), processId) && !(verifier && hexEqual(l.address as string, verifier)));
    const missing: Unread[] = [];
    if (commits.length === 0) return { events: [], routes: [], missing };
    const direct = commits.map((l) => ({ transactionHash: l.transactionHash as Hex | undefined, orderHash: getStringArg(l, "orderHash") ?? "" }));
    const client = view.client as unknown as ReceiptReader & BlockReader & Parameters<typeof readProcessDecimals>[0];
    const blocks = new Map<string, number>();
    const found = await readRouteEvents({
        client,
        chainId,
        coreAddress: CONTRACTS.core,
        routeContract: getRouteDeposits(),
        commits: direct,
        scanEvents: (params) => cachedGetContractEvents(chainId, params, { view }),
        timestampOf: (blockNumber) => getBlockTimestamp(client, blockNumber, blocks),
        // Kept raw here: the token's decimals are read below, and only when a route made the process.
        amount: (v) => String(v ?? ""),
        missing,
    });
    if (found.events.length > 0) {
        const token = getStringArg(commits[0], "token") as Hex;
        const amount = amountIn(await readProcessDecimals(client, token, missing, "Amounts in the route's rows, in the token's units", "so no amount is shown"));
        for (const e of found.events) {
            for (const key of ["payment", "amount"] as const) {
                if (e.details[key]) e.details[key] = amount(e.details[key]);
            }
        }
    }
    found.events.sort((a, b) => Number(a.blockNumber - b.blockNumber));
    return { ...found, missing };
}
