/**
 * A withdrawn clause, agreement or assembly leaves view in the registry hooks
 * (K4: surfacing derives from the LIVE stake). Each hook reads real encoded
 * `Registered` and `DepositWithdrawn` logs through its own row projection,
 * from a list of keys that also holds entries and withdrawals of every other
 * kind, which no hook lists or folds into its own:
 *  - `usePublishedAgreements` and `useAllPublishedAssemblies` (the network-wide
 *    read) drop a withdrawn entry; the registering wallet's read and
 *    `includeWithdrawn` keep it, flagged.
 *  - `useAllRegisteredClauses` keeps every row flagged (spec loading never
 *    filters on the stake); the offering surfaces apply `isLiveRegistration`,
 *    which drops the flagged row.
 * A read that fails is `failed`, never an empty list (docs/OPEN_WORLD.md § 1).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import { decodeEventLog, encodeAbiParameters, encodeEventTopics, getAbiItem, keccak256, toHex, type Abi, type Hex } from "viem";

const REGISTRANT = ANVIL_ACCOUNTS[1];
const KEY_LIVE = `0x${"11".repeat(32)}` as Hex;
const KEY_GONE = `0x${"22".repeat(32)}` as Hex;
const KEY_OTHER = `0x${"33".repeat(32)}` as Hex;
/** A kind no hook of this frontend reads: a stranger's family in the same list of keys. */
const STRANGER_KIND = keccak256(toHex("figaro:a-stranger-kind"));

const mocks = vi.hoisted(() => ({ cachedGetContractEvents: vi.fn() }));

vi.mock("wagmi", async () => (await import("../support/wagmiMock")).wagmiMock({ address: () => "0x70997970C51812dc3A010C7d01b50e0d17dc79C8" }, {
    useWatchContractEvent: () => undefined,
    useReadContract: () => ({ data: undefined }),
    useWriteContract: () => ({}),
    useWaitForTransactionReceipt: () => ({}),
}));
vi.mock("@/lib/core/eventCache", async () => ({
    ...(await import("../support/historyViewMock")).historyViewMock(),
    cachedGetContractEvents: (...a: unknown[]) => mocks.cachedGetContractEvents(...a),
}));
vi.mock("@/lib/registries/contracts", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@/lib/registries/contracts")>();
    return {
        ...actual,
        REGISTRY_CONTRACTS: {
            ...actual.REGISTRY_CONTRACTS,
            keyRegistry: "0x3333333333333333333333333333333333333333",
        },
        getKeyRegistry: () => "0x3333333333333333333333333333333333333333",
    };
});

import { KEY_REGISTRY_ABI, AGREEMENT_KIND, CLAUSE_KIND, PROCESS_DESIGN_KIND } from "@figaro-protocol/sdk";
import { useAllRegisteredClauses } from "@/lib/registries/useClauseRegistry";
import { usePublishedAgreements } from "@/lib/registries/useAgreementRegistry";
import { useAllPublishedAssemblies, usePublishedAssemblies } from "@/lib/registries/useProcessRegistry";
import { isLiveRegistration } from "@/lib/shared/clauseSpecSource";
import { createRegistryEventScan } from "@/lib/registries/registryEventScan";
import { ANVIL_ACCOUNTS } from "../anvilAccounts";

/** One log of `eventName` as viem's `getContractEvents` returns it: the
 *  topics and data ABI-encoded, and the `args` decoded back from them. */
function rawLog(abi: Abi, eventName: string, args: Record<string, unknown>, blockNumber: bigint) {
    const item = getAbiItem({ abi, name: eventName }) as unknown as { inputs: { name: string; type: string; indexed?: boolean }[] };
    const topics = encodeEventTopics({ abi, eventName, args } as never) as Hex[];
    const unindexed = item.inputs.filter((i) => !i.indexed);
    const data = encodeAbiParameters(
        unindexed as never,
        unindexed.map((i) => args[i.name]) as never,
    );
    const decoded = decodeEventLog({ abi, topics: topics as [Hex, ...Hex[]], data });
    return { args: decoded.args, eventName: decoded.eventName, topics, data, blockNumber, logIndex: 0, transactionHash: `0x${"ee".repeat(32)}` };
}

