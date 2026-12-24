"use client";

/**
 * KeptPrivateContentPanel — the connected wallet's own copies of private
 * content, as this browser keeps them for it on this chain
 * (`lib/core/witnessContent.ts`): the private terms it signed, the content
 * of its private filings, the copies it received from a counterparty, the
 * raw device captures behind its evidence (`lib/shared/deviceEvidence.ts`),
 * and its sealing keys, whose private halves open orders sealed to it. Four
 * controls, each the
 * holder's own act: export them to a file it keeps, in plaintext or encrypted
 * with a key the wallet's signature gives (`lib/data/holdingsFile.ts`), import
 * such a file back (each entry checked again against its fingerprint), and
 * remove them from this browser. Under the count, what this browser says of
 * the storage that holds them (`StorageStandingLine`). No page shows these copies to another wallet; the bytes
 * still sit in this browser's storage until the holder removes them.
 *
 * Names no clause, prints no content: it counts entries.
 */
import { useCallback, useRef, useState } from "react";
import { useWalletClient } from "wagmi";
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
import { holdingsKeyFromWallet, isHoldingsFile, openHoldings, sealHoldings } from "@/lib/data/holdingsFile";
import { Button } from "@/components/ui/Button";
import { CeremonyPanelFrame } from "@/components/runtime/CeremonyPanelFrame";
import { StorageStandingLine } from "@/components/runtime/StorageStandingLine";
import { plural } from "@/lib/shared/utils";

interface Props {
    holder: WitnessHolder;
    /** Bumps when another panel keeps more copies, so the count is read again. */
    refreshKey?: number;
    /** Called after an import or a removal changed what the holder keeps. */
    onChanged?: () => void;
}

/** What the holder keeps in this browser: its private entries, and the sealing keys among them. */
function keptBy(holder: WitnessHolder): { count: number; keysHeld: number } {
    return { count: countHeldWitnessContent(holder), keysHeld: heldSealingKeys(holder).keys.length };
}

/** An export's file name: the chain and the head of the holder's address. */
function exportFileName(holder: WitnessHolder, kind: "" | "-encrypted"): string {
    return `figaro-private-filings${kind}-${holder.chainId}-${holder.address.slice(0, 10).toLowerCase()}.json`;
}

export function KeptPrivateContentPanel({ holder, refreshKey = 0, onChanged }: Props) {
    const [{ count, keysHeld }, setKept] = useState(() => keptBy(holder));
    const [note, setNote] = useState<string | null>(null);
    const [confirmRemove, setConfirmRemove] = useState(false);
    const fileInput = useRef<HTMLInputElement>(null);
    const { data: walletClient } = useWalletClient();

    // Read again during render, on the render the holder or the key changes
    // (`useDepsChanged`), as the initial count is.
    const countInputsChanged = useDepsChanged([holder, refreshKey]);
    if (countInputsChanged) setKept(keptBy(holder));

    const handleExport = useCallback(() => {
        const text = exportKeptWitnessContent(holder);
        if (!text) return;
        saveBlob(
            new Blob([text], { type: "application/json" }),
            exportFileName(holder, ""),
        );
        setNote(`Exported ${plural(count, "entry", "entries")}. The file holds the content in plaintext: keep it where only you can open it.`);
    }, [holder, count]);

    /** The file's key from the connected wallet's signature, or the reason none is given. */
    const keyFromWallet = useCallback(async () => {
        if (!walletClient) return { refusal: "Connect the wallet to encrypt or open an encrypted file." };
        try {
            return await holdingsKeyFromWallet((message) => walletClient.signMessage({ message }), holder, window.location.origin);
        } catch {
            return { refusal: "The wallet did not sign, so no key was derived." };
        }
    }, [walletClient, holder]);

    const handleEncryptedExport = useCallback(async () => {
        const text = exportKeptWitnessContent(holder);
        if (!text) return;
        const derived = await keyFromWallet();
        if ("refusal" in derived) {
            setNote(derived.refusal);
            return;
        }
        saveBlob(
            new Blob([await sealHoldings(text, derived.key, holder)], { type: "application/json" }),
            exportFileName(holder, "-encrypted"),
        );
        setNote(`Exported ${plural(count, "entry", "entries")}, encrypted with a key only this wallet's signature gives.`);
    }, [holder, count, keyFromWallet]);

    const handleImport = useCallback(async (file: File) => {
        let text = await file.text();
        if (isHoldingsFile(text)) {
            const derived = await keyFromWallet();
            const opened = "refusal" in derived ? derived : await openHoldings(text, derived.key, holder);
            if ("refusal" in opened) {
                setNote(opened.refusal);
                return;
            }
            text = opened.plaintext;
        }
        const result = importKeptWitnessContent(holder, text);
        setNote(result.refusal ?? `Imported ${plural(result.kept, "entry", "entries")}${result.dropped > 0 ? `; ${plural(result.dropped, "entry", "entries")} failed a check and ${result.dropped === 1 ? "was" : "were"} dropped` : ""}.`);
        setKept(keptBy(holder));
        onChanged?.();
    }, [holder, onChanged, keyFromWallet]);

    const handleRemove = useCallback(() => {
        const removed = forgetHeldWitnessContent(holder);
        setConfirmRemove(false);
        setNote(`Removed ${plural(removed, "entry", "entries")} from this browser.`);
        setKept({ count: 0, keysHeld: 0 });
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
            <StorageStandingLine count={count} />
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
                <Button type="button" size="compact" variant="outline" onClick={() => void handleEncryptedExport()} disabled={count === 0} data-testid="kept-private-content-export-encrypted" className="py-1.5 rounded">
                    Export encrypted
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
