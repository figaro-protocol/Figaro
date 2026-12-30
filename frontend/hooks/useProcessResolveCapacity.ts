"use client";

/**
 * useProcessResolveCapacity — a live process's position against the chain's
 * atomic-resolve ceiling (`readProcessResolveCapacity`, @figaro-protocol/sdk).
 *
 * Null while loading, for root commitments (zero processId — a fresh process
 * trivially fits), and on read failure (resolved-empty = absence; no
 * fallback figure is invented). The ceiling is chain-adaptive — read from
 * the live block gas limit, never a hardcoded cap.
 *
 * The process is read whichever path made it: the Core's getter for a direct
 * process, the batch verifier's logs from the deployment block for a batched
 * one. The count is of landed orders.
 */

import { usePublicClient } from "wagmi";
import { isNewProcessId, readProcessResolveCapacity, type ProcessResolveCapacity } from "@figaro-protocol/sdk";
import { getRetiredBatchVerifiers } from "@/lib/core/batchVerifiers";
import { CONTRACTS, getBatchVerifier } from "@/lib/core/contracts";
import { deploymentBlock } from "@/lib/core/eventCache";
import { presentValue, readNetwork } from "@/lib/shared/networkRead";
import { useNetworkRead } from "@/lib/shared/useNetworkRead";

export default function useProcessResolveCapacity(
    processId: `0x${string}` | undefined,
): ProcessResolveCapacity | null {
    const publicClient = usePublicClient();
    // A process with nothing to read is asked nothing. The figure is shown
    // only for the process it was read for: null while it is read, and when
    // the read failed (the line it would have drawn is not drawn).
    const readable = !!publicClient && !!processId && !isNewProcessId(processId);
    const read = useNetworkRead(
        readable ? [publicClient?.chain?.id, processId] : null,
        // `undefined` keeps the SDK's default cap on one transaction.
        () => readNetwork("useProcessResolveCapacity", () => readProcessResolveCapacity(
            publicClient as NonNullable<typeof publicClient>, CONTRACTS.core, processId as `0x${string}`, undefined, {
                batchVerifier: getBatchVerifier() ?? undefined,
                retiredBatchVerifiers: getRetiredBatchVerifiers(),
                fromBlock: deploymentBlock(),
            },
        )),
    );
    return presentValue(read);
}
