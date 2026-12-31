import Link from "@/components/shared/Link";
import { cn } from "@/lib/shared/utils";
import { sellerPageHref } from "@/lib/registries/memberListing";

/** The link from a member's own screens to the page everyone sees. */
export function PublicProfileLink({ address, className }: { address: string; className?: string }) {
    return (
        <Link href={sellerPageHref(address)} className={cn(className, "text-sm text-ink-muted hover:text-ink-heading underline")}>
            View public profile →
        </Link>
    );
}
