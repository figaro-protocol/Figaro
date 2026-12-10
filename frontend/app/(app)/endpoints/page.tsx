import type { Metadata } from "next";
import { withOg } from "@/lib/shared/pageMetadata";
import { OnboardingEndpointsForm } from "@/components/members/OnboardingEndpointsForm";
import { SwapCoordinatorSetting } from "@/components/runtime/SwapCoordinatorSetting";
import { QuoteTokenSetting } from "@/components/runtime/QuoteTokenSetting";
import { WalletConnectSetting } from "@/components/runtime/WalletConnectSetting";
import { MessageTransportSetting } from "@/components/runtime/MessageTransportSetting";

export const metadata: Metadata = withOg({
    title: "Your endpoints — Figaro",
    description: "Optional. The chain RPC this browser reads through, the IPFS node or pinning service it publishes to, the gateway it reads content through, an analyst. Stored in this browser only, never pinned, never published.",
});

/**
 * /endpoints — this browser's own endpoints, for any visitor: no wallet and no
 * registration are asked. Outside the member pages so a visitor who only reads
 * finds it; every page that loads a wallet links here from its footer. The
 * member wizard keeps the same form as its own step (`/members/endpoints`).
 * The swap coordinator this browser names for the page's chain sits below
 * the endpoints (`SwapCoordinatorSetting`): it is this browser's setting too.
 * Below it, the token the checkout quotes the payment in (`QuoteTokenSetting`)
 * and the WalletConnect project id that lets a wallet on another device
 * connect by QR code (`WalletConnectSetting`), each kept in this browser.
 * Last, the message transport this browser asks first
 * (`MessageTransportSetting`), among the roles registered.
 */
export default function EndpointsPage() {
    return (
        <section className="container mx-auto px-6 pt-24 pb-24 max-w-2xl space-y-10">
            <div>
                <h1 className="text-heading-h1 text-ink-heading mb-4">
                    Your endpoints.
                </h1>
                <p className="text-body-lead text-ink-body">
                    Optional. These values configure this browser &mdash; they are
                    never pinned and never published. An empty chain RPC field
                    uses the site&apos;s free public endpoint, a courtesy for a
                    first look; if you need more, bring your own access. Publishing
                    needs an IPFS node or a pinning service of your own, unless
                    this site names a node.
                </p>
            </div>
            <OnboardingEndpointsForm />
            <SwapCoordinatorSetting />
            <QuoteTokenSetting />
            <WalletConnectSetting />
            <MessageTransportSetting />
        </section>
    );
}
