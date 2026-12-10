/**
 * A Playwright reporter that writes which spec files a run executed, so a step
 * after the run (the pull-request step among them) can tell which
 * `*.devnet.spec.ts` files ran without parsing the html report.
 *
 * It writes one JSON file to the path in `FIGARO_EXECUTED_SPECS_FILE` (or the
 * `outputFile` option), and nothing when neither is set. The file holds, per
 * project, each spec file with at least one test that ran, with the count of
 * its tests that passed, failed and were skipped:
 *
 *   { "status": "passed",
 *     "projects": { "devnet": { "tests/e2e/a.devnet.spec.ts": { "passed": 2, "failed": 0, "skipped": 1 } } } }
 *
 * A test counts once, by its last result: a test that failed and then passed
 * on a retry counts as passed. A test that timed out or was interrupted counts
 * as failed. A test that never started (a run stopped early) has no result and
 * counts nowhere. A file whose every test was skipped did not run and is not
 * listed. Paths are relative to the directory of the Playwright config.
 *
 * It prints nothing, and says so (`printsToStdio`), so Playwright's choice of a
 * terminal reporter is the same with it as without it.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import type { FullConfig, FullResult, Reporter, Suite, TestCase, TestResult } from '@playwright/test/reporter';

export const EXECUTED_SPECS_ENV = 'FIGARO_EXECUTED_SPECS_FILE';

export interface SpecCounts {
    passed: number;
    failed: number;
    skipped: number;
}

export interface ExecutedSpecs {
    status: FullResult['status'];
    projects: Record<string, Record<string, SpecCounts>>;
}

type Outcome = keyof SpecCounts;

function outcomeOf(status: TestResult['status']): Outcome {
    if (status === 'passed') return 'passed';
    if (status === 'skipped') return 'skipped';
    return 'failed';
}

export default class ExecutedSpecsReporter implements Reporter {
    private readonly outputFile: string | undefined;
    private baseDir = process.cwd();
    /** The last result of each test, by the test case. */
    private readonly last = new Map<TestCase, Outcome>();

    constructor(options: { outputFile?: string } = {}) {
        this.outputFile = options.outputFile || process.env[EXECUTED_SPECS_ENV] || undefined;
    }

    printsToStdio(): boolean {
        return false;
    }

    onBegin(config: FullConfig, _suite: Suite): void {
        if (config.configFile) this.baseDir = dirname(config.configFile);
    }

    onTestEnd(test: TestCase, result: TestResult): void {
        this.last.set(test, outcomeOf(result.status));
    }

    /** The JSON the reporter writes, from the results seen so far. */
    executed(status: FullResult['status']): ExecutedSpecs {
        const byProject = new Map<string, Map<string, SpecCounts>>();
        for (const [test, outcome] of this.last) {
            const project = test.parent.project()?.name ?? '';
            const file = relative(this.baseDir, test.location.file).split('\\').join('/');
            const files = byProject.get(project) ?? new Map<string, SpecCounts>();
            const counts = files.get(file) ?? { passed: 0, failed: 0, skipped: 0 };
            counts[outcome] += 1;
            files.set(file, counts);
            byProject.set(project, files);
        }
        const projects: ExecutedSpecs['projects'] = {};
        for (const project of [...byProject.keys()].sort()) {
            const files = byProject.get(project)!;
            const ran = [...files.keys()].filter((f) => files.get(f)!.passed + files.get(f)!.failed > 0).sort();
            if (ran.length === 0) continue;
            projects[project] = Object.fromEntries(ran.map((f) => [f, files.get(f)!]));
        }
        return { status, projects };
    }

    onEnd(result: FullResult): void {
        if (!this.outputFile) return;
        const out = resolve(this.baseDir, this.outputFile);
        mkdirSync(dirname(out), { recursive: true });
        writeFileSync(out, JSON.stringify(this.executed(result.status), null, 2) + '\n');
    }
}
