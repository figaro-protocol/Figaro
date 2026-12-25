"use client";

/**
 * QueryParamPage — the one shell for a page whose subject rides in a query
 * parameter (a process id, a seller wallet, a design's slug). The subject is an
 * open-world id, so it is read client-side rather than from a build-time route
 * segment: the page prerenders to a static shell and hydrates against chain +
 * IPFS (`output: 'export'` in `next.config.mjs`).
 *
 * `useSearchParams` needs a Suspense boundary for the static-export prerender;
 * `SearchParamsBoundary` is that boundary, with the loading line as its
 * fallback (under the page's `title` when the caller gives one), for a page
 * that reads optional parameters itself.
 *
 * A missing parameter, or one whose shape `validate` refuses, names no
 * subject: the subject's view never mounts on it, and the page's place says in
 * one line what the page shows and that its address names none, the way
 * `/orders` says its list is one address's and none is named
 * (`tests/components/NoWalletPagesCoverage.test.ts`). No read
 * starts and no default subject stands in (docs/OPEN_WORLD.md § 1 "No
 * fallbacks").
 *
 * The page has one top heading either way. With a subject, the subject's view
 * carries it. With none, the shell carries the page's own `title` above its
 * line. The loading line stands under that same `title`, so the exported HTML
 * has a top heading; it is marked `query-param-loading`, and a visit that
 * names a subject is past it only when the line is gone and the subject's own
 * heading stands (`tests/e2e/crawl.stranger.spec.ts`).
 */

import { Suspense, type ReactNode } from "react";
import { useSearchParams } from "next/navigation";
import { isAddress, type Address, type Hex } from "viem";
import { isBytes32Hex } from "@/lib/shared/evm";

export function SearchParamsBoundary({ title, children }: { title?: string; children: ReactNode }) {
    return (
        <Suspense
            fallback={
                <QueryParamFrame title={title}>
                    <p className="text-sm text-ink-muted" data-testid="query-param-loading">Loading…</p>
                </QueryParamFrame>
            }
        >
            {children}
        </Suspense>
    );
}

/** A process id or any 32-byte hash. */
export const processIdParam = (value: string): value is Hex => isBytes32Hex(value);
/** A wallet address. */
export const walletParam = (value: string): value is Address => isAddress(value);
/** A design's slug: any non-empty string (drafts and published designs name it freely). */
export const slugParam = (value: string): value is string => value.length > 0;

export interface QueryParamPageProps<Value extends string> {
    /** The query parameter that names the subject. */
    param: string;
    /** The parameter's shape; a value it refuses names no subject. */
    validate: (value: string) => value is Value;
    /** What the page shows, as the end of "This page shows …": the one line a
     *  visit that names no subject reads. */
    shows: string;
    /** The page's own title: the top heading of a visit that names no subject. */
    title: string;
    children: (value: Value) => ReactNode;
}

export function QueryParamPage<Value extends string>(props: QueryParamPageProps<Value>) {
    return (
        <SearchParamsBoundary title={props.title}>
            <QueryParamRecord {...props} />
        </SearchParamsBoundary>
    );
}

function QueryParamRecord<Value extends string>({ param, validate, shows, title, children }: QueryParamPageProps<Value>) {
    const value = useSearchParams().get(param);
    if (value === null || !validate(value)) {
        return (
            <QueryParamNone title={title}>
                This page shows {shows}, and its address names none: add <code>?{param}=…</code> to it.
            </QueryParamNone>
        );
    }
    return <>{children(value)}</>;
}

/** The place of a page whose address names no subject: the one line that says
 *  what the page shows and that its address names none, under the page's own
 *  `title` when the caller gives one (a page that reads its parameters itself
 *  and has its heading elsewhere gives none). */
export function QueryParamNone({ title, children }: { title?: string; children: ReactNode }) {
    return (
        <QueryParamFrame title={title}>
            <p className="text-sm text-ink-muted" data-testid="query-param-none">{children}</p>
        </QueryParamFrame>
    );
}

/** The frame of the page's own lines: its `title`, when given, above them. */
function QueryParamFrame({ title, children }: { title?: string; children: ReactNode }) {
    return (
        <div className="container mx-auto px-6 py-12">
            {title && <h1 className="text-heading-h2 text-ink-heading mb-4">{title}</h1>}
            {children}
        </div>
    );
}
