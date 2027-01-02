"use client";

/**
 * CompositionAssist — the canvas's handoff surface to the designer's OWN
 * agent (punch-list block 9: composition-assist).
 *
 * The world is the PUBLIC ecosystem seam: `figaro-process-designer` is a
 * prompt-defined agent any designer runs in their own agent runtime, acting
 * for their own wallet (`ecosystem-agents/figaro-process-designer.md`;
 * `ecosystem-agents/README.md` § "The seam" owns it). This frontend is a static
 * export with zero server routes, and assistance is the designer's DELEGATE
 * — so nothing is invoked from here. The surface is a round-trip:
 *
 *   OUT — the current canvas serialized as `{ processDesign, agreements }`: the
 *         canonical `ProcessDesign` (one agreement per order, each
 *         binding an agreement by key) and the agreements newly composed for
 *         it, built by the same `buildProcessDesign` walk publish uses,
 *         for the designer to hand their agent as its starting point.
 *   IN  — the agent's composition pasted back, parsed + soundness-probed
 *         (`parseProcessDesignJson`), each agreement's agreement read
 *         from the paste or the list of keys (agreement kind) (`hydrateImportedProcessDesign`),
 *         then applied to the canvas as an ordinary draft. Composition stays the designer's act: the import
 *         lands as unsaved canvas state to review, edit, and publish through
 *         the normal review page — nothing auto-publishes.
 */

import Link from "@/components/shared/Link";
import { useCallback, useMemo, useState } from "react";
import { canonicalize, type HydratedProcessDesign } from "@figaro-protocol/sdk";
import { snapshotToProcessDesign } from "@/lib/designer/draftToProcessDesign";
import { extractErrorMessage } from "@/lib/shared/errors";
import { useCopied } from "@/lib/shared/clipboard";
import type { DesignSnapshot } from "@/lib/designer/syntheticDesignStore";
import { hydrateImportedProcessDesign, parseProcessDesignJson } from "@/lib/designer/processDesignToDraft";
import { ModalChrome } from "@/components/ui/ModalChrome";
import { Button } from "@/components/ui/Button";
import { Textarea } from "@/components/ui/Textarea";

interface CompositionAssistProps {
    /** The canvas's current composition, or null when there is nothing to
     *  serialize (no orders). */
    getSnapshot: () => DesignSnapshot | null;
    /** Apply an imported process design to the canvas (the canvas owns the
     *  replace-confirmation and the state swap). Returns false when the
     *  designer declines the replacement — the panel then stays open with
     *  the pasted text intact. */
    onImportProcessDesign: (hydrated: HydratedProcessDesign, composeKeys: ReadonlySet<string>) => boolean;
}

/** What the designer is told when an act needs an order and the canvas holds none. */
export const EMPTY_CANVAS = "Add at least one order to the canvas first.";

/** The current draft as pretty-printed canonical process design JSON, or an
 *  explanatory fallback. Pretty-printing is display-only — the composition
 *  hash walks the parsed structure, never the string. */
function serializeDraft(snapshot: DesignSnapshot | null): { json: string | null; error: string | null } {
    if (!snapshot) return { json: null, error: EMPTY_CANVAS };
    try {
        // The ONE draft→process design walk publish uses — so the handoff process design
        // is byte-identical to what publish would anchor, the process-design-level
        // terms (`processDesignClauses`) included.
        const built = snapshotToProcessDesign(snapshot);
        const json = canonicalize({ processDesign: built.processDesign, agreements: built.agreements });
        return { json: JSON.stringify(JSON.parse(json), null, 2), error: null };
    } catch (cause) {
        return { json: null, error: extractErrorMessage(cause, "Could not serialize the draft.") };
    }
}

