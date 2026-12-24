/**
 * A ladder card the order page derives reaches the attestation submitter with
 * the place and the content the card names. The card comes from the real
 * derivation (`deriveProcessModelFromRuntime`) over a committed agreement
 * whose clause marks a ladder; pressing it runs the real dispatcher
 * (`executeTransactionCapabilityAction`) over the real executors
 * (`createCapabilityExecutors`). The submitter is the seam: what it sends to
 * the coordinator is held by `contractWriteSites.test.tsx`.
 *
 * What a caller depends on: the role is the party the card was derived for,
 * the order and clause are the card's, and the content decodes, against the
 * clause's own spec, to the step the card offered.
 */
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { Agreement } from "@figaro-protocol/sdk";
import { decodeContentFromSpec } from "@figaro-protocol/sdk/clauses";
import { pinSpec } from "./primeClauseSpecs";
import { loadPinned } from "../support/pinnedSpec";
import { clauseCards, ladderSpec } from "../support/ladderClause";
import { BUYER, ROOT_SELLER as SELLER, LONE_HASH as ORDER_HASH, LONE_CHECKOUT as CHECKOUT_HASH, loneOrder as order, loneSummary as summary } from "./twoOrderProcess";
import { getClauseSpec } from "@/lib/shared/clauseSpecSource";
import { deriveProcessModelFromRuntime } from "@/lib/semantic/deriveProcessModelFromRuntime";
import { executeTransactionCapabilityAction } from "@/lib/semantic/executeTransactionCapability";
import { createCapabilityExecutors, type CapabilityExecutorDeps } from "@/lib/semantic/createCapabilityExecutors";
import type { RuntimeAttestation } from "@/lib/core/attestationIndexer";

const pinned = pinSpec(ladderSpec("test-ladder-to-write", "A process-log ladder whose steps each party advances."));

const agreements = new Map<string, Agreement>([
    [CHECKOUT_HASH, { version: "a1", buyer: BUYER, seller: SELLER, clauses: [{ clause: pinned.clauseKey, data: {} }] }],
]);

/** The one ladder card the page derives for `address`. */
function ladderCard(address: string, attestations: RuntimeAttestation[] = []) {
    const cards = clauseCards(deriveProcessModelFromRuntime(summary, [order], agreements, address, undefined, attestations), pinned.clauseKey);
    expect(cards).toHaveLength(1);
    return cards[0];
}

/** Press the card: the real dispatcher over the real executors, the submitter recorded. */
async function press(card: ReturnType<typeof ladderCard>) {
    const submitAttestation = vi.fn(async () => `0x${"77".repeat(32)}`);
    const { executorCallbacks } = createCapabilityExecutors({ submitAttestation } as unknown as CapabilityExecutorDeps);
    await executeTransactionCapabilityAction(card.action, executorCallbacks);
    expect(submitAttestation).toHaveBeenCalledTimes(1);
    const [role, args] = submitAttestation.mock.calls[0] as unknown as [string, { orderHash: string; clauseId: string; stage: number; content: `0x${string}` }];
    return { role, args, step: decodeContentFromSpec(getClauseSpec(pinned.clauseKey)!, args.content, { stage: args.stage }).event };
}

describe("a derived ladder card reaches the attestation submitter", () => {
    beforeAll(async () => {
        await loadPinned(pinned, "mem://test-ladder-to-write");
    });

    for (const [party, address] of [["seller", SELLER], ["buyer", BUYER]] as const) {
        it(`the ${party}'s first step is sent as the ${party}, on its order and clause, its content the step offered`, async () => {
            const card = ladderCard(address);
            const sent = await press(card);
            expect(sent.role).toBe(party);
            expect(sent.args).toMatchObject({ orderHash: ORDER_HASH, clauseId: pinned.clauseKey, stage: 0 });
            expect(sent.step).toBe(card.eventCode);
            expect(sent.step).toBe("started");
        });
    }

    it("after the seller's own first step on the chain, its next card sends the next step", async () => {
        const started: RuntimeAttestation = {
            clauseId: pinned.clauseKey, orderHash: ORDER_HASH, stage: 0, attester: SELLER,
            contentRef: `0x${"00".repeat(32)}`, blockNumber: 1, universe: "direct",
        };
        const sent = await press(ladderCard(SELLER, [started]));
        expect(sent.role).toBe("seller");
        expect(sent.step).toBe("done");
    });
});
