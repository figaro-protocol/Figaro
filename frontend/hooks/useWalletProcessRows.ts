"use client";

/**
 * useWalletProcessRows — one side of a wallet's commitments, one row each
 * with its counterparty, payment, token and state (`walletRowsOf`): as buyer,
 * one row per process; as seller, one row per order, root or sub-order alike.
 *
 * The orders are `useOrdersOfWallet`'s, the one wallet-wide order read, and so
 * are its rules: kept current with the chain, `failed` when the history could
 * not be read, never an empty list.
 */

import { useMemo } from "react";
import { useAccount } from "wagmi";
import { useOrdersOfWallet } from "@/hooks/useProcessOrders";
import { walletRowsOf, type PartyRole, type WalletCommitmentRow } from "@/lib/core/walletProcessQueries";
import { mapRead, type NetworkRead } from "@/lib/shared/networkRead";

/** The rows of `subject`, the connected wallet by default: every order is
 *  public, so a reader may name any address, and reading needs no wallet. */
export function useWalletProcessRows(role: PartyRole, subject?: `0x${string}`): { read: NetworkRead<WalletCommitmentRow[]> } {
    const { address: connected } = useAccount();
    const address = subject ?? connected;
    const orders = useOrdersOfWallet(address);
    return { read: useMemo(() => mapRead(orders, (all) => walletRowsOf(all, role, address)), [orders, role, address]) };
}
