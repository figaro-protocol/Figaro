"use client";

/**
 * createRegistryEventScan — factory for a K4 staked-intent registry's paired
 * event scan: the `registered` stream plus the `withdrawn` stream (surfacing
 * derives from the LIVE stake, so no reader folds one without the other).
 * The list of keys' three families each read through it. The members
 * registry has a third stream, and its one reader is
 * `membersRegistryIndexer.ts`; its list (`useRegisteredMembers`) shares the
 * hook alone (`createRegistryRead`).
 * `useRegisteredClausesByWallet` (`useRegisterClause.ts`) /
 * `useAllRegisteredClauses` (`useClauseRegistry.ts`) and `usePublishedProcessDesigns`
 * (`useProcessDesignRegistry.ts`) each restated the same shape: read both streams
 * through the event cache, narrow to a registering wallet client-side over
 * the ONE cached scan, decode with the SDK's per-family parser, sort, and
 * report. This factory is that one shared shape — the precedent set by
 * `createUseWithdrawStake` beside it; each registry supplies its own address
 * getter, ABI, event names, and row projection.
 *
 * The read is a `NetworkRead<Row[]>` (`@/lib/shared/networkRead`): `pending`
 * while the scan is in flight, `present` with the rows the chain returned (an
 * empty registry is `present([])`), `failed` when the scan failed, `absent` when no
 * registry is configured — never `[]` for a failure.
 */

import { useEffect, useMemo, useState } from "react";
import type { Abi, Hex, Log } from "viem";
import { cachedGetContractEvents, historyRead, type HistoryRead } from "@/lib/core/eventCache";
import { activeChain } from "@/lib/shared/chains";
import { ABSENT, PENDING, mapRead, readNetwork, applyUntilCleanup, type NetworkRead } from "@/lib/shared/networkRead";
import { useRefetchGeneration } from "@/lib/shared/useRefetchGeneration";
import { useHistoryDisagreements } from "@/lib/core/useHistoryDisagreements";
import { hexEqual } from "@/lib/shared/evm";
import { KEY_REGISTRY_ABI, getKeyRegistry } from "@/lib/registries/contracts";
import { parseKeyRegistryLogs } from "@figaro-protocol/sdk";

export interface RegistryEventScanConfig<Row> {
    /** The registry address if configured and well-formed, else null. */
    getRegistry: () => `0x${string}` | null;
    /** The family's kind in the list of keys: both streams keep the entries
     *  of this kind only (the kind is an indexed topic of each event). Absent
     *  for a registry that holds one family. */
    kind?: Hex;
    abi: Abi;
    registeredEventName: string;
    withdrawnEventName: string;
    /** Console-warn tag for a failed read. */
    label: string;
    /** Decode the two raw streams (the SDK parse — one per family) and shape
     *  the consumer's rows, including its own sort and any registeredBy-scoped
     *  surfacing rule. */
    toRows: (registeredLogs: Log[], withdrawnLogs: Log[], registeredBy?: `0x${string}`) => Row[];
}

export interface RegistryEventScanOptions {
    /** Narrow the registered stream to one registering wallet — client-side
     *  over the one cached scan. */
    registeredBy?: `0x${string}`;
    /** False parks the hook with `data: null` (idle, not resolved-empty) —
     *  e.g. a wallet-scoped reader before its wallet connects. Default true. */
    enabled?: boolean;
    /** The rows decide what the connected wallet may send (reclaiming its
     *  stake, choosing a process design at checkout), and the chain refuses
     *  the wrong act: a disagreement with a second reading never fails the
     *  scan (`HistoryReadOptions`, `lib/core/eventCache.ts`). */
    ownAct?: boolean;
}

/** One entry of the list of keys, of any kind, as its events fold it. */
export interface KeyRegistryRow {
    key: `0x${string}`;
    registeredBy: `0x${string}`;
    contentURI: string;
    blockNumber: bigint;
    transactionHash: `0x${string}`;
    /** True when a `WithdrawalRequested` of the same key was read: the
     *  registrant reclaimed the stake (K4: surfacing derives from the live
     *  stake, so withdraw = de-surface for NEW compositions). The binding is
     *  permanent: committed agreements and processes keep resolving under it,
     *  so only offering surfaces filter on this, never a reader of content. */
    stakeWithdrawn: boolean;
}

/** The one fold of the list of keys' two streams for one kind: each
 *  `Registered` entry (the SDK's parse), flagged when a `WithdrawalRequested`
 *  names its key, the most recent block first. Each family's `toRows` names
 *  the key its own way and adds what only it shows. */
export function keyRegistryRows(registeredLogs: Log[], withdrawnLogs: Log[], kind: Hex): KeyRegistryRow[] {
    const withdrawn = new Set(parseKeyRegistryLogs(withdrawnLogs, kind).withdrawn.map((w) => w.key.toLowerCase()));
    const rows = parseKeyRegistryLogs(registeredLogs, kind).registered.map((row): KeyRegistryRow => ({
        key: row.key,
        registeredBy: row.registeredBy,
        contentURI: row.contentURI,
        blockNumber: BigInt(row.blockNumber),
        transactionHash: row.transactionHash ?? "0x",
        stakeWithdrawn: withdrawn.has(row.key.toLowerCase()),
    }));
    rows.sort((a, b) => Number(b.blockNumber - a.blockNumber));
    return rows;
}

