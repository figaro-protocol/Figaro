/**
 * A seller's accepted set, as the member page and the discover card show it:
 * the tokens its profile declares, plus the token each process design it has
 * bound pins. A design that pins token B makes B accepted though the profile
 * names only A; a design that pins nothing adds nothing; a bound-design read
 * that failed adds nothing and nothing stands in for it.
 */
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

const SELLER = "0x70997970c51812dc3a010c7d01b50e0d17dc79c8" as const;
const TOKEN_A = "0x1111111111111111111111111111111111111111";
const TOKEN_B = "0x2222222222222222222222222222222222222222";

const state = vi.hoisted(() => ({
    bound: { status: "pending" } as { status: string; value?: unknown },
    symbols: {} as Record<string, string | undefined>,
}));

vi.mock("@/lib/registries/useMemberBoundAssemblies", () => ({
    useMemberBoundAssemblies: () => state.bound,
}));
vi.mock("@/lib/registries/useClauseSpecs", () => ({
    useClauseSpecs: () => ({ loaded: true, failed: false }),
}));
vi.mock("@/hooks/useTokenSymbol", () => ({
    useTokenSymbol: (address: string) => ({ data: state.symbols[address.toLowerCase()] }),
}));

import { useSellerAcceptedTokens } from "@/lib/registries/sellerAcceptedTokens";
import { AcceptedTokenList } from "@/components/members/AcceptedTokenList";

const canonical = JSON.parse(readFileSync(path.resolve(process.cwd(), "../clauses/figaro-utility-token.json"), "utf8"));
// The canonical spec declares `currency` as the designer's fill: a pin.
const PIN = pinSpec(canonical);

/** A bound process design whose design-scoped clauses are `assemblyClauses`. */
function boundDesign(assemblyClauses: Record<string, Record<string, unknown>> | undefined) {
    const hydratedAssembly = { assembly: { name: "d", agreements: [], assemblyClauses }, agreements: {} } as unknown as HydratedProcessDesign;
    return { slug: "d", name: "d", hydratedAssembly, coSellerBindings: [] };
}

function Shown() {
    const tokens = useSellerAcceptedTokens(SELLER, [{ address: TOKEN_A, symbol: "AAA" }]);
    return <p data-testid="accepts"><AcceptedTokenList tokens={tokens} /></p>;
}

describe("useSellerAcceptedTokens — the declared tokens and each bound design's pin", () => {
    beforeAll(async () => {
        _resetClauseSpecCache_TESTING_ONLY();
        setClauseSpecFetcher(async () => PIN.bytes);
        await loadClauseSpec(PIN.clauseKey, "pin.json");
    });
    afterAll(() => _resetClauseSpecCache_TESTING_ONLY());
    beforeEach(() => {
        state.symbols = {};
    });

    it("shows A and B when the profile declares A and a bound design pins B", () => {
        state.bound = { status: "present", value: [boundDesign({ [PIN.clauseKey]: { currency: TOKEN_B } })] };
        state.symbols = { [TOKEN_B]: "BBB" };
        render(<Shown />);
        expect(screen.getByTestId("accepts").textContent).toBe("AAA, BBB");
    });

    it("adds a pin once, and not at all when the profile already declares it", () => {
        state.bound = {
            status: "present",
            value: [
                boundDesign({ [PIN.clauseKey]: { currency: TOKEN_A.toUpperCase().replace("0X", "0x") } }),
                boundDesign({ [PIN.clauseKey]: { currency: TOKEN_B } }),
                boundDesign({ [PIN.clauseKey]: { currency: TOKEN_B } }),
            ],
        };
        state.symbols = { [TOKEN_B]: "BBB" };
        render(<Shown />);
        expect(screen.getByTestId("accepts").textContent).toBe("AAA, BBB");
    });

    it("shows A alone when no bound design pins a token", () => {
        state.bound = { status: "present", value: [boundDesign(undefined)] };
        render(<Shown />);
        expect(screen.getByTestId("accepts").textContent).toBe("AAA");
    });

    it("adds nothing for a bound-design read that failed, and nothing stands in", () => {
        state.bound = { status: "absent" };
        render(<Shown />);
        expect(screen.getByTestId("accepts").textContent).toBe("AAA");
        expect(screen.queryByTestId("accepted-token-pinned")).toBeNull();
    });

    it("names a pinned token whose symbol was not read by its address, never a coined symbol", () => {
        state.bound = { status: "present", value: [boundDesign({ [PIN.clauseKey]: { currency: TOKEN_B } })] };
        render(<Shown />);
        const pinned = screen.getByTestId("accepted-token-pinned");
        expect(pinned.getAttribute("title")).toBe(TOKEN_B);
        expect(pinned.textContent).toMatch(/^0x2222/);
    });
});
