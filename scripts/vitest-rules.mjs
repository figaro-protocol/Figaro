// The rules of @vitest/eslint-plugin that refuse a test which cannot fail,
// for the ESLint configs of sdk/ and frontend/: a case with no assertion, an
// assertion that runs only on one branch, an expect that is never awaited or
// called, a focused case, a commented-out case, and two cases with one title.
// It imports nothing; each config brings its own plugin.

/** `assertFunctionNames` are the calls that count as a package's assertion. */
export const vitestRules = (assertFunctionNames) => ({
    "vitest/expect-expect": ["error", { assertFunctionNames }],
    "vitest/no-conditional-expect": "error",
    // Vitest's expect takes the value and an optional message.
    "vitest/valid-expect": ["error", { maxArgs: 2 }],
    "vitest/no-identical-title": "error",
    "vitest/no-focused-tests": "error",
    "vitest/no-commented-out-tests": "error",
});
