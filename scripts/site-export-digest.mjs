#!/usr/bin/env node
// site-export-digest.mjs — the content fingerprint of the site export, file by file.
//
// What it is for: two builds of one commit are the same site only when every file is
// byte-equal. `list` writes one line per file, `<sha256>  <path>`, sorted by path, and
// ends with a `tree <sha256>` line over those lines. `compare` reads two lists and names
// each file that differs. `.github/workflows/site-export.yml` builds the export on two
// runners and compares; a reader rebuilds it by `docs/LOCAL_DEV.md` § "Public site
// export" and compares its own list with the one the run keeps.
//
// This is not an IPFS content address. It needs no IPFS tool, so a reader without one
// can check it. The upload and the pin are the maintainer's and are not done here.
//
// Usage: node scripts/site-export-digest.mjs list <dir> [<out-file>]
//        node scripts/site-export-digest.mjs compare <list-a> <list-b>   (exit 0 equal, 1 differ)
//        node scripts/site-export-digest.mjs --self-test

import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';

const sha = (buf) => createHash('sha256').update(buf).digest('hex');

function files(dir, base = dir, out = []) {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
        const p = join(dir, e.name);
        if (e.isDirectory()) files(p, base, out);
        else if (e.isFile()) out.push(relative(base, p).split(sep).join('/'));
    }
    return out;
}

export function listOf(dir) {
    const lines = files(dir)
        .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
        .map((f) => `${sha(readFileSync(join(dir, f)))}  ${f}`);
    return [...lines, `tree ${sha(lines.join('\n'))}`].join('\n') + '\n';
}

export function compareLists(a, b) {
    const parse = (t) => new Map(t.split('\n').filter((l) => l && !l.startsWith('tree ')).map((l) => [l.slice(66), l.slice(0, 64)]));
    const ma = parse(a);
    const mb = parse(b);
    const out = [];
    for (const [f, h] of ma) {
        if (!mb.has(f)) out.push(`only in the first: ${f}`);
        else if (mb.get(f) !== h) out.push(`differs: ${f}`);
    }
    for (const f of mb.keys()) if (!ma.has(f)) out.push(`only in the second: ${f}`);
    return out;
}

function selfTest() {
    const d = mkdtempSync(join(tmpdir(), 'site-digest-'));
    try {
        mkdirSync(join(d, 'a', 'x'), { recursive: true });
        writeFileSync(join(d, 'a', 'index.html'), 'one');
        writeFileSync(join(d, 'a', 'x', 'f.js'), 'two');
        const first = listOf(join(d, 'a'));
        if (first !== listOf(join(d, 'a'))) throw new Error('the list is not stable');
        if (compareLists(first, first).length) throw new Error('equal lists reported as different');
        writeFileSync(join(d, 'a', 'x', 'f.js'), 'twp');
        const diff = compareLists(first, listOf(join(d, 'a')));
        if (diff.join() !== 'differs: x/f.js') throw new Error(`a changed byte not named: ${diff.join()}`);
        writeFileSync(join(d, 'a', 'new.txt'), 'n');
        if (!compareLists(first, listOf(join(d, 'a'))).includes('only in the second: new.txt')) throw new Error('an added file not named');
        if (first.split('\n').at(-2).slice(0, 5) !== 'tree ') throw new Error('no tree line');
        console.log('site-export-digest self-test: ok');
    } finally {
        rmSync(d, { recursive: true, force: true });
    }
}

const [cmd, a, b] = process.argv.slice(2);
if (cmd === '--self-test') selfTest();
else if (cmd === 'list' && a) {
    const text = listOf(a);
    if (b) writeFileSync(b, text);
    else process.stdout.write(text);
} else if (cmd === 'compare' && a && b) {
    const diff = compareLists(readFileSync(a, 'utf8'), readFileSync(b, 'utf8'));
    for (const l of diff) console.log(l);
    if (diff.length) {
        console.error(`${diff.length} file(s) differ`);
        process.exit(1);
    }
    console.log('the two exports are byte-equal');
} else {
    console.error('usage: site-export-digest.mjs list <dir> [out] | compare <a> <b> | --self-test');
    process.exit(2);
}
