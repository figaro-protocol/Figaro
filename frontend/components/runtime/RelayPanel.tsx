"use client";

/**
 * RelayPanel — the batch path's relay, wherever a page needs one (checkout,
 * `/sign`, `/orders/view`): the relay the acts go to, a choice among several
 * that pass, the relays that failed and why, the wallet's own relay setting,
 * and what the last act sent to a relay answered.
 *
 * Every relay shown was found by the wallet's setting or a party's profile
 * (`useCheckedRelay`); none is bundled. The check compares what the relay
 * reports with the chain; it proves nothing the relay does. A relay that
 * fails is never offered: its reason is stated as a fact. A relay's answer
 * is an operation id, never a landing: the order's readers show the act once
 * its batch lands.
 */
import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import type { useCheckedRelay } from "@/lib/registries/useCheckedRelay";
import type { RelayReceipt } from "@/lib/core/useRelayActions";
import { STORAGE_REFUSED_SETTING } from "@/lib/shared/storage";
import { isoBlockTimestamp } from "@/lib/shared/formatTimestamp";

/** What the check compared, said once wherever a relay is named. */
const COMPARED =
    "Its reported chain id, verifier address and program key equal the connected chain's id, this deployment's FigaroBatchVerifier and the key that verifier returns from programVKey(), and its operator lets this page submit from a browser.";

/** What the batch path rests on and the direct path does not, said wherever an
 *  act can go to a relay: before the buyer's bond is approved at checkout and
 *  before the seller's is (`docs/DESIGN_DECISIONS.md` § 51). */
function BatchPathRisk({ testId }: { testId: string }) {
    return (
        <p className="rounded border border-warning/30 bg-warning/10 p-3 text-warning-fg" role="note" data-testid={testId}>
            The batch path checks its proofs over BN254, a curve the Ethereum Foundation advises be treated as insecure. Someone who can forge a proof could take the bonds the batch verifier holds and any token you have approved to it. The direct path does not use this curve.{" "}
            <a href="/docs/protocol/scaling/#the-batch-path-rests-on-a-curve-now-advised-insecure" className="underline">What is at risk, and what you can do</a>
        </p>
    );
}

/** The line a party reads when no relay that passes the check is known. */
const NO_RELAY_LINE =
    "No relay whose report matches this deployment's batch verifier is known, so this page sends nothing on the batch path. Name a relay below, or ask a party to list one in its profile.";

/** What a party reads once a relay took its act. Each sentence is what the
 *  code holds: the relay answered with an id; the chain holds nothing yet. */
export function relayReceiptLine(receipt: RelayReceipt): string {
    const held = `The relay ${receipt.relayUrl} answered this ${receipt.act} with operation ${receipt.operationId}. It is not on the chain yet; this page shows it once a batch carries it.`;
    if (receipt.act === "commit" && receipt.commitDeadline !== undefined) {
        const deadline = isoBlockTimestamp(Number(receipt.commitDeadline));
        return `${held} A batch can carry it until the order's commit deadline, ${deadline}; after that the order cannot be committed, and no bond moves.`;
    }
    return `${held} If the relay does not land it, nothing changes on the chain: sign the act again here and send it through another relay.`;
}

export function RelayPanel({ relays, receipt, testIdPrefix = "order" }: {
    /** The page's `useCheckedRelay`: the checked relays, this browser's
     *  setting and its setter, and the choice among several that pass. */
    relays: ReturnType<typeof useCheckedRelay>;
    receipt?: RelayReceipt | null;
    /** `order`, `checkout` or `sign`: the page the panel stands on. */
    testIdPrefix?: string;
}) {
    const { read, setting, setSetting, choose } = relays;
    const [draft, setDraft] = useState(setting ?? "");
    const [refused, setRefused] = useState(false);
    const settingForm = (
        <form
            className="flex gap-2"
            onSubmit={(event) => {
                event.preventDefault();
                setRefused(!setSetting(draft));
            }}
        >
            <Input
                aria-label="Your relay URL"
                placeholder="Your relay URL"
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
                data-testid={`${testIdPrefix}-relay-setting-input`}
            />
            <Button type="submit" variant="outline" data-testid={`${testIdPrefix}-relay-setting-save`}>Check and keep</Button>
        </form>
    );
    // A failed read leaves the place empty; a read in flight is a loading state.
    if (read.status === "absent" || read.status === "failed") return null;
    if (read.status === "pending") {
        return <p className="text-sm text-ink-muted" data-testid={`${testIdPrefix}-relay-checking`}>Checking the relays…</p>;
    }
    const { relay, passing, checks } = read.value;
    const failed = checks.filter((c) => c.verdict === "fails");
    return (
        <section className="space-y-2 text-sm text-ink-body" data-testid={`${testIdPrefix}-relay-panel`}>
            {passing.length > 0 && <BatchPathRisk testId={`${testIdPrefix}-batch-risk`} />}
            {relay && (
                <p data-testid={`${testIdPrefix}-relay-in-use`}>
                    Acts on the batch path are signed for the batch verifier and sent to the relay{" "}
                    <code className="font-mono text-xs">{relay.url}</code>. {COMPARED}
                </p>
            )}
            {!relay && passing.length > 1 && (
                <div className="space-y-1" data-testid={`${testIdPrefix}-relay-choice`}>
                    <p>Several relays match this deployment&apos;s batch verifier. Choose the one your acts go to.</p>
                    {passing.map((r) => (
                        <Button key={r.url} type="button" variant="outline" size="sm" onClick={() => choose(r.url)} data-testid={`${testIdPrefix}-relay-choose`}>
                            {r.url}
                        </Button>
                    ))}
                </div>
            )}
            {!relay && passing.length === 0 && (
                <p data-testid={`${testIdPrefix}-relay-none`}>{NO_RELAY_LINE}</p>
            )}
            {failed.length > 0 && (
                <ul className="space-y-1 text-xs text-ink-muted" data-testid={`${testIdPrefix}-relay-failed-checks`}>
                    {failed.map((c) => (
                        <li key={c.url}>
                            <code className="font-mono">{c.url}</code> is not offered: {c.verdict === "fails" ? c.reason : ""}.
                        </li>
                    ))}
                </ul>
            )}
            {receipt && <p data-testid={`${testIdPrefix}-relay-receipt`}>{relayReceiptLine(receipt)}</p>}
            {settingForm}
            {refused && <p className="text-xs text-error-fg" data-testid={`${testIdPrefix}-relay-setting-refused`}>{STORAGE_REFUSED_SETTING}</p>}
        </section>
    );
}
