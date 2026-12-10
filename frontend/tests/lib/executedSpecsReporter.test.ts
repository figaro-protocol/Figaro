/**
 * A test of test support, not of app code: the Playwright reporter
 * (`tests/support/executedSpecsReporter.ts`) that writes which spec files a
 * run executed. Its hooks are fed fake test cases and results, and the file it
 * writes is read back.
 */
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FullConfig, Suite, TestCase, TestResult } from '@playwright/test/reporter';
import ExecutedSpecsReporter, { EXECUTED_SPECS_ENV } from '../support/executedSpecsReporter';

const ROOT = '/repo/frontend';
const config = { configFile: `${ROOT}/playwright.config.ts` } as unknown as FullConfig;
const suite = {} as unknown as Suite;

function testCase(project: string, file: string): TestCase {
    return {
        parent: { project: () => ({ name: project }) },
        location: { file: `${ROOT}/${file}`, line: 1, column: 1 },
    } as unknown as TestCase;
}

const result = (status: TestResult['status']) => ({ status }) as unknown as TestResult;

let dir: string;
beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'executed-specs-'));
});
afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
    vi.unstubAllEnvs();
});

describe('the executed-specs reporter', () => {
    it('counts each test once by its last result, per project and file, and lists only files where a test ran', () => {
        const out = join(dir, 'executed.json');
        const reporter = new ExecutedSpecsReporter({ outputFile: out });
        reporter.onBegin(config, suite);

        const flaky = testCase('devnet', 'tests/e2e/a.devnet.spec.ts');
        reporter.onTestEnd(flaky, result('failed'));
        reporter.onTestEnd(flaky, result('passed'));
        reporter.onTestEnd(testCase('devnet', 'tests/e2e/a.devnet.spec.ts'), result('skipped'));
        reporter.onTestEnd(testCase('devnet', 'tests/e2e/a.devnet.spec.ts'), result('timedOut'));
        reporter.onTestEnd(testCase('devnet', 'tests/e2e/b.devnet.spec.ts'), result('skipped'));
        reporter.onTestEnd(testCase('devnet-relay', 'tests/e2e/c.devnet.spec.ts'), result('interrupted'));
        reporter.onTestEnd(testCase('stranger', 'tests/e2e/d.spec.ts'), result('skipped'));
        reporter.onEnd({ status: 'failed', startTime: new Date(), duration: 1 });

        expect(JSON.parse(readFileSync(out, 'utf8'))).toEqual({
            status: 'failed',
            projects: {
                devnet: { 'tests/e2e/a.devnet.spec.ts': { passed: 1, failed: 1, skipped: 1 } },
                'devnet-relay': { 'tests/e2e/c.devnet.spec.ts': { passed: 0, failed: 1, skipped: 0 } },
            },
        });
    });

    it('takes its path from the environment variable, relative to the config directory', () => {
        vi.stubEnv(EXECUTED_SPECS_ENV, join(dir, 'nested', 'from-env.json'));
        const reporter = new ExecutedSpecsReporter();
        reporter.onBegin(config, suite);
        reporter.onTestEnd(testCase('devnet', 'tests/e2e/a.devnet.spec.ts'), result('passed'));
        reporter.onEnd({ status: 'passed', startTime: new Date(), duration: 1 });

        const written = JSON.parse(readFileSync(join(dir, 'nested', 'from-env.json'), 'utf8'));
        expect(written.projects.devnet).toEqual({ 'tests/e2e/a.devnet.spec.ts': { passed: 1, failed: 0, skipped: 0 } });
    });

    it('writes nothing when no path is set, and prints nothing to the terminal', () => {
        vi.stubEnv(EXECUTED_SPECS_ENV, '');
        const reporter = new ExecutedSpecsReporter();
        reporter.onBegin({ configFile: join(dir, 'playwright.config.ts') } as unknown as FullConfig, suite);
        reporter.onTestEnd(testCase('devnet', 'tests/e2e/a.devnet.spec.ts'), result('passed'));
        reporter.onEnd({ status: 'passed', startTime: new Date(), duration: 1 });

        expect(reporter.printsToStdio()).toBe(false);
        expect(existsSync(join(dir, 'executed.json'))).toBe(false);
        expect(readdirSync(dir)).toEqual([]);
    });
});

