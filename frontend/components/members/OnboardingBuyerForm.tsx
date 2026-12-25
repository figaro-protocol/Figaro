"use client";

import { useEffect, useState } from "react";
import Link from "@/components/shared/Link";
import { Card } from "@/components/ui/Card";
import { onboardingPrevHref } from "@/lib/registries/onboardingState";
import type {
    BuyerProcessDesignSubscription,
} from "@/lib/registries/memberProfileMetadata";
import { ProcessDesignChoiceRow } from "@/components/members/ProcessDesignChoiceRow";
import { NetworkReadFailedNotice } from "@/components/shared/NetworkReadFailedNotice";
import { OnboardingLoadingCard, OnboardingStepFooter, PUBLISHED_DESIGNS_READ, finishStep, type OnboardingStepChromeProps, toggledSet, useListedProcessDesignChoices, useOnboardingStepState } from "@/components/members/OnboardingStepChrome";
import { PROSE_LINK } from "@/components/shared/proseLink";

/**
 * The Buy through step of the member wizard — the twin of Sell through. The member SUBSCRIBES the
 * process designs they buy through — their own list, independent of the
 * seller bindings, because a wallet does not buy through the process designs
 * it sells through — and toggles which of the data those trades
 * co-produce is offered for sale. Subscribing is the buyer's
 * verb; BINDING stays the seller's.
 *
 * Optional: a member who only sells ships with no subscriptions.
 * Prices never live here — data products are priced as items in the
 * member's own catalog.
 */

function buildSubscriptions(subscribedHashes: Set<string>): BuyerProcessDesignSubscription[] {
    return [...subscribedHashes].map((h) => ({ processDesignHash: h as `0x${string}` }));
}

export interface OnboardingBuyerFormProps extends OnboardingStepChromeProps {
    /**
     * Edit-mode override. When provided, the submit handler calls
     * `onSave(subscriptions)` instead of routing to the next wizard step.
     */
    onSave?: (subscriptions: BuyerProcessDesignSubscription[]) => Promise<void>;
}

export function OnboardingBuyerForm({
    onSave,
    ...chrome
}: OnboardingBuyerFormProps = {}) {
    const { mounted, state, loaded, update, hydrated, markHydrated, advance } = useOnboardingStepState("buyer");

    const { choices, readPending, readFailed } = useListedProcessDesignChoices();

    const [subscribed, setSubscribed] = useState<Set<string>>(new Set());

    // Hydrate during render, once: the draft is React state already read
    // (`loaded`), so the persistence effect below first runs with it.
    if (!hydrated && loaded) {
        setSubscribed(new Set((state.buyerProcessDesigns ?? []).map((s) => s.processDesignHash)));
        markHydrated();
    }

    useEffect(() => {
        if (!hydrated) return;
        update({
            buyerProcessDesigns: buildSubscriptions(subscribed),
        });
    }, [subscribed, hydrated, update]);

    function toggle(processDesignHash: string) {
        setSubscribed((prev) => toggledSet(prev, processDesignHash));
    }

    function handleNext(e: React.FormEvent) {
        e.preventDefault();
        if (readPending || readFailed) return;
        finishStep(onSave && (() => onSave(buildSubscriptions(subscribed))), advance);
    }

    if (!mounted) {
        return <OnboardingLoadingCard />;
    }


    return (
        <form onSubmit={handleNext} className="space-y-8">
            <Card className="p-6 space-y-3 text-sm text-ink-body">
                <p>
                    Subscribe the process designs you buy through. Every trade
                    co-produces data, and the data from your side of a
                    purchase are yours — subscribing a process design surfaces its
                    data below, where you choose what you offer
                    for sale, to whom, and from when. This step is optional: a
                    member who only sells simply leaves it empty.
                </p>
                <p>
                    Prices never live here. Data products are priced as items in
                    your own catalog, like anything else you sell.
                </p>
            </Card>

            {readPending && <OnboardingLoadingCard />}
            {readFailed && <NetworkReadFailedNotice what={PUBLISHED_DESIGNS_READ} testId="buyer-process-designs-read-failed" />}
            <div className="space-y-3">
                {choices.map((choice) => {
                    const isSubscribed = subscribed.has(choice.processDesignHash);
                    return (
                        <ProcessDesignChoiceRow
                            key={choice.slug}
                            choice={choice}
                            checked={isSubscribed}
                            onToggle={() => toggle(choice.processDesignHash)}
                            testIdPrefix="buyer-process-design"
                        />
                    );
                })}
            </div>

            {subscribed.size > 0 && (
                <Card className="p-6 text-sm text-ink-body space-y-2">
                    <p>
                        Sell the data your trades produce by listing it as items in{" "}
                        <Link href="/members/catalog" className={PROSE_LINK}>
                            your catalog
                        </Link>
                        {" "}— fixed or rate, in the tokens you accept. The item&apos;s
                        license terms (scope, access, redistribution, source
                        processes) are filled on the item and ride into the
                        agreement both parties sign.
                    </p>
                    <p>
                        To make those items orderable, bind a data-sale process design on
                        the{" "}
                        <Link href="/members/processes" className={PROSE_LINK}>
                            Sell through
                        </Link>
                        {" "}step — one whose composition carries the
                        data-license and content-handoff terms, like the anchored
                        data-stream subscription reference.
                    </p>
                </Card>
            )}

            <OnboardingStepFooter
                chrome={chrome}
                readFailed={readFailed}
                readPending={readPending}
                defaultBackHref={onboardingPrevHref("buyer")}
            />
        </form>
    );
}
