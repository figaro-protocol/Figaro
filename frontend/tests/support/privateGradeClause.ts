/**
 * A made-up clause with one private committed value of few possibilities and
 * the blinding value that keeps it from being guessed, pinned under
 * `clauseId`.
 */
import { pinSpec } from "../lib/primeClauseSpecs";

export function privateGradeClause(clauseId: string) {
    return pinSpec({
        clauseId,
        version: 1,
        title: "Private grade",
        description: "A private committed value with few possibilities.",
        fields: [
            { name: "grade", type: "enum", values: ["a", "b", "c"], required: true, disposition: "private" },
            { name: "blinding", type: "string", format: "bytes32-hex", required: true, disposition: "private", blinding: true },
        ],
    });
}
