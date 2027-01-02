"use client";

import { useEffect, useState } from "react";
import { applyUntilCleanup } from "@/lib/shared/networkRead";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { useMounted } from "@/lib/shared/useMounted";
import { useSettingForm } from "@/lib/shared/useSettingForm";
import { loadQrWalletConnector } from "@/lib/shared/qrWalletConnector";
import { parseWalletConnectProjectId, useWalletConnectProjectId, writeWalletConnectProjectId } from "@/lib/shared/walletConnectSetting";
import { BeforeList, KEPT_IN_THIS_BROWSER, SettingButtons, SettingInputRow } from "@/components/runtime/ContractSettingCard";

/** What the visitor is told before an id is accepted, in this order. Each
 *  line is read from this site's code or wagmi's connector. */
const BEFORE_SETTING = [
    "This site carries no WalletConnect project id. It offers a QR connection for a wallet on another device only while this browser holds an id you enter here, and it loads the connection's code only then.",
    "The id is handed to WalletConnect's provider package as its project id. Enter the id of a project of your own.",
    "A wallet in this browser needs no id: it connects as before.",
    `${KEPT_IN_THIS_BROWSER} Clearing it removes the QR entry from the wallet picker.`,
] as const;

/** Why typed text is no project id, or null when it is one. */
const projectIdRefusal = (text: string): string | null =>
    parseWalletConnectProjectId(text) === null
        ? `Not a WalletConnect project id: ${text.trim() || "(empty)"}. An id is 32 hexadecimal characters.`
        : null;

/**
 * WalletConnectSetting — the WalletConnect project id this browser holds
 * (`walletConnectSetting.ts`), on `/endpoints` beside the browser's other
 * settings. It follows the swap coordinator's card
 * (`SwapCoordinatorSetting`): what setting it does is said before the id is
 * accepted, an empty or malformed id is refused with the reason, and a set id
 * is shown in full with Change and Clear.
 *
 * With an id set, the card says whether the QR connection started in this
 * page (`loadQrWalletConnector`): it does not when the connector's provider
 * package is absent or does not start, and the wallet picker then offers no
 * QR entry.
 */
export function WalletConnectSetting() {
    const mounted = useMounted();
    const projectId = useWalletConnectProjectId((state) => state.projectId);
    const form = useSettingForm({ held: projectId, write: writeWalletConnectProjectId, refusalOf: projectIdRefusal });
    // Whether the QR connection started for the id held: null while it is read.
    const [started, setStarted] = useState<{ id: string; ok: boolean } | null>(null);

    useEffect(() => {
        if (!projectId) return;
        return applyUntilCleanup(loadQrWalletConnector(projectId), (connector) => setStarted({ id: projectId, ok: connector !== null }));
    }, [projectId]);

    // The setting lives in this browser's storage: nothing renders before mount.
    if (!mounted) return null;

    const startedForId = started && started.id === projectId ? started : null;

    return (
        <Card className="p-6 space-y-3" data-testid="walletconnect-setting">
            <h2 className="text-sm font-semibold text-ink-heading">A wallet on another device</h2>
            {projectId ? (
                <div className="space-y-1">
                    <p className="text-xs text-ink-body" data-testid="walletconnect-current">
                        This browser holds the project id{" "}
                        <span className="font-mono break-all" data-testid="walletconnect-current-id">{projectId}</span>.
                    </p>
                    {startedForId?.ok === true && (
                        <p className="text-xs text-ink-body" data-testid="walletconnect-started">
                            The wallet picker offers a QR connection.
                        </p>
                    )}
                    {startedForId?.ok === false && (
                        <p className="text-xs text-ink-body" data-testid="walletconnect-not-started">
                            The QR connection did not start in this page, so the wallet picker offers none.
                        </p>
                    )}
                </div>
            ) : (
                <p className="text-xs text-ink-body" data-testid="walletconnect-current">
                    This browser holds no WalletConnect project id, so the wallet picker offers no QR connection.
                </p>
            )}
            {!form.editing && (
                <SettingButtons
                    testId="walletconnect"
                    held={!!projectId}
                    addLabel="Enter a project id"
                    onChange={form.startEditing}
                    onClear={() => writeWalletConnectProjectId(null)}
                />
            )}
            {form.editing && (
                <div className="space-y-2" data-testid="walletconnect-form">
                    <BeforeList testId="walletconnect" lines={BEFORE_SETTING} />
                    <SettingInputRow
                        testId="walletconnect"
                        placeholder="WalletConnect project id"
                        draft={form.draft}
                        onType={form.type}
                        action={{ id: "save", label: "Save", run: () => form.save() }}
                        onCancel={form.cancel}
                        refusal={form.refusal}
                    />
                </div>
            )}
        </Card>
    );
}
