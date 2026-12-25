import type { ReactNode } from "react";
import { Providers } from "@/app/providers";
import { ThemeScript } from "@/components/ui/ThemeScript";
import { Header } from "@/components/shared/Header";
import { WalletTierFooter } from "@/components/shared/WalletTierFooter";
import { cn } from "@/lib/shared/utils";

/**
 * The shell of the pages that load a wallet: the `(app)` and `(tools)` layouts
 * render this and nothing else. The stored theme goes on the page before the
 * providers; the provider stack (`app/providers.tsx`) wraps the wallet-aware
 * `Header`, the page's `main` (the one the root layout's skip link names) and
 * the footer. `mainClassName` is what a tier's pages need of `main` beyond
 * filling the column: the designer's canvas takes the height left.
 *
 * `(marketing)/layout.tsx` mounts no provider and no theme script, and is no
 * part of this.
 */
export function WalletTierShell({ mainClassName, children }: { mainClassName?: string; children: ReactNode }) {
    return (
        <>
            {/* The stored theme on <html> before first paint (lib/shared/theme.ts),
                outside the providers so the prerendered page carries it. */}
            <ThemeScript />
            <Providers>
                <div className="min-h-screen flex flex-col">
                    <Header />
                    <main id="main-content" className={cn("flex-1", mainClassName)}>{children}</main>
                    <WalletTierFooter />
                </div>
            </Providers>
        </>
    );
}
