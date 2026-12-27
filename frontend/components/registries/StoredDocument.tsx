"use client";

/**
 * The pinned document, as stored — the disclosure under a clause or process design
 * row on `/registries`.
 *
 * The explorer describes a registration in the spec's own words. A reader who
 * has to reason about what a clause BINDS needs the document those words came
 * from, byte for byte, plus the digest the chain anchors and a way to see the
 * two agree. That is what this shows, and nothing more: the bytes the gateway
 * served, rendered as preformatted TEXT (content is data — it is never parsed
 * into markup and never rendered as HTML), the anchored hash beside them, and
 * the recomputation stated as a verdict. Where the served text reads
 * differently from the value the recomputation ran over — a repeated key, of
 * which the parse keeps the last; a key the parse drops — the panel says so
 * and shows that value in canonical form beside the served bytes.
 *
 * The read is the one the site already does everywhere else: the registration
 * event's own `contentURI`, resolved through `lib/shared/ipfsService` (the
 * user's own gateway when they configured one) and size-capped, so a
 * permissionlessly-registered pointer at a huge pin aborts mid-stream instead
 * of hanging the page. The arithmetic is `verifyStoredDocument` in the registries
 * read model — pure, and unit-tested there.
 *
 * The fetch fires only when the panel is OPENED: 100+ registered rows must not
 * each open a gateway round-trip on page load. A row's permalink is the
 * page's own anchor, `/registries#<row key>`; when the URL hash names this
 * row the panel opens itself after mount (never at first render — the export
 * is static, and a client-only initial state would mismatch the server's).
 */

import { useCallback, useEffect, useState } from "react";
import { useDepsChanged } from "@/lib/shared/useDepsChanged";
import { Disclosure } from "@/components/ui/Disclosure";
import { DEFAULT_IPFS_SERVICE, fetchCappedBinary, gatewayAnswer } from "@/lib/shared/ipfsService";
import {
    STORED_DOCUMENT_NOTE,
    verifyStoredDocument,
    type StoredDocumentAnchor,
    type StoredDocumentVerdict,
} from "@/lib/registries/explorer";

interface StoredDocumentProps {
    /** Stable id for the disclosure panel — the row's own key. */
    id: string;
    /** The registration event's IPFS locator. */
    contentURI: string;
    /** The digest the chain anchors for this row. */
    anchoredHash: string;
    /** Which digest that is, and therefore what it covers. */
    anchor: StoredDocumentAnchor;
}

type ReadState =
    | { state: "idle" }
    | { state: "reading" }
    | { state: "unreachable" }
    | { state: "read"; text: string; verdict: StoredDocumentVerdict };

/** The block a document's text stands in: the bytes as served, and the canonical form of the value that was hashed. */
const DOCUMENT_TEXT = "max-h-96 overflow-auto rounded border border-default bg-subtle p-3 text-xs font-mono text-ink-body whitespace-pre-wrap break-words";

