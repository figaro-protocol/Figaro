/**
 * The onboarding wizard's draft, as `useOnboardingState` answers it to a
 * step's form: `{ state, loaded: true, subject, update }`. Importing it
 * registers no stand-in. Vitest hoists `vi.mock`, so a test reaches the two
 * factories from an async one:
 *
 *     // the real module's steps kept, the hook alone replaced
 *     vi.mock("@/lib/registries/onboardingState", async (importOriginal) =>
 *         (await import("../support/onboardingDraft")).onboardingStateMock(await importOriginal(), () => wizardDraft(STATE)));
 *
 *     // the hook and made-up step links, nothing of the real module
 *     vi.mock("@/lib/registries/onboardingState", async () =>
 *         (await import("../support/onboardingDraft")).onboardingStateAloneMock(() => ONBOARDING));
 *
 * `draft` is read on every call. A test whose form must see one object
 * across renders, as the hook keeps it, builds it once with `wizardDraft`
 * and answers that. The review step's own stand-in is `./onboardingReviewQuiet`.
 */
import { vi } from "vitest";
import { WALLET } from "./parties";

/** What the hook answers once the draft has loaded. */
export function wizardDraft(state: unknown, subject: string = WALLET, update: (...patch: never[]) => unknown = vi.fn()) {
    return { state, loaded: true, subject, update };
}

/** The real module, its hook answering `draft()`. */
export function onboardingStateMock<M extends object>(actual: M, draft: () => unknown): M {
    return { ...actual, useOnboardingState: draft };
}

/** The hook answering `draft()`, and the step links as made-up paths. */
export function onboardingStateAloneMock(draft: () => unknown, next = "/next") {
    return { useOnboardingState: draft, onboardingNextHref: () => next, onboardingPrevHref: () => "/prev" };
}

/** The token a draft's profile accepts, and that profile. */
export const DRAFT_TOKEN = "0x5fbdb2315678afecb367f032d93f642f64180aa3";
export const MEMBER_DRAFT_PROFILE = { name: "Member", defaultTokenAddress: DRAFT_TOKEN, acceptedTokens: [{ address: DRAFT_TOKEN, symbol: "TKN" }] };

/** `WALLET`'s binding to one process design, as the draft holds it. */
export function sellerBinding<E extends object>(design: string, extra?: E) {
    return { bindingId: `binding:${WALLET}:${design}`, subjectAddress: WALLET, processDesignHash: design, ...extra } as { bindingId: string; subjectAddress: typeof WALLET; processDesignHash: string } & E;
}
