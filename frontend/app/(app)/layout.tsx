import { Providers } from "../providers";
import { ThemeScript } from "@/components/ui/ThemeScript";
import { Header } from "@/components/shared/Header";
import { WalletTierFooter } from "@/components/shared/WalletTierFooter";

// The whole site is statically exported (`output: 'export'` in
// next.config.mjs) — no server runtime. Wallet-dependent pages in this group
// read window.ethereum + wagmi client state, but only AFTER mount
// (the `useMounted` hydration gate — first render matches the prerendered
// shell, never `ssr:true`), so the static shell hydrates cleanly. The
// id-bearing detail routes (`/orders/view`, `/audit/view`, `/s/view`,
// `/s/checkout`) read their open-world id from a query param via
// `useSearchParams` behind a Suspense boundary — the id is unknowable at
// build time, so it can never be a route segment. Security headers + CSP are
// applied at the hosting/CDN layer, not per-request (a static export runs no
// middleware).

/**
 * Layout for the (app) tier — wallet-aware routes that mount the full
 * `<Providers>` stack (WagmiProvider, QueryClient, ChainGuard,
 * CommerceProvider, HandoffCleanupProvider, CommitmentSignPreviewProvider,
 * ConfigurationBanner, ClientInit, Toaster, RpcBanner) and the
 * wallet-aware `<Header>` (with ConnectWallet + YourTurnBadge).
 *
 * The canonical inventory of (app) routes is the directory listing of
 * `app/(app)/`. (the publication pages live in `(marketing)/`;
 * `/financials/[processId]` and `/verify` were merged into `/audit/*`.)
 *
 * Routes that read like reference but live in `app/(marketing)/` —
 * `/clauses`, `/processes`, `/agents`, `/trade`,
 * `/spec`, `/security`, `/clauses` (publication) — are intentionally NOT here:
 * they're publication-shaped and don't pull the wallet provider. Don't
 * cross-list them in (app) navs.
 *
 * `tests/lib/marketingWalletScope.test.ts` holds the marketing side of the
 * split; `tests/components/NoWalletPagesCoverage.test.ts` holds that every page
 * here reads without a wallet.
 */
export default function AppLayout({ children }: { children: React.ReactNode }) {
    return (
        <>
            {/* The stored theme on <html> before first paint (lib/shared/theme.ts),
                outside the providers so the prerendered page carries it. */}
            <ThemeScript />
            <Providers>
                <div className="min-h-screen flex flex-col">
                    <Header />
                    <main id="main-content" className="flex-1">{children}</main>
                    <WalletTierFooter />
                </div>
            </Providers>
        </>
    );
}
