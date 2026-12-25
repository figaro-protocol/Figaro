/**
 * PinnedTokenNote — the binding surface tells a seller what a designer's
 * token pin means before it binds: every payment and bond under the process design
 * moves in that token. The pin is read by its declared field from the
 * process-design-scoped terms once the specs are read; while they are being read
 * the note says so, never a silence a seller would read as "no pin"; a
 * process design with no pin gets no note.
 */
import React from "react";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { TOKEN } from "../support/parties";
import { render, screen } from "@testing-library/react";
import type { ProcessDesign } from "@figaro-protocol/sdk";

vi.mock("@/hooks/useTokenSymbol", () => ({
    useTokenSymbol: (address: string) => ({ data: address ? "MOCK" : undefined }),
}));
const specsState = { loaded: true, failed: false };
vi.mock("@/lib/registries/useClauseSpecs", () => ({
    useClauseSpecs: () => ({ version: 0, loaded: specsState.loaded, failed: specsState.failed, errors: [] }),
}));

import { PinnedTokenNote } from "@/components/members/PinnedTokenNote";
import { keyOf, primeClauseSpecs } from "../lib/primeClauseSpecs";


beforeAll(async () => {
    await primeClauseSpecs(["figaro-commerce", "figaro-utility-token"]);
});

describe("PinnedTokenNote — binding a pinned process design accepts its token", () => {
    // Built per test: the specs are primed in beforeAll, after collection.
    const pinned = (): ProcessDesign => ({
        agreements: [],
        processDesignClauses: { [keyOf("figaro-utility-token")]: { token: TOKEN } },
    });

    it("names the pinned token, by symbol and address, for every payment and bond under the process design", () => {
        specsState.loaded = true;
        render(<PinnedTokenNote processDesign={pinned()} slug="pinned" />);
        const note = screen.getByTestId("seller-process-design-pinned-token-pinned");
        expect(note.textContent).toContain("By binding this process design you accept MOCK (" + TOKEN + ")");
        expect(note.textContent).toContain("every payment and bond under it");
    });

    it("renders nothing for a process design whose designer pinned no token", () => {
        specsState.loaded = true;
        const processDesign: ProcessDesign = { agreements: [], processDesignClauses: {} };
        const { container } = render(<PinnedTokenNote processDesign={processDesign} slug="open" />);
        expect(container.textContent).toBe("");
        expect(screen.queryByTestId("seller-process-design-pinned-token-open")).toBeNull();
    });

    it("says the terms are being read while the specs load, instead of a silence read as no pin", () => {
        specsState.loaded = false;
        render(<PinnedTokenNote processDesign={pinned()} slug="loading" />);
        expect(screen.getByTestId("seller-process-design-clauses-reading-loading").textContent).toMatch(/Reading/);
        expect(screen.queryByTestId("seller-process-design-pinned-token-loading")).toBeNull();
        specsState.loaded = true;
    });

    it("renders nothing, not a reading line, when the registry read failed", () => {
        // A failed read is not a read in flight (docs/OPEN_WORLD.md § 1): no
        // loading sentence stands for a read that will not land.
        specsState.loaded = false;
        specsState.failed = true;
        try {
            const { container } = render(<PinnedTokenNote processDesign={pinned()} slug="failed" />);
            expect(container.textContent).toBe("");
            expect(screen.queryByTestId("seller-process-design-clauses-reading-failed")).toBeNull();
        } finally {
            specsState.loaded = true;
            specsState.failed = false;
        }
    });
});
