/**
 * A process-log ladder clause and the cards a derived process model offers
 * for one clause. Import from a test:
 *
 *   import { ladderSpec, clauseCards } from "../support/ladderClause";
 *   const pinned = pinSpec(ladderSpec("test-ladder-log", "Declares a ladder."));
 *   const cards = clauseCards(deriveProcessModelFromRuntime(...), pinned.clauseKey);
 */
import type { CapabilityModel, ProcessModel } from "@/lib/semantic/models";
import { clauseBlock } from "./termClause";

/** The `block` of a process-log clause that marks its `event` field as its ladder. */
export const ladderBlock = { ...clauseBlock("attestations"), runtime: { interaction: null, ladder: "event" } };

/** A clause under the `attestations` article whose spec marks a two-step
 *  ladder (`started`, `done`) and declares no attester and no stage set. */
export const ladderSpec = (clauseId: string, description: string) => ({
    clauseId,
    version: 1,
    title: "Ladder log",
    description,
    fields: [{ name: "event", type: "enum", values: ["started", "done"], required: true }],
    stages: {},
    block: ladderBlock,
});

/** The submit-attestation cards a model offers for one clause, over every order. */
export const clauseCards = (model: Pick<ProcessModel, "orders">, clauseKey: string): CapabilityModel[] =>
    model.orders.flatMap((o) => o.capabilities)
        .filter((c) => c.action.executionType === "transaction" && c.action.kind === "submit-clause-attestation"
            && c.action.clauseKey === clauseKey);
