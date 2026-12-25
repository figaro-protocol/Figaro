import type { Metadata } from "next";
import { WalletTierShell } from "@/components/shared/WalletTierShell";
import { ogCard } from "@/lib/shared/pageMetadata";

// Statically exported (`output: 'export'`) — same as the (app) and
// (marketing) tiers. The designer reads live network state (the list of keys (clause kind) →
// IPFS) client-side after mount; the prerendered HTML is only the shell.
// Security headers + CSP live at the hosting/CDN layer (a static export runs
// no middleware).

export const metadata: Metadata = {
    title: "Build on Figaro — Trade Infrastructure",
    description: "Design a trade workflow from protocol components. The protocol handles enforcement. Three levels of composition — no new contract risk required at Level 1.",
    // The card keeps its own shorter title and description; `ogCard` adds the
    // site name and the card image a hand-written block would drop.
    ...ogCard("Build on Figaro", "Design a trade workflow from protocol components. The protocol handles enforcement."),
};

/**
 * Layout for the builder/authoring tier (the process designer and the clause
 * registration form).
 *
 * Authoring publishes on-chain, so it needs the wallet: the tier takes the
 * same `WalletTierShell` as `(app)` (the provider stack, the wallet-aware
 * `<Header>` and the footer). Its `main` is a column that fills the height
 * left, which the designer's canvas takes. The designer routes live here,
 * not in `(app)/`.
 */
export default function BuildLayout({ children }: { children: React.ReactNode }) {
    return <WalletTierShell mainClassName="min-h-0 flex flex-col">{children}</WalletTierShell>;
}
