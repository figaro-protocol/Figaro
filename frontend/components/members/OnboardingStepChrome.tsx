import { useCallback, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { useAccount } from "wagmi";
import Link from "@/components/shared/Link";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { useMounted } from "@/lib/shared/useMounted";
import { onboardingNextHref, useOnboardingState, type OnboardingStep } from "@/lib/registries/onboardingState";
import { useProcessDesignChoices, type ProcessDesignChoice } from "@/lib/registries/processDesignChoices";
import { presentValue } from "@/lib/shared/networkRead";

/**
 * The chrome every wizard-step form in `components/members/Onboarding*Form.tsx`
 * shares: submit/back labels and hrefs the caller may override, plus the
 * in-flight/error state an edit-mode caller (driving its own `onSave`) needs
 * to surface. Each form's own `*FormProps` extends this and adds its own
 * `onSave` signature (the payload differs per step).
 */
export interface OnboardingStepChromeProps {
    /** Submit-button label override. Defaults to "Next →". */
    submitLabel?: string;
    /** Back-link href override. Defaults to the step's own wizard predecessor. */
    backHref?: string;
    /** Back-link label override. Defaults to "← Back". */
    backLabel?: string;
    /** Whether the submit is currently in flight. Suppresses double-submission. */
    submitInFlight?: boolean;
    /** External error from `onSave` to render alongside the form's own validation summary. */
    externalError?: string | null;
}

/** The card a wizard-step form renders before it has mounted (its draft is
 *  read from this browser's storage only after hydration). */
export function OnboardingLoadingCard() {
    return <Card className="p-6 text-sm text-ink-muted">Loading…</Card>;
}

/**
 * The footer row every wizard-step form shares, drawn from the form's `chrome`
 * (the props above, handed on whole): the back link (the caller's `backHref`,
 * else the step's `defaultBackHref`; label "← Back" unless overridden) and the
 * submit button ("Next →" unless overridden, "Saving…" and disabled while the
 * submit is in flight). `divided` draws the rule above the row; a form that
 * draws the rule over a wider footer passes false. `readPending` and
 * `readFailed` disable the submit: a step saves nothing until its read has
 * answered, and nothing when it failed. Above the row stands why the
 * save failed: the caller's `externalError`, or the form's own `error` when it
 * has one to put before it.
 */
export function OnboardingStepFooter({
    chrome = {},
    defaultBackHref,
    divided = true,
    readFailed = false,
    readPending = false,
    error = chrome.externalError ?? null,
}: {
    chrome?: OnboardingStepChromeProps;
    defaultBackHref: string;
    divided?: boolean;
    readFailed?: boolean;
    readPending?: boolean;
    error?: string | null;
}) {
    const { backHref, backLabel, submitLabel, submitInFlight = false } = chrome;
    return (
        <>
            {error && <p className="text-sm text-error-fg" role="alert">{error}</p>}
            <div className={`flex items-center justify-between${divided ? " pt-4 border-t border-default" : ""}`}>
                <Link
                    href={backHref ?? defaultBackHref}
                    className="text-sm text-ink-muted hover:text-ink-heading transition-colors"
                >
                    {backLabel ?? "← Back"}
                </Link>
                <Button type="submit" disabled={submitInFlight || readFailed || readPending}>
                    {submitInFlight ? "Saving…" : (submitLabel ?? "Next →")}
                </Button>
            </div>
        </>
    );
}

/**
 * The submit tail every wizard-step form shares: in edit mode the caller's
 * `save` runs and the wizard navigation is suppressed (the caller decides when
 * and where to redirect, and surfaces a failure via `externalError`, so the
 * rejection is swallowed here to keep React's unhandled-rejection logger
 * quiet); otherwise the wizard `advance`s.
 */
export function finishStep(save: (() => Promise<void>) | undefined, advance: () => void): void {
    if (save) {
        save().catch(() => {});
        return;
    }
    advance();
}

/** A copy of `set` with `key` removed when present, added when absent. */
export function toggledSet<K>(set: ReadonlySet<K>, key: K): Set<K> {
    const next = new Set(set);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    return next;
}

/**
 * A step's draft is read into its local state once per subject (the wallet, or the
 * anonymous draft before one connects): `markHydrated()` flips `hydrated` for the
 * current subject, and a new subject starts unhydrated.
 */
function useSubjectHydration(subject: string) {
    const [hydratedFor, setHydratedFor] = useState<string | null>(null);
    const markHydrated = useCallback(() => setHydratedFor(subject), [subject]);
    return { hydrated: hydratedFor === subject, markHydrated };
}

/**
 * What every wizard-step form reads before it renders: whether it has mounted
 * (the draft lives in this browser's storage), the connected wallet, the
 * wallet's draft and its per-subject hydration, and `advance`, which routes to
 * the step after `step`.
 */
export function useOnboardingStepState(step: OnboardingStep["id"]) {
    const router = useRouter();
    const mounted = useMounted();
    const { address } = useAccount();
    const { state, loaded, subject, update } = useOnboardingState(address);
    const { hydrated, markHydrated } = useSubjectHydration(subject);
    const advance = useCallback(() => router.push(onboardingNextHref(step)), [router, step]);
    return { mounted, address, state, loaded, subject, update, hydrated, markHydrated, advance };
}

/**
 * The published process designs a wizard step lists as rows. Until the read is
 * present the step lists no row (`choices` is empty) and `choicesLoaded` is
 * false, so a step that writes from the list waits for it. `readPending` says
 * the read is still running: the step then shows the loading card in place of
 * its rows, and saves nothing yet. `readFailed` says
 * the read failed: the step then says the network could not be read in place
 * of its rows, and saves nothing.
 */
export function useListedProcessDesignChoices(): { choicesLoaded: boolean; choices: ProcessDesignChoice[]; readPending: boolean; readFailed: boolean } {
    const { read } = useProcessDesignChoices();
    const choices = useMemo(() => presentValue(read) ?? [], [read]);
    return { choicesLoaded: read.status === "present", choices, readPending: read.status === "pending", readFailed: read.status === "failed" };
}

/** What the wizard steps' line says could not be read. */
export const PUBLISHED_DESIGNS_READ = "the published process designs";
