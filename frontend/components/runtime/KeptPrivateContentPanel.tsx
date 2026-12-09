"use client";

/**
 * KeptPrivateContentPanel — the connected wallet's own copies of private
 * content, as this browser keeps them for it on this chain
 * (`lib/core/witnessContent.ts`): the private terms it signed, the content
 * of its private filings, the copies it received from a counterparty, the
 * raw device captures behind its evidence (`lib/shared/deviceEvidence.ts`),
 * and its sealing keys, whose private halves open orders sealed to it. Three
 * controls, each the
 * holder's own act: export them to a file it keeps, import such a file back
 * (each entry checked again against its fingerprint), and remove them from
 * this browser. No page shows these copies to another wallet; the bytes
 * still sit in this browser's storage until the holder removes them.
 *
 * Names no clause, prints no content: it counts entries.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { useDepsChanged } from "@/lib/shared/useDepsChanged";
import { saveBlob } from "@/lib/shared/download";
import {
    countHeldWitnessContent,
    exportKeptWitnessContent,
    forgetHeldWitnessContent,
    heldSealingKeys,
    importKeptWitnessContent,
} from "@/lib/core/witnessContent";
import type { WitnessHolder } from "@/lib/shared/holderStorage";
import { Button } from "@/components/ui/Button";
import { CeremonyPanelFrame } from "@/components/runtime/CeremonyPanelFrame";

interface Props {
    holder: WitnessHolder;
    /** Bumps when another panel keeps more copies, so the count is read again. */
    refreshKey?: number;
    /** Called after an import or a removal changed what the holder keeps. */
    onChanged?: () => void;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export function KeptPrivateContentPanel({ holder, refreshKey = 0, onChanged }: Props) {
    const [count, setCount] = useState(() => countHeldWitnessContent(holder));
    const [keysHeld, setKeysHeld] = useState(() => heldSealingKeys(holder).keys.length);
    const [note, setNote] = useState<string | null>(null);
    const [confirmRemove, setConfirmRemove] = useState(false);
    const fileInput = useRef<HTMLInputElement>(null);

    // Read again during render, on the render the holder or the key changes
    // (`useDepsChanged`), as the initial count is.
    const countInputsChanged = useDepsChanged([holder, refreshKey]);
    if (countInputsChanged) {
        setCount(countHeldWitnessContent(holder));
        setKeysHeld(heldSealingKeys(holder).keys.length);
    }

    const handleExport = useCallback(() => {
        const text = exportKeptWitnessContent(holder);
        if (!text) return;
        saveBlob(
            new Blob([text], { type: "application/json" }),
            `figaro-private-filings-${holder.chainId}-${holder.address.slice(0, 10).toLowerCase()}.json`,
        );
        setNote(`Exported ${plural(count, "entry", "entries")}. The file holds the content in plaintext: keep it where only you can open it.`);
    }, [holder, count]);

    const handleImport = useCallback(async (file: File) => {
        const result = importKeptWitnessContent(holder, await file.text());
        setNote(result.refusal ?? `Imported ${plural(result.kept, "entry", "entries")}${result.dropped > 0 ? `; ${plural(result.dropped, "entry", "entries")} failed a check and ${result.dropped === 1 ? "was" : "were"} dropped` : ""}.`);
        setCount(countHeldWitnessContent(holder));
        setKeysHeld(heldSealingKeys(holder).keys.length);
        onChanged?.();
    }, [holder, onChanged]);

    const handleRemove = useCallback(() => {
        const removed = forgetHeldWitnessContent(holder);
        setConfirmRemove(false);
        setNote(`Removed ${plural(removed, "entry", "entries")} from this browser.`);
        setCount(0);
        setKeysHeld(0);
        onChanged?.();
    }, [holder, onChanged]);

    return (
        <CeremonyPanelFrame testId="kept-private-content-panel" title="Your private content in this browser">
            <p className="text-xs text-ink-body" data-testid="kept-private-content-count">
                This browser keeps {plural(count, "private entry", "private entries")} for your wallet on this chain:
                the private terms you signed, the content of your private filings and the raw device captures behind your evidence, behind the fingerprints on the chain,
                which you need to show a forum what you agreed and what you attested.
                No page shows it to another wallet. Export it to keep it; remove it from a browser others use.
            </p>
            {keysHeld > 0 && (
                <p className="text-xs text-ink-body" data-testid="kept-private-content-sealing-key">
                    Among them {keysHeld === 1 ? "is your sealing key" : `are your ${keysHeld} sealing keys`} for this chain: the
                    private {keysHeld === 1 ? "half" : "halves"} that open orders sealed to you. The export carries every key and
                    which one is current, so the file opens every order sealed to them. An import adds the keys this browser
                    lacks beside the ones it keeps and makes none of them current: you mark a key current on your member
                    profile&apos;s Agents page. A file exported on another chain is refused, so each chain&apos;s keys are
                    exported on their own.
                </p>
            )}
            <div className="flex flex-wrap gap-2">
                <Button type="button" size="compact" variant="outline" onClick={handleExport} disabled={count === 0} data-testid="kept-private-content-export" className="py-1.5 rounded">
                    Export
                </Button>
                <Button type="button" size="compact" variant="outline" onClick={() => fileInput.current?.click()} data-testid="kept-private-content-import" className="py-1.5 rounded">
                    Import a file
                </Button>
                <input
                    ref={fileInput}
                    type="file"
                    accept="application/json,.json"
                    className="hidden"
                    data-testid="kept-private-content-file"
                    onChange={(e) => {
                        const file = e.target.files?.[0];
                        e.target.value = "";
                        if (file) void handleImport(file);
                    }}
                />
                {confirmRemove ? (
                    <Button type="button" size="compact" variant="destructive" onClick={handleRemove} data-testid="kept-private-content-remove-confirm" className="py-1.5 rounded">
                        Remove {plural(count, "entry", "entries")}: only an export keeps them
                    </Button>
                ) : null}
                {confirmRemove && keysHeld > 0 ? (
                    <p className="w-full text-xs text-warning-fg" data-testid="kept-private-content-remove-key-warning">
                        This removes {keysHeld === 1 ? "your sealing key" : `all ${keysHeld} of your sealing keys`} too. Orders
                        sealed to {keysHeld === 1 ? "it" : "them"} then open nowhere
                        that does not keep {keysHeld === 1 ? "it" : "them"}: not in this browser until you import the export
                        again, and not in any other browser that lacks {keysHeld === 1 ? "it" : "them"}.
                    </p>
                ) : null}
                {confirmRemove ? null : (
                    <Button type="button" size="compact" variant="outline" onClick={() => setConfirmRemove(true)} disabled={count === 0} data-testid="kept-private-content-remove" className="py-1.5 rounded">
                        Remove from this browser
                    </Button>
                )}
            </div>
            {note && <p className="text-xs text-ink-body" data-testid="kept-private-content-note">{note}</p>}
        </CeremonyPanelFrame>
    );
}
