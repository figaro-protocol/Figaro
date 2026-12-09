"use client";

import { useCallback } from "react";
import { useConnect } from "wagmi";
import { useOfferedWallets, useWalletPicker } from "@/hooks/useWalletChoice";

/**
 * Connect a wallet from a connect affordance.
 *
 * With one wallet offered (`useOfferedWallets`), it connects that wallet at
 * once. With several, it opens the wallet picker, which lists each wallet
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
        if (offered.length === 1) {
            connect({ connector: offered[0] });
            return;
        }
        setOpen(true);
    }, [connect, offered, setOpen]);
}
