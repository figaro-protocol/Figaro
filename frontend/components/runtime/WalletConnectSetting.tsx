"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { Input } from "@/components/ui/Input";
import { useMounted } from "@/lib/shared/useMounted";
import { STORAGE_REFUSED_SETTING } from "@/lib/shared/storage";
import { loadQrWalletConnector } from "@/lib/shared/qrWalletConnector";
import { parseWalletConnectProjectId, useWalletConnectProjectId, writeWalletConnectProjectId } from "@/lib/shared/walletConnectSetting";

/** What the visitor is told before an id is accepted, in this order. Each
 *  line is read from this site's code or wagmi's connector. */
const BEFORE_SETTING = [
    "This site carries no WalletConnect project id. It offers a QR connection for a wallet on another device only while this browser holds an id you enter here, and it loads the connection's code only then.",
    "The id is handed to WalletConnect's provider package as its project id. Enter the id of a project of your own.",
    "A wallet in this browser needs no id: it connects as before.",
    "The setting is kept in this browser only. Clearing it removes the QR entry from the wallet picker.",
] as const;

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
    const [draft, setDraft] = useState("");
    const [editing, setEditing] = useState(false);
    const [refusal, setRefusal] = useState<string | null>(null);
    // Whether the QR connection started for the id held: null while it is read.
    const [started, setStarted] = useState<{ id: string; ok: boolean } | null>(null);

    useEffect(() => {
        if (!projectId) return;
        let live = true;
        void loadQrWalletConnector(projectId).then((connector) => {
            if (live) setStarted({ id: projectId, ok: connector !== null });
        });
        return () => { live = false; };
    }, [projectId]);

    // The setting lives in this browser's storage: nothing renders before mount.
    if (!mounted) return null;

    const save = () => {
        if (parseWalletConnectProjectId(draft) === null) {
            setRefusal(`Not a WalletConnect project id: ${draft.trim() || "(empty)"}. An id is 32 hexadecimal characters.`);
            return;
        }
        if (!writeWalletConnectProjectId(draft)) {
            setRefusal(STORAGE_REFUSED_SETTING);
            return;
        }
        setEditing(false);
        setDraft("");
        setRefusal(null);
    };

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
            {!editing && (
                <div className="flex flex-wrap gap-2">
                    <Button type="button" size="sm" variant="outline" onClick={() => { setDraft(projectId ?? ""); setEditing(true); }} data-testid="walletconnect-change">
                        {projectId ? "Change" : "Enter a project id"}
                    </Button>
                    {projectId && (
                        <Button type="button" size="sm" variant="outline" onClick={() => writeWalletConnectProjectId(null)} data-testid="walletconnect-clear">
                            Clear
                        </Button>
                    )}
                </div>
            )}
            {editing && (
                <div className="space-y-2" data-testid="walletconnect-form">
                    <ol className="list-decimal pl-5 space-y-1 text-xs text-ink-body" data-testid="walletconnect-before">
                        {BEFORE_SETTING.map((line) => <li key={line}>{line}</li>)}
                    </ol>
                    <div className="flex items-center gap-2">
                        <Input
                            type="text"
                            value={draft}
                            onChange={(e) => { setDraft(e.target.value); setRefusal(null); }}
                            placeholder="WalletConnect project id"
                            data-testid="walletconnect-input"
                            className="flex-1 rounded px-2 py-1 text-xs font-mono"
                        />
                        <Button type="button" size="sm" variant="outline" onClick={save} data-testid="walletconnect-save">
                            Save
                        </Button>
                        <Button type="button" size="sm" variant="ghost" onClick={() => { setEditing(false); setRefusal(null); }} data-testid="walletconnect-cancel">
                            Cancel
                        </Button>
                    </div>
                    {refusal && (
                        <p className="text-xs text-error-fg" data-testid="walletconnect-refused">{refusal}</p>
                    )}
                </div>
            )}
        </Card>
    );
}
