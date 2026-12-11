import { configDefaults, defineConfig } from "vitest/config";

import { CHAIN_TEST_FILES } from "./vitest.chain.config.js";

export default defineConfig({
    test: {
        include: ["tests/**/*.test.ts"],
        // The files that need a live chain (and the batch files a built relay
        // binary) are the chain selection's, `npm run test:chain`
        // (vitest.chain.config.ts). `npm test` runs with no chain, so it does
        // not select them. Every file this config selects is a pure-client
        // unit test with no shared external state, so they run in parallel.
        exclude: [...configDefaults.exclude, ...CHAIN_TEST_FILES],
        // `npm run test:coverage` measures the source this selection runs. The
        // figure in coverage/coverage-summary.json is held to its floor in
        // coverage-floors.json by scripts/coverage-floor.mjs. Lines that only
        // the chain selection reaches are not counted here.
        coverage: {
            provider: "v8",
            include: ["src/**/*.ts"],
            exclude: ["src/**/*.d.ts"],
            reporter: ["text-summary", "json-summary"],
            reportsDirectory: "coverage",
        },
    },
});
