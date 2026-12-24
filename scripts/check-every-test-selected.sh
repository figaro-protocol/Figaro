#!/usr/bin/env bash
# check-every-test-selected.sh — every Vitest and Playwright test file in sdk/ and frontend/
# is selected by a test run that some workflow starts.
#
# A test file that no run selects never runs, and nothing reports it. This check reads the
# selection from the real configuration, never from a list of names:
#
#   1. It reads every .github/workflows/*.yml and collects each test run a step starts: a
#      `playwright test …` or `vitest …` command, or an `npm test` / `npm run <script>` whose
#      script (read from that package's package.json, followed through `&&`) starts one. The
#      directory is the step's working-directory, the job's or the workflow's default, and any
#      `cd`, `--prefix` or `--workspace` on the way. Any workflow counts, whatever its trigger.
#   2. It asks the runner itself what each run selects: `npx playwright test --list <the run's
#      arguments>` and `npx vitest list --filesOnly <the run's arguments>`, in the run's
#      directory. Playwright includes the dependency projects a run pulls in.
#   3. It compares the union with the test files on disk: every tracked or unignored file under
#      sdk/ and frontend/ named *.test.* or *.spec.* (.js .jsx .ts .tsx .mjs .cjs .mts .cts).
#
# A file selected by no run fails the check, unless scripts/test-selection.allowlist names it
# with its reason on the same line (`<path> <reason>`). An allowlist line with no reason, or one
# whose file is selected or gone, also fails.
#
# Not read: Foundry and cargo compile every test in the tree, so a test there cannot fall out of
# a selection. The agent runtime (ecosystem-agents/runtime) runs `node --test` and is not read.
#
# Needs: Node, `npm ci` in sdk/ and frontend/, and the root's `npm ci` for the `yaml` package.
# Listing needs no browser. Each listing loads its runner's configuration, so the check takes
# about 40 seconds of processor time. The `test-selection` job of .github/workflows/guards-ci.yml
# runs it on every pull request and every push to main and develop, with no paths filter.
#
# Exit 0 when every file is selected or allowlisted, 1 otherwise or when a listing fails.


set -euo pipefail
cd "$(dirname "$0")/.."

exec node - scripts/test-selection.allowlist <<'NODE'
const fs = require('fs');
const path = require('path');
const { execFileSync, spawn } = require('child_process');
const { createRequire } = require('module');
const YAML = createRequire(path.join(process.cwd(), 'package.json'))('yaml');

const ROOT = process.cwd();
const ALLOW = process.argv[2];
const TAG = '[every-test-selected]';
const TEST_FILE = /\.(test|spec)\.[cm]?[jt]sx?$/;

// ── 1. The test runs the workflows start ────────────────────────────────────
const runs = new Map(); // key -> { kind, dir, args, from:Set }

function addRun(kind, dir, args, from) {
    const key = kind + '\t' + dir + '\t' + args.join(' ');
    if (!runs.has(key)) runs.set(key, { kind, dir, args, from: new Set() });
    runs.get(key).from.add(from);
}

function tokens(cmd) {
    return (cmd.match(/"[^"]*"|'[^']*'|\S+/g) || []).map((t) => t.replace(/^["']|["']$/g, ''));
}

function readScripts(dir) {
    const pj = path.join(ROOT, dir, 'package.json');
    if (!fs.existsSync(pj)) return {};
    return JSON.parse(fs.readFileSync(pj, 'utf8')).scripts || {};
}