/** Every kind but `kind`: the list of keys holds them all under one event. */
const otherKinds = (kind: Hex) => [AGREEMENT_KIND, CLAUSE_KIND, PROCESS_DESIGN_KIND, STRANGER_KIND].filter((k) => k !== kind) as Hex[];

/** Serve the two streams the scan asks for, by event name. Beside the
 *  family's own logs the chain holds, for every other kind, an entry the
 *  family never registered (KEY_OTHER) and a withdrawal of the family's live
 *  key: a reader that ignored the kind would list the first and drop the live
 *  entry on the second. */
function chainHolds(kind: Hex, registered: unknown[], withdrawn: unknown[], registeredEvent: string) {
    const abi = KEY_REGISTRY_ABI as Abi;
    const foreignRegistered = otherKinds(kind).map((k) =>
        rawLog(abi, "Registered", { kind: k, key: KEY_OTHER, registeredBy: REGISTRANT, contentURI: "ipfs://other" }, 3n));
    const foreignWithdrawn = otherKinds(kind).map((k) =>
        rawLog(abi, "DepositWithdrawn", { kind: k, key: KEY_LIVE, registeredBy: REGISTRANT, amount: 1n }, 7n));
    mocks.cachedGetContractEvents.mockImplementation(
        async (_chainId: number, q: { eventName: string }) =>
            q.eventName === registeredEvent ? [...foreignRegistered, ...registered] : [...foreignWithdrawn, ...withdrawn],
    );
}

async function settled(result: { current: { read: { status: string } } }) {
    await waitFor(() => expect(result.current.read.status).not.toBe("pending"));
    return result.current.read as unknown as { status: string; value?: Array<Record<string, unknown>> };
}

