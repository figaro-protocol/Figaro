"use client";

import Link from "@/components/shared/Link";
import { REPOSITORY_URL, repositoryBlob } from "@/lib/shared/repository";

/**
 * The footer is the LEGAL/IDENTITY strip only:
 * the site-map columns died with the per-page "More on…" closers — the nav
 * tree (`NavTreeRow`, fed by `MARKETING_MAP`) is the ONE wayfinding surface
 * on desktop, the drawer on mobile. Do not regrow link columns here. The
 * builder manual is linked here too, so a builder reaches it from any page;
 * the FAQ link always opens `/faq`.
 *
 * The pages that load a wallet, the `(app)` and `(tools)` layouts, pass
 * `ownEndpoints` through `WalletTierFooter`: their footer also links `/endpoints`, where any visitor sets
 * the chain endpoint this browser reads through. A marketing page loads no
 * wallet and carries no such link.
 */
export function Footer({ ownEndpoints = false }: { ownEndpoints?: boolean } = {}) {
    return (
        <footer className="border-t border-default bg-canvas">
            <div className="container mx-auto px-6 py-8 flex flex-col gap-4 text-xs text-ink-muted sm:flex-row sm:items-start sm:justify-between">
                <div className="flex flex-wrap gap-x-5 gap-y-1">
                    <a
                        href={REPOSITORY_URL}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-focus rounded"
                    >
                        GitHub
                    </a>
                    <a
                        href={repositoryBlob("LICENSE")}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-focus rounded"
                    >
                        MIT license
                    </a>
                    <Link
                        href="/about"
                        className="hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-focus rounded"
                    >
                        Who is behind this
                    </Link>
                    <Link
                        href="/security"
                        className="hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-focus rounded"
                    >
                        Security
                    </Link>
                    {/* The builder manual is the docs-site, a separate build
                        under /docs: a plain anchor, so the browser loads it. */}
                    <a
                        href="/docs/"
                        className="hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-focus rounded"
                    >
                        Builder manual
                    </a>
                    <Link
                        href="/faq"
                        className="hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-focus rounded"
                    >
                        FAQ
                    </Link>
                    {ownEndpoints && (
                        <Link
                            href="/endpoints"
                            data-testid="footer-own-endpoints"
                            className="hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-focus rounded"
                        >
                            Your own endpoints
                        </Link>
                    )}
                </div>
                <div className="space-y-1 sm:text-right">
                    <p>Figaro is a registered trademark. &copy; {new Date().getFullYear()} Figaro Protocol. All rights reserved.</p>
                    <p>Provided as-is, without warranty of any kind. No liability is accepted for loss, damages, or bugs. Use at your own risk.</p>
                </div>
            </div>
        </footer>
    );
}
