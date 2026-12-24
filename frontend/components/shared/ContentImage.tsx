/**
 * components/shared/ContentImage.tsx
 *
 * Renders either an <img> (for a locator of IPFS content: `ipfs://`, an
 * `/ipfs/` path or a bare CID) or an emoji <span>,
 * detecting the source format automatically. When an `<img>` fails to
 * load (network error, missing IPFS gateway, broken pin), an optional
 * `fallback` ReactNode is rendered in its place — typically an initials
 * block or a neutral placeholder.
 *
 * Images resolve IPFS-only (`resolveMemberDocumentUri`): a raw http(s) locator from
 * permissionless member/catalog data is a tracking-pixel / IP-deanonymization
 * vector, so it renders the fallback rather than hotlinking (finding 3).
 */
"use client";

import { useState } from "react";
import type { ReactNode } from "react";
import { resolveMemberDocumentUri } from "@/lib/shared/ipfsService";
import { useDepsChanged } from "@/lib/shared/useDepsChanged";

export function ContentImage({
    src,
    alt,
    className,
    size,
    fallback,
}: {
    src: string;
    alt: string;
    className?: string;
    /** A fixed square box in pixels, the image covering it. With a size the
     *  image carries the caller's classes only, never the default ones. */
    size?: number;
    fallback?: ReactNode;
}) {
    const [hasFailed, setHasFailed] = useState(false);
    // A new source gets a fresh load, reset during render on the render it
    // changes (`useDepsChanged`): a failed load speaks for its own source only.
    if (useDepsChanged([src])) setHasFailed(false);
    // IPFS-only: a raw http(s) locator resolves to null and renders the
    // fallback, never a hotlink to an attacker-chosen host (finding 3).
    const resolved = resolveMemberDocumentUri(src);
    const isLocator = resolved !== null || src.startsWith("http://") || src.startsWith("https://");

    if (isLocator) {
        if (!resolved || (hasFailed && fallback !== undefined)) return fallback !== undefined ? <>{fallback}</> : null;
        // eslint-disable-next-line @next/next/no-img-element -- This renderer intentionally supports arbitrary IPFS content URIs at runtime.
        return (
            <img
                src={resolved}
                alt={alt}
                {...(size === undefined
                    ? { className: className ?? "w-12 h-12 rounded object-cover" }
                    : { className, width: size, height: size, style: { objectFit: "cover" as const } })}
                loading="lazy"
                onError={() => setHasFailed(true)}
            />
        );
    }
    // No source ⇒ ABSENCE (the optional fallback, else nothing) — never a coined
    // emoji stand-in. A non-empty `src` that names no content is the seller's own chosen glyph.
    if (!src) return fallback !== undefined ? <>{fallback}</> : null;
    return (
        <span className={className ?? "text-3xl"} aria-hidden="true">
            {src}
        </span>
    );
}
