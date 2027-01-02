"use client";

import { ReactNode } from "react";
import { StepIndicator } from "@/components/shared/StepIndicator";
import { ONBOARDING_STEPS, onboardingStepHref, type OnboardingStep } from "@/lib/registries/onboardingState";

/** The wizard's steps for the indicator: each links back to its own route. */
const WIZARD_STEPS = ONBOARDING_STEPS.map((s) => ({ id: s.id, label: s.label, href: onboardingStepHref(s.id) }));

interface OnboardingShellProps {
    stepId: OnboardingStep["id"];
    title: string;
    /** The text of the lead paragraph below the title. */
    description?: ReactNode;
    /** Step body. */
    children: ReactNode;
}

/**
 * Per-step layout primitive. Renders the step indicator, a title,
 * an optional lead paragraph, the draft-persistence line, and the step body.
 *
 * The persistence line is rendered here, once, for every step: the draft is
 * wallet-keyed browser storage (`lib/registries/onboardingState`), so saying so
 * on one step and not the next would be a lie on the quiet step.
 *
 * Wallet-not-connected case: each step decides whether to render its
 * own connect-wallet prompt (the doorway does not require a
 * wallet; later screens do). The shell does not gate.
 */
export function OnboardingShell({
    stepId,
    title,
    description,
    children,
}: OnboardingShellProps) {
    return (
        <div className="space-y-12">
            <StepIndicator steps={WIZARD_STEPS} currentStepId={stepId} label="Onboarding progress" />
            <header className="space-y-4">
                <h1 className="text-heading-h1 text-ink-heading">{title}</h1>
                {description && (
                    <p className="text-body-lead text-ink-body">{description}</p>
                )}
                <p className="text-xs text-ink-muted" data-testid="onboarding-draft-persistence">
                    Saved in this browser as you type, under your wallet address: reload or
                    come back later and this step reopens with what you entered. Nothing
                    reaches the network until you publish on the last step.
                </p>
            </header>
            <div>{children}</div>
        </div>
    );
}
