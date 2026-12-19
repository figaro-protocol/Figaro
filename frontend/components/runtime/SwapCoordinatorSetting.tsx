"use client";

import { ContractSettingCard } from "@/components/runtime/ContractSettingCard";
import { getWitnessSwapAndCommitCoordinator } from "@/lib/composability/contracts";
import { checkSwapCoordinator, type SwapCoordinatorCheck } from "@/lib/composability/swapFunding";
import { readSwapCoordinatorSetting, writeSwapCoordinatorSetting } from "@/lib/composability/swapCoordinatorSetting";
import type { ContractSettingFormArgs } from "@/lib/composability/useContractSettingForm";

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
 * for the page's chain (`swapCoordinatorSetting.ts`), through
 * `ContractSettingCard`. It sits on `/endpoints` beside the browser's other
 * settings, since it bears on every funding surface and on none alone.
 *
 * The check (`checkSwapCoordinator`) reads code at the address, answers to
 * `permit2()` and `router()`, and the Permit2 the deployment record's
 * coordinator names; a contract that passes is shown with both in full. With
 * no setting, the card says the deployment record's coordinator is used, or
 * that the deployment record names none and no swap is offered.
 */
export function SwapCoordinatorSetting() {
    // The deployment record's own coordinator.
    const recorded = getWitnessSwapAndCommitCoordinator();
    return (
        <ContractSettingCard
            testId="swap-coordinator"
            title="Swap coordinator"
            intro={
                <p className="text-sm text-ink-body">
                    A bond can be funded from another token you hold: a swap-and-commit coordinator
                    swaps it into the process&apos;s token as the order commits. Anyone may deploy one.
                </p>
            }
            form={SWAP_COORDINATOR_FORM}
            noun="coordinator"
            placeholder="0x swap-and-commit coordinator"
            before={BEFORE_NAMING}
            current={(named) => {
                if (named) return <>Your funding legs are built against {named}, the coordinator you named in this browser for this chain.</>;
                if (recorded) {
                    return (
                        <>
                            No coordinator is named in this browser for this chain, so the deployment record&apos;s coordinator{" "}
                            <span className="font-mono break-all">{recorded}</span> is used.
                        </>
                    );
                }
                return "No coordinator is named in this browser for this chain, and the deployment record names none, so no swap is offered.";
            }}
            answer={(coordinator) => (
                <>
                    <p>
                        The contract at{" "}
                        <span className="font-mono break-all" data-testid="swap-coordinator-answers-address">{coordinator.coordinator}</span>{" "}
                        answers as a coordinator. That is all the page has checked.
                    </p>
                    <p>
                        Permit2: <span className="font-mono break-all" data-testid="swap-coordinator-answers-permit2">{coordinator.permit2}</span>
                    </p>
                    <p>
                        Router: <span className="font-mono break-all" data-testid="swap-coordinator-answers-router">{coordinator.router}</span>
                    </p>
                </>
            )}
        />
    );
}