// One shell text: comment lines dropped, continuations joined, split on newlines, `&&`, `||`, `;`.
// `cd` moves the directory for the commands after it in the same text.
function walk(text, dir, from, depth) {
    if (depth > 5) return;
    const lines = text.replace(/\\\n/g, ' ').split('\n').filter((l) => !/^\s*#/.test(l));
    let cur = dir;
    for (const line of lines) {
        for (const part of line.split(/&&|\|\||;/)) {
            let t = tokens(part.trim());
            while (t.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(t[0])) t.shift();
            if (!t.length) continue;
            if (t[0] === 'cd' && t[1]) { cur = path.normalize(path.join(cur, t[1])); continue; }
            if (t[0] === 'npx') t = t.slice(1);
            const pw = t.indexOf('playwright');
            if (pw === 0 && t[1] === 'test') { addRun('playwright', cur, t.slice(2), from); continue; }
            if (t[0] === 'vitest') { addRun('vitest', cur, t.slice(1), from); continue; }
            if (t[0] === 'npm') walkNpm(t.slice(1), cur, from, depth);
        }
    }
}

function walkNpm(t, dir, from, depth) {
    let pkg = dir, name = null, extra = [], i = 0;
    for (; i < t.length; i++) {
        const a = t[i];
        if (a === '--') { extra = t.slice(i + 1); break; }
        if (a === '--prefix' || a === '--workspace' || a === '-w') { pkg = path.normalize(path.join(dir, t[++i])); continue; }
        if (a.startsWith('--prefix=') || a.startsWith('--workspace=')) { pkg = path.normalize(path.join(dir, a.split('=')[1])); continue; }
        if (a.startsWith('-')) continue;
        if (name === null && (a === 'test' || a === 't')) { name = 'test'; continue; }
        if (name === null && (a === 'run' || a === 'run-script')) { name = ''; continue; }
        if (name === '') { name = a; continue; }
        if (name === null) return; // npm ci, npm install, npm audit …: no test run
    }
    if (!name) return;
    const script = readScripts(pkg)[name];
    if (!script) return;
    walk(script + (extra.length ? ' ' + extra.join(' ') : ''), pkg, from, depth + 1);
}

const WF_DIR = '.github/workflows';
for (const f of fs.readdirSync(WF_DIR).filter((x) => /\.ya?ml$/.test(x)).sort()) {
    const doc = YAML.parse(fs.readFileSync(path.join(WF_DIR, f), 'utf8')) || {};
    const wfDefault = doc.defaults?.run?.['working-directory'];
    for (const [jobId, job] of Object.entries(doc.jobs || {})) {
        const jobDefault = job?.defaults?.run?.['working-directory'];
        for (const step of job?.steps || []) {
            if (typeof step.run !== 'string') continue;
            const dir = path.normalize(step['working-directory'] || jobDefault || wfDefault || '.');
            walk(step.run, dir, `${f} job ${jobId}`, 0);
        }
    }
}

// ── 2. What each run selects, asked of the runner ───────────────────────────
// Arguments that change how a run executes but not what it selects are dropped.
function listArgs(run) {
    if (run.kind === 'playwright') {
        const a = run.args.filter((x) => !/^--(workers|reporter|headed|debug|ui|retries|trace|max-failures)(=|$)/.test(x));
        return ['playwright', 'test', '--list', ...a];
    }
    let a = run.args.slice();
    if (['run', 'watch', 'dev', 'related'].includes(a[0])) a = a.slice(1);
    a = a.filter((x) => !/^--(run|watch|coverage|ui|reporter|silent)(=|$)/.test(x));
    return ['vitest', 'list', '--filesOnly', ...a];
}

function listRun(run) {
    return new Promise((resolve) => {
        const cwd = path.join(ROOT, run.dir);
        const env = { ...process.env };
        delete env.CI;
        const p = spawn('npx', listArgs(run), { cwd, env });
        let out = '', err = '';
        p.stdout.on('data', (d) => (out += d));
        p.stderr.on('data', (d) => (err += d));
        p.on('close', (code) => resolve({ run, code, out, err }));
    });
}

/** Each test `playwright test --list` printed, as [project, spec file]: the one reading of that listing. */
function playwrightListed(out, dir) {
    const pairs = [];
    for (const line of out.split('\n')) {
        const m = line.match(/^\s*\[([^\]]+)\]\s+›\s+(.+?):\d+:\d+\s+›/);
        if (m) pairs.push([m[1], path.join(dir, 'tests/e2e', m[2])]);
    }
    return pairs;
}

function selectedBy(result) {
    const { run, out } = result;
    const files = new Set();
    if (run.kind === 'playwright') {
        for (const [, file] of playwrightListed(out, run.dir)) files.add(file);
    } else {
        for (const line of out.split('\n')) {
            const s = line.trim();
            if (!TEST_FILE.test(s)) continue;
            files.add(path.relative(ROOT, path.resolve(ROOT, run.dir, s)));
        }
    }
    return { files };
}