describe("a withdrawn entry leaves view in the registry hooks", () => {
    beforeEach(() => {
        vi.spyOn(console, "warn").mockImplementation(() => undefined);
        mocks.cachedGetContractEvents.mockReset();
    });

    it("agreements: the network-wide read drops the withdrawn one; the wallet's read and includeWithdrawn keep it flagged", async () => {
        const abi = KEY_REGISTRY_ABI as Abi;
        chainHolds(
            AGREEMENT_KIND,
            [
                rawLog(abi, "Registered", { kind: AGREEMENT_KIND, key: KEY_LIVE, registeredBy: REGISTRANT, contentURI: "ipfs://live" }, 5n),
                rawLog(abi, "Registered", { kind: AGREEMENT_KIND, key: KEY_GONE, registeredBy: REGISTRANT, contentURI: "ipfs://gone" }, 4n),
            ],
            [rawLog(abi, "DepositWithdrawn", { kind: AGREEMENT_KIND, key: KEY_GONE, registeredBy: REGISTRANT, amount: 1n }, 6n)],
            "Registered",
        );

        const all = renderHook(() => usePublishedAgreements(undefined));
        const allRead = await settled(all.result);
        expect(allRead.status).toBe("present");
        expect(allRead.value?.map((r) => r.agreementHash)).toEqual([KEY_LIVE]);

        const own = renderHook(() => usePublishedAgreements(REGISTRANT));
        const ownRead = await settled(own.result);
        expect(ownRead.value?.map((r) => [r.agreementHash, r.stakeWithdrawn])).toEqual([
            [KEY_LIVE, false],
            [KEY_GONE, true],
        ]);

        const opted = renderHook(() => usePublishedAgreements(undefined, { includeWithdrawn: true }));
        const optedRead = await settled(opted.result);
        expect(optedRead.value?.map((r) => r.agreementHash)).toEqual([KEY_LIVE, KEY_GONE]);
    });

    it("assemblies: the network-wide read drops the withdrawn one; the wallet's read keeps it flagged", async () => {
        const abi = KEY_REGISTRY_ABI as Abi;
        chainHolds(
            PROCESS_DESIGN_KIND,
            [
                rawLog(abi, "Registered", { kind: PROCESS_DESIGN_KIND, key: KEY_LIVE, registeredBy: REGISTRANT, contentURI: "ipfs://live" }, 5n),
                rawLog(abi, "Registered", { kind: PROCESS_DESIGN_KIND, key: KEY_GONE, registeredBy: REGISTRANT, contentURI: "ipfs://gone" }, 4n),
            ],
            [rawLog(abi, "DepositWithdrawn", { kind: PROCESS_DESIGN_KIND, key: KEY_GONE, registeredBy: REGISTRANT, amount: 1n }, 6n)],
            "Registered",
        );

        const all = renderHook(() => useAllPublishedAssemblies());
        const allRead = await settled(all.result);
        expect(allRead.status).toBe("present");
        expect(allRead.value?.map((r) => r.processDesignHash)).toEqual([KEY_LIVE]);

        const own = renderHook(() => usePublishedAssemblies(REGISTRANT));
        const ownRead = await settled(own.result);
        expect(ownRead.value?.map((r) => [r.processDesignHash, r.stakeWithdrawn])).toEqual([
            [KEY_LIVE, false],
            [KEY_GONE, true],
        ]);
    });

    it("clauses: the hook flags the withdrawn one, and the offering predicate drops it", async () => {
        const abi = KEY_REGISTRY_ABI as Abi;
        chainHolds(
            CLAUSE_KIND,
            [
                rawLog(abi, "Registered", { kind: CLAUSE_KIND, key: KEY_LIVE, contentURI: "ipfs://live", registeredBy: REGISTRANT }, 5n),
                rawLog(abi, "Registered", { kind: CLAUSE_KIND, key: KEY_GONE, contentURI: "ipfs://gone", registeredBy: REGISTRANT }, 4n),
            ],
            [rawLog(abi, "DepositWithdrawn", { kind: CLAUSE_KIND, key: KEY_GONE, registeredBy: REGISTRANT, amount: 1n }, 6n)],
            "Registered",
        );

        const { result } = renderHook(() => useAllRegisteredClauses());
        const read = await settled(result);
        expect(read.value?.map((r) => [r.clauseKey, r.stakeWithdrawn])).toEqual([
            [KEY_LIVE, false],
            [KEY_GONE, true],
        ]);
        const offered = (read.value as Array<{ clauseKey: string; stakeWithdrawn: boolean }>).filter(isLiveRegistration);
        expect(offered.map((r) => r.clauseKey)).toEqual([KEY_LIVE]);
    });

    it("the scan hands its projection the logs of its own kind only, in both streams", async () => {
        // The SDK's parsers filter by kind as well; a projection a builder
        // writes need not. The scan's own filter is what this case holds.
        chainHolds(
            STRANGER_KIND,
            [rawLog(KEY_REGISTRY_ABI as Abi, "Registered", { kind: STRANGER_KIND, key: KEY_LIVE, registeredBy: REGISTRANT, contentURI: "ipfs://s" }, 5n)],
            [],
            "Registered",
        );
        const seen = { registered: [] as unknown[], withdrawn: [] as unknown[] };
        const useStrangerScan = createRegistryEventScan<string>({
            getRegistry: () => "0x3333333333333333333333333333333333333333",
            kind: STRANGER_KIND,
            abi: KEY_REGISTRY_ABI as Abi,
            registeredEventName: "Registered",
            withdrawnEventName: "DepositWithdrawn",
            label: "stranger kind",
            toRows: (registered, withdrawn) => {
                seen.registered = registered.map((l) => (l as unknown as { args: { kind: string; key: string } }).args);
                seen.withdrawn = withdrawn.map((l) => (l as unknown as { args: { kind: string; key: string } }).args);
                return [];
            },
        });
        const { result } = renderHook(() => useStrangerScan());
        expect((await settled(result)).status).toBe("present");
        expect(seen.registered).toEqual([expect.objectContaining({ kind: STRANGER_KIND, key: KEY_LIVE })]);
        expect(seen.withdrawn).toEqual([]);
    });

    it("a failed read is failed in all three hooks, never an empty list", async () => {
        mocks.cachedGetContractEvents.mockRejectedValue(new Error("fetch failed: RPC unreachable"));
        const hooks = [
            renderHook(() => useAllRegisteredClauses()),
            renderHook(() => usePublishedAgreements(undefined)),
            renderHook(() => useAllPublishedAssemblies()),
        ];
        for (const h of hooks) {
            const read = await settled(h.result);
            expect(read).toEqual({ status: "failed" });
        }
    });
});
