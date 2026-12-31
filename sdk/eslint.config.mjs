import tsParser from "@typescript-eslint/parser";
import vitest from "@vitest/eslint-plugin";

// The SDK's ESLint config covers its Vitest files only. It refuses a test
// which cannot fail: a case with no assertion, an assertion that runs only on
// one branch, an expect that is never awaited or called, a focused case, a
// commented-out case, and two cases with one title. Type checking stays with
// tsc (`npm run lint`).

// The calls that count as a test's assertion: Vitest's own, fast-check's
// `fc.assert`, which throws when a property fails, and two helpers of the
// tests that call `expect` themselves: `refusedAt` (tests/clauses/spec.test.ts)
// and `writeHarvestedFixture` (tests/harvest.ts), which fails the run when the
// fixture it writes differs from the one committed; and `accepts`, `refuses`
// and `roundTrips` (tests/clauses/examples.test.ts).
const ASSERTIONS = ["expect", "assert", "fc.assert", "refusedAt", "refusedAndNothingSent", "refusedAsUnreadable", "writeHarvestedFixture", "accepts", "refuses", "roundTrips"];

export default [
    {
        // A test file may carry a disable comment for a rule of another
        // linter; this config does not report it as unused.
        linterOptions: { reportUnusedDisableDirectives: "off" },
    },
    {
        files: ["tests/**/*.test.ts"],
        languageOptions: { parser: tsParser },
        plugins: { vitest },
        rules: {
            "vitest/expect-expect": ["error", { assertFunctionNames: ASSERTIONS }],
            "vitest/no-conditional-expect": "error",
            // Vitest's expect takes the value and an optional message.
            "vitest/valid-expect": ["error", { maxArgs: 2 }],
            "vitest/no-identical-title": "error",
            "vitest/no-focused-tests": "error",
            "vitest/no-commented-out-tests": "error",
        },
    },
];
