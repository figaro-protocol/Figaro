"use client";

import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { Input } from "@/components/ui/Input";
import { useMounted } from "@/lib/shared/useMounted";
import { getWitnessSwapAndCommitCoordinator } from "@/lib/composability/contracts";
import { checkSwapCoordinator, type SwapCoordinatorCheck } from "@/lib/composability/swapFunding";
import { readSwapCoordinatorSetting, writeSwapCoordinatorSetting } from "@/lib/composability/swapCoordinatorSetting";
import { useContractSettingForm, type ContractSettingFormArgs } from "@/lib/composability/useContractSettingForm";

/** What the visitor is told before any address is accepted, in this order. */
const BEFORE_NAMING = [
    "The address you name becomes the spender of a token permit you sign when you fund a bond through a swap.",
    "A coordinator that does not swap can keep up to the maximum input of that signature.",
    "Your order and your bond are not exposed: FigaroCore pulls the bond from your own wallet.",
    "This page cannot judge the contract. It checks only that the address has code on this chain, that it answers permit2() and router(), and that its Permit2 is the one the deployment record's coordinator names. A contract that passes is not shown to be safe.",
    "The setting is kept in this browser only.",
    "Clearing it returns to the deployment record's coordinator.",
] as const;

/** The role's own read, write and check, for the card's form. */
const SWAP_COORDINATOR_FORM: ContractSettingFormArgs<Extract<SwapCoordinatorCheck, { status: "answers" }>> = {
    read: readSwapCoordinatorSetting,
    write: writeSwapCoordinatorSetting,
    check: checkSwapCoordinator,
    addressOf: (answer) => answer.coordinator,
};

/**
 * SwapCoordinatorSetting — the swap-and-commit coordinator this browser names
 * for the page's chain (`swapCoordinatorSetting.ts`). It follows the payout
 * splitter's setting (`PayoutRoutingPanel`): one contract address per chain,
 * kept in this browser, shown in full, with a Change control. It sits on
 * `/endpoints` beside the browser's other settings, since it bears on every
 * funding surface and on none alone.
 *
 * Before an address is accepted the card says what naming it does, and the
 * page checks it on the chain it reads (`checkSwapCoordinator`): code at the
 * address, answers to `permit2()` and `router()`, and the Permit2 the
 * deployment record's coordinator names. A refusal shows its reason. A
 * contract that passes is shown with its Permit2 and router in full, and the
 * visitor names it in a second step. Nothing is defaulted: with no setting,
 * the card says the deployment record's coordinator is used, or that the
 * deployment record names none and no swap is offered.
 */
export function SwapCoordinatorSetting() {
    const mounted = useMounted();
    const { draft, type, check, checking, editing, named, runCheck, accept, clear, startEditing, cancel } = useContractSettingForm(SWAP_COORDINATOR_FORM);
    // The deployment record's own coordinator.
    const recorded = getWitnessSwapAndCommitCoordinator();

    // The setting lives in this browser's storage: nothing renders before mount.
    if (!mounted) return null;

    return (
        <Card className="p-6 space-y-3" data-testid="swap-coordinator-setting">
            <h2 className="text-sm font-semibold text-ink-heading">Swap coordinator</h2>
            <p className="text-sm text-ink-body">
                A bond can be funded from another token you hold: a swap-and-commit coordinator
                swaps it into the process&apos;s token as the order commits. Anyone may deploy one.
            </p>
            {named ? (
                <p className="text-xs text-ink-body" data-testid="swap-coordinator-current">
                    Your funding legs are built against{" "}
                    <span className="font-mono break-all" data-testid="swap-coordinator-current-address">{named}</span>
                    , the coordinator you named in this browser for this chain.
                </p>
            ) : recorded ? (
                <p className="text-xs text-ink-body" data-testid="swap-coordinator-current">
                    No coordinator is named in this browser for this chain, so the deployment record&apos;s coordinator{" "}
                    <span className="font-mono break-all">{recorded}</span> is used.
                </p>
            ) : (
                <p className="text-xs text-ink-body" data-testid="swap-coordinator-current">
                    No coordinator is named in this browser for this chain, and the deployment record names none,
                    so no swap is offered.
                </p>
            )}
            {!editing && (
                <div className="flex flex-wrap gap-2">
                    <Button type="button" size="sm" variant="outline" onClick={startEditing} data-testid="swap-coordinator-change">
                        {named ? "Change" : "Name a coordinator"}
                    </Button>
                    {named && (
                        <Button type="button" size="sm" variant="outline" onClick={clear} data-testid="swap-coordinator-clear">
                            Clear
                        </Button>
                    )}
                </div>
            )}
            {editing && (
                <div className="space-y-2" data-testid="swap-coordinator-form">
                    <ol className="list-decimal pl-5 space-y-1 text-xs text-ink-body" data-testid="swap-coordinator-before">
                        {BEFORE_NAMING.map((line) => <li key={line}>{line}</li>)}
                    </ol>
                    <div className="flex items-center gap-2">
                        <Input
                            type="text"
                            value={draft}
                            onChange={(e) => type(e.target.value)}
                            placeholder="0x swap-and-commit coordinator"
                            data-testid="swap-coordinator-input"
                            className="flex-1 rounded px-2 py-1 text-xs font-mono"
                        />
                        <Button type="button" size="sm" variant="outline" disabled={checking} onClick={() => void runCheck()} data-testid="swap-coordinator-check">
                            {checking ? "Checking…" : "Check"}
                        </Button>
                        <Button type="button" size="sm" variant="ghost" onClick={cancel} data-testid="swap-coordinator-cancel">
                            Cancel
                        </Button>
                    </div>
                    {check?.status === "refused" && (
                        <p className="text-xs text-error-fg" data-testid="swap-coordinator-refused">{check.reason}</p>
                    )}
                    {check?.status === "answers" && (
                        <div className="space-y-1 text-xs text-ink-body" data-testid="swap-coordinator-answers">
                            <p>
                                The contract at{" "}
                                <span className="font-mono break-all" data-testid="swap-coordinator-answers-address">{check.coordinator}</span>{" "}
                                answers as a coordinator. That is all the page has checked.
                            </p>
                            <p>
                                Permit2: <span className="font-mono break-all" data-testid="swap-coordinator-answers-permit2">{check.permit2}</span>
                            </p>
                            <p>
                                Router: <span className="font-mono break-all" data-testid="swap-coordinator-answers-router">{check.router}</span>
                            </p>
                            <Button type="button" size="sm" variant="outline" onClick={accept} data-testid="swap-coordinator-save">
                                Name this coordinator
                            </Button>
                        </div>
                    )}
                </div>
            )}
        </Card>
    );
}
