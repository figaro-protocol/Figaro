import type { Metadata } from "next";
import { withOg } from "@/lib/shared/pageMetadata";
import Link from "@/components/shared/Link";
import { DraftsList } from "./_components/DraftsList";
import { PublishedList } from "./_components/PublishedList";
import { ClausesList } from "./_components/ClausesList";
import { RegisteredAgreementsReclaim } from "./_components/RegisteredAgreementsReclaim";
import { Breadcrumb } from "@/components/shared/Breadcrumb";

export const metadata: Metadata = withOg({
    title: "Designer — Figaro",
    description: "Compose a Figaro process design on the composition canvas. Drafts persist locally; publish to the on-chain list of keys, under the process design kind, when ready.",
});

export default function DesignerLanding() {
    return (
        <div className="min-h-screen bg-canvas">
            <section className="container mx-auto px-6 pt-24 pb-12 max-w-3xl">
                <Breadcrumb
                    items={[
                        { label: "Process designs", href: "/processes" },
                        { label: "Designer" },
                    ]}
                />
                <h1 className="text-heading-h1 text-ink-heading mb-6">
                    Compose a process design.
                </h1>
                <p className="text-body-lead text-ink-body max-w-2xl mb-4">
                    A process design composes agreements into a design anyone can use and reuse; each run of it is a process. It is anchored on the on-chain list of keys, under the process design kind,. Full explanation of how one is composed: <Link href="/processes" className="underline">/process designs</Link>.
                </p>
                <div className="mt-8">
                    <Link
                        href="/processes/designer/new?fresh=1"
                        className="inline-flex rounded-tile border border-ink-primary bg-ink-primary text-paper px-5 py-2.5 text-sm font-semibold hover:bg-ink-body"
                    >
                        Start a blank process design
                    </Link>
                </div>
            </section>

            <section className="container mx-auto px-6 pb-12 max-w-3xl border-t border-default pt-12">
                <h2 className="text-heading-h2 text-ink-heading mb-6">
                    Your drafts
                </h2>
                <p className="text-sm text-ink-muted mb-6 max-w-2xl">
                    Designs you&apos;ve saved from the composition canvas. Drafts are kept in this browser&apos;s local storage; they don&apos;t leave your machine.
                </p>
                <DraftsList />
            </section>

            <section className="container mx-auto px-6 pb-12 max-w-3xl border-t border-default pt-12">
                <h2 className="text-heading-h2 text-ink-heading mb-6">
                    Your published process designs
                </h2>
                <p className="text-sm text-ink-muted mb-6 max-w-2xl">
                    Designs published to the on-chain list of keys, under the process design kind by the connected wallet, or by the address a link names with <code>?wallet=0x…</code>. Reconstructed from <code>Registered</code> events filtered by that address.
                </p>
                <PublishedList />
            </section>

            <section className="container mx-auto px-6 pb-12 max-w-3xl border-t border-default pt-12">
                <h2 className="text-heading-h2 text-ink-heading mb-6">
                    Your registered agreements
                </h2>
                <p className="text-sm text-ink-muted mb-6 max-w-2xl">
                    Agreements registered on the on-chain list of keys, under the agreement kind by the connected wallet, or by the address a link names with <code>?wallet=0x…</code>, reconstructed from <code>Registered</code> events filtered by that address. Only the wallet that registered an agreement reclaims its stake. Reclaiming a stake returns it and de-surfaces the agreement for new compositions; the binding stays anchored, and every process design already composed from it keeps reading it.
                </p>
                <RegisteredAgreementsReclaim />
            </section>

            <section className="container mx-auto px-6 pb-12 max-w-3xl border-t border-default pt-12">
                <h2 className="text-heading-h2 text-ink-heading mb-6">
                    Your clauses
                </h2>
                <p className="text-sm text-ink-muted mb-6 max-w-2xl">
                    Clauses registered on the on-chain list of keys, under the clause kind by the connected wallet, or by the address a link names with <code>?wallet=0x…</code>. Reconstructed from <code>Registered</code> events filtered by that address. Clauses are first-write-wins and immutable once registered: each is keyed by the hash of its pinned spec.
                </p>
                <ClausesList />
            </section>

        </div>
    );
}
