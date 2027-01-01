"use client";

/**
 * useWalletProcessIds — the processes `address` has participated in (as buyer
 * or seller), one summary per process (`summarizeProcesses`), newest first.
 *
 * FigaroCore: orders are Active at commit time (no Pending state). The orders
 * are `useOrdersOfWallet`'s, the one wallet-wide order read, and so are its
 * rules: kept current with the chain, `failed` when the history could not be
 * read, never an empty list.
 *
 * `read.ownAct`: the caller acts on the list (the workspace opens the
 * wallet's first process to attest and resolve in it), so a read that fails
 * after an answer keeps that answer.
 */

import { useMemo } from "react";
import { useOrdersOfWallet } from "@/hooks/useProcessOrders";
import type { HistoryReadOptions } from "@/lib/core/eventCache";
import { summarizeProcesses, type ProcessSummary } from "@/lib/core/walletProcessQueries";
import { mapRead, type NetworkRead } from "@/lib/shared/networkRead";

export function useWalletProcessIds(address: string | undefined, read: HistoryReadOptions = {}): NetworkRead<ProcessSummary[]> {
    const orders = useOrdersOfWallet(address, read);
    return useMemo(() => mapRead(orders, summarizeProcesses), [orders]);
}