async function pool(items, size, fn) {
    const out = [];
    let i = 0;
    await Promise.all(Array.from({ length: size }, async () => {
        while (i < items.length) { const k = i++; out[k] = await fn(items[k]); }
    }));
    return out;
}

(async () => {
    let fail = 0;
    const list = [...runs.values()];
    const results = await pool(list, 2, listRun);

    const selected = new Set();
    for (const r of results) {
        const label = `${r.run.kind} in ${r.run.dir}: ${r.run.args.join(' ') || '(no arguments)'}`;
        if (r.code !== 0) {
            console.log(`${TAG} the listing of a workflow run failed (exit ${r.code}) — ${label}`);
            console.log((r.err || r.out).trim().split('\n').slice(-8).map((l) => '    ' + l).join('\n'));
            fail = 1;
            continue;
        }
        const { files } = selectedBy(r);
        if (files.size === 0) {
            console.log(`${TAG} a workflow run selects no file — ${label} (from ${[...r.run.from].join(', ')})`);
            fail = 1;
        }
        for (const f of files) selected.add(f);
    }

    // ── 3. The test files on disk ───────────────────────────────────────────
    const onDisk = execFileSync('git', ['ls-files', '-co', '--exclude-standard', '--', 'sdk', 'frontend'], { encoding: 'utf8' })
        .split('\n')
        .filter((f) => f && TEST_FILE.test(f) && !/(^|\/)(node_modules|dist|\.next[^/]*|out)\//.test(f) && fs.existsSync(f));

    // The allowlist: `<path> <reason>`, one per line; `#` starts a comment.
    const allowed = new Map();
    if (fs.existsSync(ALLOW)) {
        fs.readFileSync(ALLOW, 'utf8').split('\n').forEach((line, n) => {
            const s = line.trim();
            if (!s || s.startsWith('#')) return;
            const [p, ...rest] = s.split(/\s+/);
            if (!rest.join(' ').trim()) {
                console.log(`${TAG} ${ALLOW}:${n + 1} — ${p} has no reason on its line`);
                fail = 1;
            }
            allowed.set(p, n + 1);
        });
    }

    // Which Playwright projects match a file at all, for the reason of an unselected spec.
    let projectsOf = null;
    const unselected = onDisk.filter((f) => !selected.has(f) && !allowed.has(f));
    if (unselected.some((f) => f.startsWith('frontend/tests/e2e/'))) {
        const all = await listRun({ kind: 'playwright', dir: 'frontend', args: [] });
        projectsOf = new Map();
        for (const [project, f] of playwrightListed(all.out, 'frontend')) {
            if (!projectsOf.has(f)) projectsOf.set(f, new Set());
            projectsOf.get(f).add(project);
        }
    }

    for (const f of unselected) {
        let why;
        if (f.startsWith('frontend/tests/e2e/')) {
            const ps = projectsOf.get(f);
            why = ps ? `project ${[...ps].join(', ')} matches it, and no workflow run selects it there` : 'no Playwright project matches it';
        } else {
            why = 'no Vitest run of a workflow selects it';
        }
        console.log(`${TAG} ${f} — selected by no workflow run: ${why}`);
        fail = 1;
    }
    for (const [p, n] of allowed) {
        if (!onDisk.includes(p)) { console.log(`${TAG} ${ALLOW}:${n} — ${p} is no test file on disk`); fail = 1; }
        else if (selected.has(p)) { console.log(`${TAG} ${ALLOW}:${n} — ${p} is selected by a workflow run; remove its line`); fail = 1; }
    }

    if (fail) {
        console.log(`${TAG} FAILED — select the file in a workflow run, delete it, or name it in ${ALLOW} with its reason`);
        process.exit(1);
    }
    console.log(`${TAG} clean — ${onDisk.length} test files, each selected by one of ${list.length} workflow runs or allowlisted (${allowed.size})`);
})().catch((e) => { console.log(`${TAG} ${e.stack || e}`); process.exit(1); });
NODE
