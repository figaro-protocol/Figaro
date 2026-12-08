/**
 * `/members/review` shows the accepted set the member page will show once the
 * draft is published: the tokens the profile declares, plus the token each
 * process design the draft binds pins. A design the draft does not bind adds
 * nothing; a registry read that failed adds nothing, and nothing stands in.
 */
import React from "react";
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import type { HydratedProcessDesign } from "@figaro-protocol/sdk";
import {
    _resetClauseSpecCache_TESTING_ONLY,
    loadClauseSpec,
    setClauseSpecFetcher,
} from "@/lib/shared/clauseSpecSource";
import { pinSpec } from "../lib/primeClauseSpecs";

const TOKEN_A = "0x1111111111111111111111111111111111111111";
const TOKEN_B = "0x2222222222222222222222222222222222222222";
const TOKEN_C = "0x3333333333333333333333333333333333333333";
const BOUND = "0x" + "aa".repeat(32);
const UNBOUND = "0x" + "bb".repeat(32);

const m = vi.hoisted(() => ({
    state: {} as Record<string, unknown>,
    choices: { status: "pending" } as { status: string; value?: unknown },
}));

vi.mock("wagmi", async () => (await import("../support/wagmiMock")).wagmiMock());
vi.mock("@/lib/shared/useMounted", () => ({ useMounted: () => true }));
vi.mock("@/lib/registries/onboardingState", () => ({
    useOnboardingState: () => ({ state: m.state, clear: vi.fn() }),
    onboardingStepLabel: (s: string) => s,
}));
vi.mock("@/lib/registries/useMembersRegistry", () => ({
    useMemberProfile: () => ({ read: { status: "pending" } }),
    useRegistrationDeposit: () => ({ status: "pending" }),
    useWithdrawalCooldown: () => ({ data: 60n }),
}));
vi.mock("@/lib/registries/usePublishMemberProfile", () => ({
    usePublishMemberProfile: () => ({ publish: vi.fn(), isPending: false, isConfirming: false, isSuccess: false, error: null }),
}));
// The registry's published process designs: the read is the transport.
vi.mock("@/lib/registries/assemblyChoices", () => ({
    useAssemblyChoices: () => ({ read: m.choices, refetch: vi.fn() }),
}));
vi.mock("@/lib/registries/useClauseSpecs", () => ({
    useClauseSpecs: () => ({ loaded: true, failed: false, version: 0 }),
}));
vi.mock("@/hooks/useTokenSymbol", () => ({
    useTokenSymbol: (address: string) => ({ data: address.toLowerCase() === TOKEN_B ? "BBB" : undefined }),
}));
vi.mock("@/components/shared/ContentImage", () => ({ ContentImage: () => null }));

import { OnboardingReview } from "@/components/members/OnboardingReview";

const canonical = JSON.parse(readFileSync(path.resolve(process.cwd(), "../clauses/figaro-utility-token.json"), "utf8"));
// The canonical spec declares `currency` as the designer's fill: a pin.
const PIN = pinSpec(canonical);

/** A loaded published process design whose design-scoped clauses pin `currency`. */
function choice(processDesignHash: string, currency: string) {
    const hydratedAssembly = {
        assembly: { name: "d", agreements: [], assemblyClauses: { [PIN.clauseKey]: { currency } } },
        agreements: {},
    } as unknown as HydratedProcessDesign;
    return { processDesignHash, hydratedAssembly, state: "loaded" };
}

describe("/members/review — the accepted tokens", () => {
    beforeAll(async () => {
        _resetClauseSpecCache_TESTING_ONLY();
        setClauseSpecFetcher(async () => PIN.bytes);
        await loadClauseSpec(PIN.clauseKey, "pin.json");
    });
    afterAll(() => _resetClauseSpecCache_TESTING_ONLY());
    beforeEach(() => {
        m.state = {
            profile: { name: "Seller", defaultTokenAddress: TOKEN_A, acceptedTokens: [{ address: TOKEN_A, symbol: "AAA" }] },
            assemblies: [{ processDesignHash: BOUND, bindingId: "b" }],
        };
    });

    it("shows the declared token and the token the bound process design pins; an unbound design adds nothing", () => {
        m.choices = { status: "present", value: [choice(BOUND, TOKEN_B), choice(UNBOUND, TOKEN_C)] };
        render(<OnboardingReview />);
        expect(screen.getByTestId("review-accepted-tokens").textContent).toBe("AAA, BBB");
    });

    it("a failed registry read adds nothing, and nothing stands in", () => {
        m.choices = { status: "absent" };
        render(<OnboardingReview />);
        expect(screen.getByTestId("review-accepted-tokens").textContent).toBe("AAA");
        expect(screen.queryByTestId("accepted-token-pinned")).toBeNull();
    });
});