export function CompositionAssist({ getSnapshot, onImportProcessDesign }: CompositionAssistProps) {
    const [open, setOpen] = useState(false);
    const { copied, copy } = useCopied();
    const [importText, setImportText] = useState("");
    const [importError, setImportError] = useState<string | null>(null);

    // Serialized on open (memo keyed on `open`) — the canvas can't change
    // while the modal is up, and closing drops the stale string.
    const draft = useMemo(
        () => (open ? serializeDraft(getSnapshot()) : { json: null, error: null }),
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [open],
    );

    const handleCopy = useCallback(() => {
        if (!draft.json) return;
        void copy(draft.json);
    }, [draft.json, copy]);

    const handleImport = useCallback(async () => {
        const parsed = parseProcessDesignJson(importText);
        if (!parsed.ok) {
            setImportError(parsed.error);
            return;
        }
        const read = await hydrateImportedProcessDesign(parsed);
        if ("error" in read) {
            setImportError(read.error);
            return;
        }
        try {
            if (!onImportProcessDesign(read.hydrated, read.composeKeys)) return;
            setImportError(null);
            setImportText("");
            setOpen(false);
        } catch (cause) {
            // Hydration projects every clause through the chain-loaded clause
            // specs — a clause this network's the list of keys (clause kind) doesn't carry
            // fails here, before any state is replaced.
            setImportError(extractErrorMessage(
                cause,
                "Could not hydrate the process design — does it compose a clause not registered on this network?",
            ));
        }
    }, [importText, onImportProcessDesign]);

    return (
        <>
            {/* Sits in the designer canvas toolbar — a dense tool row acting on
                the canvas beside it, which is what `size="compact"` is for
                (`Button.tsx`). Migrated with the rest of that row so no
                control in it stands at a different height. */}
            <Button
                type="button"
                variant="outline"
                size="compact"
                onClick={() => setOpen(true)}
                data-testid="designer-assist-open"
                className="shrink-0"
                title="Hand this draft to your own agent (figaro-process-designer) and import its composition back. Assistance runs in your runtime, with your wallet — composing stays your act."
            >
                Agent assist
            </Button>
            {open && (
                <ModalChrome
                    onClose={() => setOpen(false)}
                    aria-labelledby="composition-assist-title"
                    align="top"
                    data-testid="designer-assist-backdrop"
                    panelTestId="designer-assist-panel"
                    panelClassName="bg-paper rounded-lg border border-default shadow-xl w-full max-w-2xl mx-4 my-6 p-6 space-y-5"
                >
                    <div className="flex items-start justify-between gap-4">
                        <h2 id="composition-assist-title" className="text-heading-h3 text-ink-heading">
                            Compose with your agent
                        </h2>
                        <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            onClick={() => setOpen(false)}
                            aria-label="Close"
                            className="text-ink-muted hover:text-ink-heading text-lg leading-none"
                        >
                            ×
                        </Button>
                    </div>
                    <p className="text-sm text-ink-body leading-relaxed">
                        <code className="text-xs">figaro-process-designer</code> is a public ecosystem
                        agent — a prompt you run in your own agent runtime, acting for your own wallet
                        (<Link href="/agents" className="underline">how agents participate</Link>).
                        Hand it the process design below as its starting point; it composes or forks and
                        returns a process design. Paste that back here to continue on the canvas — you
                        review, edit, and publish. Invoked assistance is your delegate; composing
                        stays your act.
                    </p>

                    <div className="space-y-2">
                        <div className="flex items-baseline justify-between">
                            <h3 className="text-xs font-semibold text-ink-heading">
                                Your draft — the process design your agent starts from
                            </h3>
                            {draft.json && (
                                <Button
                                    type="button"
                                    variant="outline"
                                    size="mini"
                                    onClick={handleCopy}
                                    data-testid="designer-assist-copy"
                                    className="border-default hover:bg-paper hover:border-default-strong"
                                >
                                    {copied ? "Copied" : "Copy"}
                                </Button>
                            )}
                        </div>
                        {draft.json ? (
                            <Textarea
                                readOnly
                                value={draft.json}
                                rows={8}
                                aria-label="Current draft as process design JSON"
                                data-testid="designer-assist-process-design"
                                className="text-[11px] font-mono px-2 py-1.5 rounded bg-subtle text-ink-body resize-y"
                            />
                        ) : (
                            <p className="text-xs text-ink-muted" data-testid="designer-assist-process-design-empty">
                                {draft.error}
                            </p>
                        )}
                    </div>

                    <div className="space-y-2">
                        <h3 className="text-xs font-semibold text-ink-heading">
                            Import your agent&apos;s process design
                        </h3>
                        <Textarea
                            value={importText}
                            onChange={(e) => { setImportText(e.target.value); setImportError(null); }}
                            rows={8}
                            placeholder='Paste the composition your agent returned — {"processDesign": {...}, "agreements": {...}}'
                            aria-label="Process design JSON to import"
                            data-testid="designer-assist-import-input"
                            className="text-[11px] font-mono px-2 py-1.5 rounded bg-paper text-ink-body resize-y"
                        />
                        {importError && (
                            <p className="text-xs text-error-fg" data-testid="designer-assist-import-error">
                                {importError}
                            </p>
                        )}
                        <Button
                            type="button"
                            variant="outline"
                            size="compact"
                            onClick={handleImport}
                            disabled={importText.trim() === ""}
                            data-testid="designer-assist-import"
                            className="border-ink-heading text-ink-heading font-semibold disabled:opacity-40 disabled:cursor-not-allowed"
                        >
                            Import to canvas
                        </Button>
                    </div>
                </ModalChrome>
            )}
        </>
    );
}
