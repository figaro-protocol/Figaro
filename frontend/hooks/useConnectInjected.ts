"use client";

import { useCallback } from "react";
import { useConnect } from "wagmi";
import { useOfferedWallets, useWalletPicker } from "@/hooks/useWalletChoice";
import { isQrConnector } from "@/lib/shared/qrWalletConnector";

/**
 * Connect a wallet from a connect affordance.
 *
 * With one wallet offered (`useOfferedWallets`), it connects that wallet at
 * once, unless that wallet is the QR connection, which the picker pairs. With several, it opens the wallet picker, which lists each wallet
 * under the name and icon it announced. With none, it opens the picker,
 * which says no wallet was found in this browser. While the providers are
 * being read it does nothing.
 */
export function useConnectInjected(): () => void {
    const { connect } = useConnect();
    const offered = useOfferedWallets();
    const setOpen = useWalletPicker((state) => state.setOpen);

    return useCallback(() => {
        if (offered === null) return;
        // The QR connector is chosen in the picker, which draws its pairing code.
        if (offered.length === 1 && !isQrConnector(offered[0])) {
            connect({ connector: offered[0] });
            return;
        }
        setOpen(true);
    }, [connect, offered, setOpen]);
}
