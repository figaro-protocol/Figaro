/**
 * Made-up clauses with one private committed value and the blinding value
 * that keeps it from being guessed, pinned under `clauseId`:
 * `privateGradeClause` for a value of few possibilities, `privateTermClause`
 * for a free string. Import the one a test signs.
 */
import type { Agreement } from "@figaro-protocol/sdk";
import { pinSpec } from "../lib/primeClauseSpecs";

/** The blinding field of a private set, as every spec here declares it. */
export const BLINDING_FIELD = { name: "blinding", type: "string", format: "bytes32-hex", required: true, disposition: "private", blinding: true } as const;

/** A blinding field under a name of its own: a reader follows the mark, never the name. */
export const SEAL_FIELD = { name: "seal", type: "string", format: "bytes32-hex", required: true, disposition: "private", blinding: true };

/** A private value a test follows: what no public file and no stranger's message may carry. */
export const PRIVATE_PLACE = "Back door of 41 Quay Street";

export function privateGradeClause(clauseId: string) {
    return pinSpec({
        clauseId,
        version: 1,
        title: "Private grade",
        description: "A private committed value with few possibilities.",
        fields: [
            { name: "grade", type: "enum", values: ["a", "b", "c"], required: true, disposition: "private" },
            BLINDING_FIELD,
        ],
    });
}

/** The same clause with a free string in `grade`, under the title a test gives it. */
export function privateTermClause(clauseId: string, title: string) {
    return pinSpec({
        clauseId,
        version: 1,
        title,
        description: "A made-up clause with a private committed value.",
        fields: [
            { name: "grade", type: "string", required: true, disposition: "private" },
            BLINDING_FIELD,
        ],
    });
}

/** A place known to the counterparty alone, committed with its blinding value. */
export function dropOffClause(clauseId: string) {
    return pinSpec({
        clauseId,
        version: 1,
        title: "Drop-off place",
        description: "Where the goods are left, known to the counterparty alone.",
        fields: [{ name: "place", type: "string", required: true, disposition: "private" }, BLINDING_FIELD],
    });
}

/** A reading the parties hold off chain. */
export const READING_FIELD = { name: "reading", type: "string", required: true, disposition: "private" } as const;

/** The blinding value an agreement carries for the clause `clauseKey`. */
export const blindingOf = (agreement: Agreement, clauseKey: string) =>
    agreement.clauses.find((c) => c.clause.toLowerCase() === clauseKey.toLowerCase())?.data?.blinding;
