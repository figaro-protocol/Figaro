/**
 * useProcessAgreements hands each consumer a snapshot of the shared store. A
 * consumer that renders before an agreement lands, and subscribes only in its
 * passive effect, misses a landing that falls between the two: the store
 * notifies before the consumer listens, the agreement is then in the cache, so
 * the consumer's own effect asks for nothing, and its snapshot stays without
 * the agreement for the life of the page. On /orders/view that consumer is
 * OrderInteractionSurfaces, which mounts after the workspace has started the
 * read; the page then drew the generic act form and never the clause's
 * declared panel, at random, on the devnet's content-delivery spec.
 */
import { render, act } from "@testing-library/react";
import { useLayoutEffect } from "react";
import { describe, expect, it, vi, beforeEach } from "vitest";

const CHECKOUT = "0x00000000000000000000000000000000000000000000000000000000000000b2";
const AGREEMENT = { clauses: [{ clause: "0xc1" }] };

const fetchAgreement = vi.fn();
vi.mock("@/lib/core/agreementFetch", () => ({ fetchAgreement: (...a: unknown[]) => fetchAgreement(...a) }));

import { useProcessAgreements } from "@/hooks/useProcessAgreements";

type Store = { cache: Map<string, unknown>; subscribers: Set<() => void>; revision?: number };
/** The store of no wallet: the default wagmi mock connects none. */
const store = () => (window as unknown as { __FIGARO_AGREEMENT_STORES__: Map<string, Store> }).__FIGARO_AGREEMENT_STORES__.get("")!;

function Consumer() {
    const agreements = useProcessAgreements([CHECKOUT]);
    return <p data-testid="has">{agreements.has(CHECKOUT) ? "yes" : "no"}</p>;
}

/** Lands the agreement in the store as a finished read does (cache, then
 *  notify), in a layout effect: after the consumer rendered, before its
 *  passive effects subscribe. */
function LandsBeforeSubscribe() {
    useLayoutEffect(() => {
        const s = store();
        s.cache.set(CHECKOUT, AGREEMENT);
        if (typeof s.revision === "number") s.revision += 1;
        for (const sub of s.subscribers) sub();
    }, []);
    return null;
}

describe("useProcessAgreements — an agreement that lands before a consumer subscribes", () => {
    beforeEach(() => {
        delete (window as unknown as { __FIGARO_AGREEMENT_STORES__?: unknown }).__FIGARO_AGREEMENT_STORES__;
        fetchAgreement.mockReset();
        fetchAgreement.mockReturnValue(new Promise(() => {})); // never answers: no other notify rescues the consumer
    });

    it("shows the agreement to a consumer that rendered before it landed", async () => {
        const { getByTestId } = render(<><Consumer /><LandsBeforeSubscribe /></>);
        await act(async () => { await Promise.resolve(); });
        expect(getByTestId("has").textContent).toBe("yes");
    });
});
