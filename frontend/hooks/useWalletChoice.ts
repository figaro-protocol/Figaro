"use client";

import { useEffect, useState } from "react";
import { useConnectors, type Connector } from "wagmi";
import { create } from "zustand";
import { offeredWallets } from "@/lib/shared/connectors";
import { loadQrWalletConnector } from "@/lib/shared/qrWalletConnector";
import { useWalletConnectProjectId } from "@/lib/shared/walletConnectSetting";

function sameWallets(a: readonly Connector[], b: readonly Connector[]): boolean {
    return a.length === b.length && a.every((connector, i) => connector.uid === b[i]?.uid);
}

/**
 * The wallets this browser offers, read from wagmi's live connector list
 * through `offeredWallets` (`lib/shared/connectors.ts`), and, last, the QR
 * connector for a wallet on another device while this browser holds a
 * WalletConnect project id (`loadQrWalletConnector`). With no id the QR
 * connector is never loaded; one that does not load or whose provider does
 * not start is not offered.
 *
 * `null` while the providers are being read, and on the server; then the
 * list, which is empty when the browser has no wallet. The list follows the
 * connector list and the id, so a wallet that announces itself late is added
 * when it does.
 */
export function useOfferedWallets(): Connector[] | null {
    const connectors = useConnectors();
    const projectId = useWalletConnectProjectId((state) => state.projectId);
    const [offered, setOffered] = useState<Connector[] | null>(null);

    useEffect(() => {
        let live = true;
        void (async () => {
            const qr = projectId ? await loadQrWalletConnector(projectId) : null;
            const list = await offeredWallets(qr ? [...connectors, qr] : connectors);
            // The same wallets keep the same state, so a connector list that
            // is rebuilt with the same entries renders nothing again.
            if (live) setOffered((previous) => (previous !== null && sameWallets(previous, list) ? previous : list));
        })();
        return () => {
            live = false;
        };
    }, [connectors, projectId]);

    return offered;
}

interface WalletPickerState {
    open: boolean;
    setOpen: (open: boolean) => void;
}

/**
 * Whether the wallet picker is open. One picker is mounted per page
 * (`components/shared/WalletPicker.tsx`, in `app/providers.tsx`); every
 * connect affordance opens that one.
 */
export const useWalletPicker = create<WalletPickerState>((set) => ({
    open: false,
    setOpen: (open) => set({ open }),
}));
