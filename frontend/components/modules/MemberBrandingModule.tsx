/**
 * components/modules/MemberBrandingModule.tsx — MemberLogo, the member's
 * logo rendered from IPFS/HTTP with initials/emoji/neutral fallbacks.
 */
"use client";

import { ContentImage } from "@/components/shared/ContentImage";
import { InitialsAvatar } from "@/components/shared/InitialsAvatar";
import { useMemberBranding } from "@/lib/registries/useMemberBranding";
import { resolveMemberDocumentUri } from "@/lib/shared/ipfsService";

/**
 * MemberLogo — renders the member's logo from IPFS/HTTP, with two
 * possible fallbacks: an initials block (when `fallbackName` is supplied)
 * colored by the seller's accent, or a plain emoji (backward-compatible
 * default for consumers that don't pass a name).
 */
interface MemberLogoProps {
    sellerAddress: `0x${string}` | undefined;
    /** The seller's OWN glyph, when they set one. Absent ⇒ a neutral placeholder
     *  (never a coined default). */
    fallbackEmoji?: string;
    /**
     * Seller's display name. When provided, the fallback path renders a
     * 2-letter initials block tinted with the seller's accentColor (or
     * neutral gray if no accent). Mirrors the discover-card InitialsAvatar.
     */
    fallbackName?: string;
    className?: string;
    size?: number;
}

export function MemberLogo({
    sellerAddress,
    fallbackEmoji,
    fallbackName,
    className,
    size = 48,
}: MemberLogoProps) {
    const { branding, isLoading } = useMemberBranding(sellerAddress);
    // IPFS-only: a raw http(s) branding locator is attacker-authorable and
    // hotlinking it deanonymizes the viewer (finding 3). Non-IPFS logos resolve
    // to null and fall through to the initials / neutral placeholder below.
    const logoURI = branding?.logoURI && resolveMemberDocumentUri(branding.logoURI) ? branding.logoURI : null;

    if (isLoading) {
        return (
            <div
                className={className}
                style={{ width: size, height: size }}
                aria-hidden="true"
            >
                <div className="w-full h-full bg-subtle rounded animate-pulse" />
            </div>
        );
    }

    // The logo itself is the shared image (`ContentImage`), which shows the
    // fallback below when the load fails and tries a new logo afresh.
    if (logoURI) {
        return (
            <ContentImage
                src={logoURI}
                alt="Seller logo"
                size={size}
                className={className}
                fallback={<LogoFallback fallbackName={fallbackName} fallbackEmoji={fallbackEmoji} className={className} size={size} />}
            />
        );
    }
    return <LogoFallback fallbackName={fallbackName} fallbackEmoji={fallbackEmoji} className={className} size={size} />;
}

/** What stands for a member with no logo to show: the name's initials, else
 *  the member's own glyph, else a neutral block. */
function LogoFallback({ fallbackName, fallbackEmoji, className, size }: Pick<MemberLogoProps, "fallbackName" | "fallbackEmoji" | "className"> & { size: number }) {
    // Initials fallback — preferred when a name is supplied. Shares
    // components/shared/InitialsAvatar with the discover-card listing.
    if (fallbackName) {
        return (
            <InitialsAvatar
                name={fallbackName}
                size={size}
                radius={6}
                fontSize={Math.max(10, Math.floor(size * 0.32))}
                className={className}
                aria-hidden
            />
        );
    }

    // The seller's OWN glyph when they set one; otherwise a NEUTRAL placeholder —
    // never a coined stand-in (resolved-empty = absence).
    if (fallbackEmoji) {
        return (
            <span
                className={className}
                style={{
                    fontSize: `${size * 0.6}px`,
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    width: size,
                    height: size,
                }}
                aria-hidden="true"
            >
                {fallbackEmoji}
            </span>
        );
    }
    return (
        <span
            className={className}
            style={{ width: size, height: size, display: "block" }}
            aria-hidden="true"
        >
            <span className="block w-full h-full bg-subtle rounded" />
        </span>
    );
}
