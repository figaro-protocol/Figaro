"use client";

/**
 * useStakeWait — the wait of a requested stake, as its registry holds it: the
 * members registry for a member, the list of keys for a clause, an agreement
 * or a process design. Each registry answers the same two views under its own
 * key arguments (`args`; undefined when there is nothing to ask about).
 */

import { useReadContract } from "wagmi";
import type { Abi } from "viem";
import { queryRead, type NetworkRead } from "@/lib/shared/networkRead";

export function useStakeWait(registry: `0x${string}` | null, abi: Abi, args: readonly unknown[] | undefined): {
    /** The block time the wait ends at; `0n` when no stake is held. Shown,
     *  never compared with a clock. */
    releaseAt: NetworkRead<bigint>;
    /** Whether the claim is DUE: the chain's answer, asked again every five
     *  seconds, never a clock comparison. `releaseAt` is a block timestamp,
     *  and comparing it against `Date.now()` breaks whenever block time and
     *  wall time drift, which disabled a legitimate claim outright. */
    withdrawable: NetworkRead<boolean>;
    refetch: () => void;
} {
    const entry = { address: registry ?? undefined, abi, args };
    const enabled = Boolean(registry && args);
    const releaseAt = useReadContract({ ...entry, functionName: "releaseAt", query: { enabled } });
    const withdrawable = useReadContract({ ...entry, functionName: "withdrawable", query: { enabled, refetchInterval: 5_000 } });
    return {
        releaseAt: queryRead<bigint>(releaseAt as Parameters<typeof queryRead<bigint>>[0]),
        withdrawable: queryRead<boolean>(withdrawable as Parameters<typeof queryRead<boolean>>[0]),
        refetch: () => { void releaseAt.refetch(); void withdrawable.refetch(); },
    };
}
