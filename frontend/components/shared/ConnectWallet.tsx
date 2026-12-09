"use client";

import { useAccount, useDisconnect } from "wagmi";
import { Button } from "@/components/ui/Button";
import { NO_WALLET_FOUND } from "@/components/shared/WalletPicker";
import { useConnectInjected } from "@/hooks/useConnectInjected";
import { useOfferedWallets } from "@/hooks/useWalletChoice";
import { useMounted } from "@/lib/shared/useMounted";
import { truncateHex } from "@/lib/shared/formatHex";

/**
 * ConnectWallet — the connect affordance of the header and of `WalletGate`.
 *
 * Renders:
 *  - disconnected, with one wallet or several in this browser (or pre-mount,
 *    to avoid a hydration mismatch — see `useMounted`): a "Connect Wallet"
 *    button. With one wallet a click connects it; with several a click opens
 *    the wallet picker (`WalletPicker`), which lists each wallet under the
 *    name and icon it announced by EIP-6963. The button is disabled while
 *    the providers are being read. That exact string is load-bearing —
 *    devnet e2e specs poll for it to disappear
 *    (`tests/e2e/devnet-helpers.ts` `waitForConnected`).
 *  - disconnected, with no wallet in this browser: one line saying so, and
 *    nothing else in its place.
 *  - connected: the truncated address + a Disconnect button.
 *
 * Connecting is a signing prerequisite, never a login: every page shows
 * what it reads before any wallet connects.
 *
 * The header (`Header`, `ToolsHeader`) and `WalletGate` are the only
 * sanctioned placements (per `WalletGate`'s own doc comment) — mount this
 * nowhere else.
 */
export function ConnectWallet() {
    const { address, isConnected } = useAccount();
    const { disconnect } = useDisconnect();
    const connectInjected = useConnectInjected();
    const offered = useOfferedWallets();
    const mounted = useMounted();

    if (mounted && isConnected && address) {
        return (
            <div className="flex items-center gap-2">
                <span
                    className="rounded-md border border-default bg-paper px-3 py-2 text-sm font-medium text-ink-primary"
                    data-testid="connect-wallet-address"
                >
                    {truncateHex(address)}
                </span>
                <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => disconnect()}
                    data-testid="disconnect-wallet"
                >
                    Disconnect
                </Button>
            </div>
        );
    }

    if (mounted && offered !== null && offered.length === 0) {
        return (
            <span className="text-sm text-ink-muted" data-testid="connect-wallet-none">
                {NO_WALLET_FOUND}
            </span>
        );
    }

    return (
        <Button
            type="button"
            size="sm"
            onClick={connectInjected}
            disabled={offered === null}
            data-testid="connect-wallet"
        >
            Connect Wallet
        </Button>
    );
}
