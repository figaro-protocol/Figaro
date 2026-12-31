/**
 * The layout of a route whose page is a client component ("use client": it
 * reads its parameters client-side). Such a page exports no metadata, so its
 * metadata rides on a layout that passes its children through: the one
 * static-export-compatible home for a client page's own og card. Each route's
 * `layout.tsx` holds its own `metadata` and exports this as its default.
 */
export function PassThroughLayout({ children }: { children: React.ReactNode }) {
    return children;
}
