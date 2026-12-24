"use client";

import { ConnectWallet } from "@/components/shared/ConnectWallet";
import { YourTurnBadge } from "@/components/shared/YourTurnBadge";
import { HeaderShell } from "@/components/shared/HeaderShell";
import { ThemeControl } from "@/components/ui/ThemeControl";
import { NAV_LINKS_APP_DRAWER } from "@/components/shared/navLinks";
import { useWalletConnected } from "@/hooks/useWalletConnected";
import { usePathname } from "next/navigation";

/**
 * Wagmi-aware header for the `(app)` and `(tools)` routes
 * (`WalletTierShell`). Same shell chrome as `MarketingHeader`, with two
 * divergences:
 *
 *  1. Right cluster is `<ThemeControl>`, then `<YourTurnBadge>` (when
 *     connected) + `<ConnectWallet>`. Discover is intentionally absent.
 *  2. The mobile drawer uses `NAV_LINKS_APP_DRAWER` (the doors, then the
 *     "Your wallet" group). On desktop the wallet's pages are the "Your
 *     wallet" menu of the shared row (`NavTreeRow`), on every tier.
 */
export function Header() {
    const walletConnected = useWalletConnected();
    const pathname = usePathname();
    // /audit is the spectator surface — anyone verifies with no wallet and
    // no account; the header offers no wallet affordance there, only the
    // theme control.
    const onSpectator = pathname.startsWith("/audit");
    return (
        <HeaderShell
            right={
                <>
                    <ThemeControl />
                    {!onSpectator && (
                        <>
                            {walletConnected && <YourTurnBadge />}
                            <ConnectWallet />
                        </>
                    )}
                </>
            }
            mobileLinks={NAV_LINKS_APP_DRAWER}
        />
    );
}
