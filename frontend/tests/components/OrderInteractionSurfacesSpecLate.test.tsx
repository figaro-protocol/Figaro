/**
 * OrderInteractionSurfaces reads each clause's spec from the module cache
 * synchronously. When the agreement is read before its clause's spec has
 * landed, the surface must still mount once the spec lands: the component
 * re-renders on the spec loader's `version` (`useClauseSpecs`), never only on
 * its own reads. Without that call the surface stays absent for good, as the
 * devnet's freelancer chain showed when the specs landed after the agreement.
 */
import { act, render, screen } from "@testing-library/react";
import { useSyncExternalStore } from "react";
import { describe, expect, it, vi } from "vitest";

const CLAUSE = "0x00000000000000000000000000000000000000000000000000000000000000c1";
const CHECKOUT = "0x00000000000000000000000000000000000000000000000000000000000000a1" as const;

const specs = new Map<string, unknown>();
let version = 0;
const listeners = new Set<() => void>();
function landSpec(key: string, spec: unknown) {
    specs.set(key, spec);
    version += 1;
    listeners.forEach((l) => l());
}

vi.mock("@/hooks/useProcessAgreements", () => ({
    useProcessAgreements: () => new Map([[CHECKOUT, { clauses: [{ clause: CLAUSE }] }]]),
}));
vi.mock("@/lib/shared/clauseSpecSource", () => ({
    getClauseSpec: (key: string) => specs.get(key),
}));
vi.mock("@/lib/registries/useClauseSpecs", () => ({
    useClauseSpecs: () => {
        const v = useSyncExternalStore(
            (l) => { listeners.add(l); return () => listeners.delete(l); },
            () => version,
        );
        return { loaded: true, loadedCount: specs.size, total: 1, failed: false, errors: [], version: v };
    },
}));
vi.mock("@/components/runtime/interactionSurfaces", () => ({
    getInteractionSurface: (id: string | undefined) =>
        id === "ecdh-content" ? () => <div data-testid="declared-surface" /> : null,
}));

import { OrderInteractionSurfaces } from "@/components/runtime/OrderInteractionSurfaces";

describe("OrderInteractionSurfaces — a spec that lands after the agreement", () => {
    it("mounts the declared surface once the clause's spec lands", () => {
        render(
            <OrderInteractionSurfaces
                processId="0x01"
                orderHash="0x02"
                checkoutHash={CHECKOUT}
                buyer="0x1111111111111111111111111111111111111111"
                seller="0x2222222222222222222222222222222222222222"
            />,
        );
        expect(screen.queryByTestId("declared-surface")).toBeNull();
        act(() => landSpec(CLAUSE, { block: { runtime: { interaction: { interface: "ecdh-content" } } } }));
        expect(screen.getByTestId("declared-surface")).toBeTruthy();
    });
});
