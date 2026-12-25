/**
 * Made-up clauses with one private committed value and the blinding value
 * that keeps it from being guessed, pinned under `clauseId`:
 * `privateGradeClause` for a value of few possibilities, `privateTermClause`
 * for a free string. Import the one a test signs.
 */
import { pinSpec } from "../lib/primeClauseSpecs";

/** The blinding field of a private set, as every spec here declares it. */
export const BLINDING_FIELD = { name: "blinding", type: "string", format: "bytes32-hex", required: true, disposition: "private", blinding: true } as const;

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
