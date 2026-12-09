import type { Metadata } from "next";
import { withOg } from "@/lib/shared/pageMetadata";
import Link from "@/components/shared/Link";
import { MemberDiscovery } from "./_components/MemberDiscovery";

export const metadata: Metadata = withOg({
    title: "Discover members — Figaro",
    description:
        "Browse members — buyers and sellers — across the Figaro ecosystem. Filter by your location, search by name, pick a process design. Click a member to open their process design's runtime and start a bonded commitment.",
});

export default function DiscoverPage() {
    return (
        <section className="container mx-auto px-6 pt-16 pb-24 max-w-5xl">
            <h1 className="text-heading-h1 text-ink-heading mb-3">
                Members on this network.
            </h1>
            <p className="text-sm text-ink-muted mb-4">
                Buyers and sellers alike publish a profile here &mdash; to appear yourself, register on{" "}
                <Link href="/members" className="underline hover:text-ink-primary">/members</Link>.
            </p>
            <p className="text-sm text-ink-muted mb-4">
                This page lists every member whose stake is live, whether it sells, buys or
                both. The whole list is in{" "}
                <Link href="/registries?family=members" className="underline hover:text-ink-primary">the registry explorer</Link>
                {" "}&mdash; every registered wallet.
            </p>
            <p className="text-base text-ink-body leading-relaxed max-w-2xl mb-10">
                A member that sells under a process design is one you can order
                from directly &mdash; a workshop, a tailor, a carrier, a service
                &mdash; each running its own wallet, with no company in between. Nothing near you?
                The registry fills as members join, and this page is where
                they appear &mdash; it reads the chain live, never a curated
                list. You filter by what is close to you, pick one, and place a bonded
                order &mdash; a single commit, signed by both of you, locks
                both bonds at once.
            </p>
            <p className="text-sm text-ink-muted mb-10">
                New to this? <Link href="/members" className="underline hover:text-ink-primary">See what membership is</Link>, or read{" "}
                <Link href="/trade" className="underline hover:text-ink-primary">one trade, lived</Link> end to end.
            </p>
            <MemberDiscovery />
        </section>
    );
}
