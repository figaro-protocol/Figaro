import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import path from 'path';

/**
 * AUDIT FIX CB-3: Component Testing with Vitest
 * Unit tests for React components
 */

export default defineConfig({
    plugins: [react()],
    test: {
        // The default limit of 5 seconds is too short for a loaded machine: under a
        // coverage run beside another job, unrelated tests time out one at a time.
        testTimeout: 20_000,
        globals: true,
        environment: 'jsdom',
        setupFiles: ['./tests/setup.ts'],
        exclude: [
            '**/node_modules/**',
            '**/dist/**',
            '**/e2e/**', // E2E tests run with Playwright
            '**/playwright/**', // Playwright browser tests
            '**/.{idea,git,cache,output,temp}/**',
            // Exclude Solidity, lib, and contract test files
            '../lib/**',
            '../src/**',
            '../prover/**',
            '../test/**',
            '../corpus/**',
            '../crytic-export/**',
            '../formal/**',
            '../broadcast/**',
            '../cache/**',
            '../coverage/**',
            '../scripts/**',
            '../script/**',
            '../states/**',
            // Exclude any .sol, .t.sol, .vy, .yul, .sh, .md, .tla, .cfg, .json, .yaml, .yml, .toml, .lock, .bak, .old, .test.js, .test.cjs, .test.mjs outside frontend
            '../**/*.sol',
            '../**/*.t.sol',
            '../**/*.vy',
            '../**/*.yul',
            '../**/*.sh',
            '../**/*.md',
            '../**/*.tla',
            '../**/*.cfg',
            '../**/*.json',
            '../**/*.yaml',
            '../**/*.yml',
            '../**/*.toml',
            '../**/*.lock',
            '../**/*.bak',
            '../**/*.old',
            '../**/*.test.js',
            '../**/*.test.cjs',
            '../**/*.test.mjs',
        ],
        coverage: {
            provider: 'v8',
            // json-summary writes coverage/coverage-summary.json, which
            // scripts/coverage-floor.mjs holds to the floor in coverage-floors.json.
            reporter: ['text', 'json', 'json-summary', 'html'],
            // The figure counts the site's source and all of it: every .ts and
            // .tsx file under the four folders a page is built from, whether a
            // test loads it or not. With `include` set, the v8 provider counts a
            // file no test loads at 0; without it, such a file is not counted at
            // all. Left out: the build scripts under scripts/, which are not
            // site source, and types/, which holds declarations only. No source
            // file is excluded to raise the figure.
            include: [
                'app/**/*.{ts,tsx}',
                'components/**/*.{ts,tsx}',
                'lib/**/*.{ts,tsx}',
                'hooks/**/*.{ts,tsx}',
            ],
            exclude: [
                'node_modules/',
                'tests/',
                '**/*.config.*',
                '**/*.d.ts',
            ],
        },
    },
    resolve: {
        alias: {
            '@': path.resolve(__dirname, './'),
        },
    },
});
