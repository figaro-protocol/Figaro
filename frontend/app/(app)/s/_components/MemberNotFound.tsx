import type { ReactNode } from "react";
import Link from "@/components/shared/Link";
import { PAGE_UNREAD_FRAME, PageEyebrow } from "@/components/shared/PageUnread";
import { truncateHex } from "@/lib/shared/formatHex";

/**
 * MemberNotFound — what a seller's page (`/s/view`, `/s/checkout`) shows when
 * the catalogs were read and none is this address's: the address has no
 * member page. `children` is what the page adds between the heading and the
 * way back; `action` stands beside the way back.
 */
export function MemberNotFound({ address, children, action }: { address: string; children?: ReactNode; action?: ReactNode }) {
    const back = (
        <Link href="/discover" className="inline-block underline text-sm text-ink-primary hover:text-ink-body">
            ← Back to discover
        </Link>
    );
    return (
        <div className={`${PAGE_UNREAD_FRAME} space-y-4`}>
            <PageEyebrow>Member not found</PageEyebrow>
            <h1 className="text-3xl font-bold text-ink-primary">No member page for {truncateHex(address, { head: 10, tail: 0 })}</h1>
            {children}
            {action ? <div className="flex items-center gap-3 pt-2">{action}{back}</div> : back}
        </div>
    );
}