export function StoredDocument({ id, contentURI, anchoredHash, anchor }: StoredDocumentProps) {
    const [expanded, setExpanded] = useState(false);
    const [read, setRead] = useState<ReadState>({ state: "idle" });
    // The effect depends on whether a read is wanted, never on `read` itself:
    // depending on `read` re-ran the effect the moment "reading" was set, and
    // that re-run's cleanup canceled the fetch it had just started — the panel
    // then read "Reading…" forever. "Reading" is set during render, on the
    // render a read becomes wanted (`useDepsChanged`); the effect fetches only.
    const wantsRead = expanded && read.state !== "read";
    const readInputsChanged = useDepsChanged([wantsRead, contentURI, anchoredHash, anchor]);
    if (readInputsChanged && wantsRead) setRead({ state: "reading" });

    useEffect(() => {
        if (!wantsRead) return;
        let canceled = false;
        (async () => {
            const url = DEFAULT_IPFS_SERVICE.resolveFetchUrl(contentURI);
            if (!url) {
                if (!canceled) setRead({ state: "unreachable" });
                return;
            }
            try {
                // The verdict is computed over what was served: a clause key
                // is the hash of the parsed spec without its `block`.
                const response = await gatewayAnswer(contentURI, () => fetchCappedBinary(url));
                if (canceled) return;
                if (response === null || response.bytes === null) {
                    setRead({ state: "unreachable" });
                    return;
                }
                const text = new TextDecoder().decode(response.bytes);
                setRead({ state: "read", text, verdict: verifyStoredDocument(response.bytes, anchoredHash, anchor) });
            } catch {
                if (!canceled) setRead({ state: "unreachable" });
            }
        })();
        return () => {
            canceled = true;
        };
    }, [wantsRead, contentURI, anchoredHash, anchor]);

    const onToggle = useCallback(() => setExpanded((v) => !v), []);

    // The permalink lands on the row and opens the document under it.
    useEffect(() => {
        const openIfTargeted = () => {
            if (typeof window !== "undefined" && window.location.hash === `#${id}`) setExpanded(true);
        };
        openIfTargeted();
        window.addEventListener("hashchange", openIfTargeted);
        return () => window.removeEventListener("hashchange", openIfTargeted);
    }, [id]);

    return (
        <div className="mt-2">
            <Disclosure
                id={`stored-${id}`}
                triggerTestId={`stored-toggle-${id}`}
                panelTestId={`stored-panel-${id}`}
                expanded={expanded}
                onToggle={onToggle}
                triggerClassName="pl-0 pr-2 text-xs text-ink-muted hover:text-ink-heading"
                label={<span className="underline">The document, as stored</span>}
                panelClassName="mt-2 space-y-2"
            >
                <p className="text-xs text-ink-muted break-all">
                    <span className="text-ink-body">Pinned at</span>{" "}
                    <code className="font-mono">{contentURI}</code>
                </p>

                {read.state === "reading" ? (
                    <p className="text-xs text-ink-muted" data-testid={`stored-reading-${id}`}>
                        Reading the pinned document&hellip;
                    </p>
                ) : null}

                {/* A document no gateway served renders nothing. */}
                {read.state === "read" ? (
                    <>
                        <pre
                            className={DOCUMENT_TEXT}
                            data-testid={`stored-json-${id}`}
                        >
                            {read.text}
                        </pre>
                        <p className="text-xs text-ink-muted break-all">
                            <span className="text-ink-body">Anchored on chain</span>{" "}
                            <code className="font-mono" data-testid={`stored-hash-${id}`}>
                                {read.verdict.anchored}
                            </code>
                        </p>
                        <p className="text-xs text-ink-muted break-all" data-testid={`stored-verdict-${id}`}>
                            {read.verdict.matches ? (
                                <>
                                    Recomputed from these bytes:{" "}
                                    <code className="font-mono">{read.verdict.recomputed}</code> &mdash; it
                                    reproduces the anchor. This document is the one the chain names.
                                </>
                            ) : read.verdict.recomputed === null ? (
                                <>
                                    These bytes do not parse as the document this anchor is computed
                                    over, so nothing was recomputed. The served copy does not answer
                                    for the registration.
                                </>
                            ) : (
                                <>
                                    Recomputed from these bytes:{" "}
                                    <code className="font-mono">{read.verdict.recomputed}</code> &mdash; it
                                    does NOT reproduce the anchor. The served copy is not the document
                                    the chain names; read it as evidence of a drifted pin, not as terms.
                                </>
                            )}
                        </p>
                        {read.verdict.differences.length > 0 && read.verdict.parsedCanonical !== null ? (
                            <div className="space-y-2" data-testid={`stored-differs-${id}`}>
                                <p className="text-xs text-error-fg">
                                    These bytes read differently from the value that was hashed:
                                    {read.verdict.differences.includes("repeated-key") && (
                                        <> they repeat a key within one object, and the parse keeps the
                                            LAST occurrence where a reader of the text meets the first;</>
                                    )}
                                    {read.verdict.differences.includes("dropped-key") && (
                                        <> they carry a <code className="font-mono">__proto__</code>,{" "}
                                            <code className="font-mono">constructor</code> or{" "}
                                            <code className="font-mono">prototype</code> key, which the parse
                                            drops;</>
                                    )}{" "}
                                    the value the recomputation ran over, in canonical form, is:
                                </p>
                                <pre
                                    className={DOCUMENT_TEXT}
                                    data-testid={`stored-parsed-${id}`}
                                >
                                    {read.verdict.parsedCanonical}
                                </pre>
                            </div>
                        ) : null}
                        <p className="text-xs text-ink-muted">{STORED_DOCUMENT_NOTE[read.verdict.anchor]}</p>
                    </>
                ) : null}
            </Disclosure>
        </div>
    );
}