/** Build the hook that reads one registry's rows (`readRows`) and holds them
 *  as a `NetworkRead`: read again on `refetch`, and, for a display, when a
 *  second reading disagrees. Every read goes through one view on one of the
 *  page's endpoints, never a wallet's, so it works on the marketing tier,
 *  which mounts no wallet provider. The returned function is itself the hook:
 *  call it unconditionally at a component's top level, same as any other hook. */
export function createRegistryRead<Row>({ getRegistry, label, readRows }: {
    /** The registry address if configured and well-formed, else null. */
    getRegistry: () => `0x${string}` | null;
    /** Console-warn tag for a failed read. */
    label: string;
    readRows: (registry: `0x${string}`, read: HistoryRead, registeredBy?: `0x${string}`) => Promise<Row[]>;
}) {
    return function useRegistryRead(options: RegistryEventScanOptions = {}): {
        read: NetworkRead<Row[]>;
        refetch: () => void;
    } {
        const { registeredBy, enabled = true, ownAct = false } = options;
        const [read, setRead] = useState<NetworkRead<Row[]>>(PENDING);
        const { generation, refetch } = useRefetchGeneration();
        // A display scan reads again when a disagreement is found, so rows a
        // later comparison put in doubt leave the screen.
        const disagreed = useHistoryDisagreements();
        const rereadOn = ownAct ? null : disagreed;

        useEffect(() => {
            if (!enabled) {
                setRead(PENDING);
                return;
            }
            const registry = getRegistry();
            if (!registry) {
                setRead(ABSENT);
                return;
            }
            return applyUntilCleanup(readNetwork(label, async () =>
                readRows(registry, await historyRead({ ownAct }), registeredBy)), setRead);
        }, [registeredBy, enabled, ownAct, generation, rereadOn]);

        return useMemo(() => ({ read, refetch }), [read, refetch]);
    };
}

/** Build a `useXRegistryScan()` hook (`createRegistryRead`) bound to one
 *  registry family's config. */
export function createRegistryEventScan<Row>(config: RegistryEventScanConfig<Row>) {
    const { getRegistry, kind, abi, registeredEventName, withdrawnEventName, label, toRows } = config;
    const ofKind = (l: unknown) => kind === undefined || hexEqual((l as { args?: { kind?: string } }).args?.kind, kind);
    const registeredWith = (l: unknown, wallet: string) => hexEqual((l as { args?: { registeredBy?: string } }).args?.registeredBy, wallet);

    return createRegistryRead<Row>({
        getRegistry,
        label,
        readRows: async (registry, read, registeredBy) => {
            const [registered, withdrawn] = (await Promise.all([registeredEventName, withdrawnEventName].map(
                (eventName) => cachedGetContractEvents(activeChain.id, { address: registry, abi, eventName }, read),
            ))).map((logs) => logs.filter(ofKind));
            const own = registeredBy ? registered.filter((l) => registeredWith(l, registeredBy)) : registered;
            return toRows(own as Log[], withdrawn as Log[], registeredBy);
        },
    });
}

/** The scan of one family of the list of keys: its kind, the reader's tag
 *  and what one folded entry becomes. */
export function createKeyRegistryScan<Row>(kind: Hex, label: string, toRow: (row: KeyRegistryRow) => Row) {
    return createRegistryEventScan<Row>({
        getRegistry: getKeyRegistry,
        kind,
        abi: KEY_REGISTRY_ABI,
        registeredEventName: "Registered",
        withdrawnEventName: "WithdrawalRequested",
        label,
        toRows: (registeredLogs, withdrawnLogs) => keyRegistryRows(registeredLogs, withdrawnLogs, kind).map((row) => toRow(row)),
    });
}

/**
 * Withdraw = de-surface, the one fold for every family: the network-wide read powers every
 * surfacing path, so it drops withdrawn stakes; the registering wallet's own read keeps them,
 * flagged, and `includeWithdrawn` keeps them for a reader whose job is showing the withdrawn
 * set (the registry explorer). Memoized: downstream hooks key on this array's identity (e.g.
 * the process-design-choices fold), so the filtered view stays referentially stable across renders.
 */
export function useDesurfaced<Row extends { stakeWithdrawn: boolean }>(
    scan: { read: NetworkRead<Row[]>; refetch: () => void },
    registeredBy: `0x${string}` | undefined,
    opts?: { includeWithdrawn?: boolean },
): { read: NetworkRead<Row[]>; refetch: () => void } {
    const keep = !!registeredBy || !!opts?.includeWithdrawn;
    const read = useMemo(
        () => (keep ? scan.read : mapRead(scan.read, (rows) => rows.filter((i) => !i.stakeWithdrawn))),
        [scan.read, keep],
    );
    return useMemo(() => ({ read, refetch: scan.refetch }), [read, scan.refetch]);
}
