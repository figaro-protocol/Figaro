#!/usr/bin/env node
// check-export-no-personal-info.mjs — NOTHING THE SITE SHIPS CARRIES PERSONAL INFORMATION.
//
// Frontend invariant S-0: no email, name or other personal identifier leaves the project in
// the bundle, in any token inside it, or in a document it publishes. Run over the export
// before every upload (the site's build script), in the frontend CI after its build
// (.github/workflows/frontend-ci.yml), and over the documents the repository pins
// (clauses/, agreements/, process-designs/, members/).
//
// What it reads, in every text file under the given directories and in the text layer of
// every PDF (read with pypdf, scripts/pdf-text.mjs; a PDF it cannot read fails the check):
//   - every email-shaped string in the plain text;
//   - every JWT-shaped string, decoded (header and payload), for an email-shaped value or a
//     personal field name anywhere in its JSON;
//   - the maintainer's private token list, when present.
//
// Usage: node scripts/check-export-no-personal-info.mjs <dir>...   (exit 0 clean, 1 on a hit)
//        node scripts/check-export-no-personal-info.mjs --self-test

import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, extname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pdfPages } from './pdf-text.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const TEXT_EXT = new Set(['.html', '.js', '.mjs', '.json', '.txt', '.xml', '.css', '.map', '.md', '.svg', '.webmanifest', '']);
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;
const JWT = /eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*/g;
const PERSONAL_KEYS = /^(email|e-?mail|mail|name|firstname|lastname|first_name|last_name|given_name|family_name|phone|phone_number|address|userinformation|username|user_name|preferred_username)$/i;

function personalTokens() {
    // FIGARO_PERSONAL_IDENTITY_TOKENS, when set, names a list of names kept out of the repository, one per
    // line, a path from the checkout root or absolute; unset, only the patterns above are read.
    const named = process.env.FIGARO_PERSONAL_IDENTITY_TOKENS;
    if (!named) return [];
    const p = resolve(ROOT, named);
    if (!existsSync(p)) throw new Error(`FIGARO_PERSONAL_IDENTITY_TOKENS names ${p}, which does not exist`);
    return readFileSync(p, 'utf8').split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#')).map((l) => l.toLowerCase());
}

function decodeSegment(seg) {
    try {
        return JSON.parse(Buffer.from(seg, 'base64url').toString('utf8'));
    } catch {
        return null;
    }
}

// Every personal finding inside a decoded JSON value: a personal field name, or an
// email-shaped string at any depth.
function personalInJson(value, path = '') {
    const out = [];
    if (typeof value === 'string') {
        if (value.match(EMAIL)) out.push(`${path || 'value'}: an email`);
    } else if (Array.isArray(value)) {
        value.forEach((v, i) => out.push(...personalInJson(v, `${path}[${i}]`)));
    } else if (value && typeof value === 'object') {
        for (const [k, v] of Object.entries(value)) {
            const at = path ? `${path}.${k}` : k;
            if (PERSONAL_KEYS.test(k)) out.push(`${at}: a personal field`);
            out.push(...personalInJson(v, at));
        }
    }
    return out;
}

// A private-list token stands legitimately in a citation of a published work, the same places
// the tree's personal-identity guard allows: an author-year citation
// ("X and Token 2023", "Token 2023"), a bibliography entry ("A. Token. 2023.") or another
// author's given name after a surname ("Surname, Token,").
const YEAR = '(?:19|20)\\d{2}';
function isCitation(text, at, len) {
    const before = text.slice(Math.max(0, at - 40), at);
    const after = text.slice(at + len, at + len + 12);
    return (
        new RegExp(`^,?\\s+${YEAR}\\b`).test(after) ||
        new RegExp(`^\\.\\s+${YEAR}\\.`).test(after) ||
        (/[A-Z][a-z]+,\s+$/.test(before) && /^,/.test(after))
    );
}

// The two founding papers are served as written, and their title pages name their authors:
// attribution of a published work, not a disclosure. For these export paths (relative to the
// scanned directory, exact file name) the private-token check alone is skipped; the email and
// token-in-JWT checks still run.
const FOUNDING_PAPERS = new Set([
    'papers/figaro-2022-proof-of-delivery.pdf',
    'papers/figaro-2023-compositional-market-design.pdf',
]);

// The findings in one text.
export function scanText(text, { tokens = [] } = {}) {
    const findings = [];
    for (const m of text.matchAll(EMAIL)) findings.push(`an email in the text (${m[0].length} characters)`);
    for (const m of text.matchAll(JWT)) {
        const [h, p] = m[0].split('.');
        const inside = [...personalInJson(decodeSegment(h) ?? {}, 'header'), ...personalInJson(decodeSegment(p) ?? {}, 'payload')];
        if (inside.length === 0) continue;
        findings.push(`a token carrying ${inside.join(', ')}`);
    }
    const lower = text.toLowerCase();
    for (const t of tokens) {
        for (let i = lower.indexOf(t); i !== -1; i = lower.indexOf(t, i + t.length)) {
            if (!isCitation(text, i, t.length)) {
                findings.push('a token from the private personal-identity list');
                break;
            }
        }
    }
    return findings;
}

function* walk(dir) {
    for (const name of readdirSync(dir)) {
        const p = join(dir, name);
        const st = statSync(p);
        if (st.isDirectory()) yield* walk(p);
        else if (TEXT_EXT.has(extname(name).toLowerCase()) || extname(name).toLowerCase() === '.pdf') yield p;
    }
}

// Every finding under `dir`, as `<file>: <finding>` lines.
function scanDir(dir, tokens) {
    const files = [...walk(dir)];
    const pdfs = pdfPages(files.filter((f) => extname(f).toLowerCase() === '.pdf'));
    const out = [];
    for (const file of files) {
        const text = pdfs[file] ? pdfs[file].join('\n') : readFileSync(file, 'utf8');
        const founding = FOUNDING_PAPERS.has(relative(dir, file).split(sep).join('/'));
        for (const f of scanText(text, { tokens: founding ? [] : tokens })) out.push(`${file}: ${f}`);
    }
    return out;
}

// A one-page PDF whose text layer is `text`, with a correct cross-reference table.
function minimalPdf(text) {
    const content = `BT /F1 12 Tf 72 720 Td (${text}) Tj ET`;
    const objects = [
        '<< /Type /Catalog /Pages 2 0 R >>',
        '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
        '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
        `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
        '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    ];
    let pdf = '%PDF-1.4\n';
    const offsets = objects.map((o, i) => {
        const at = pdf.length;
        pdf += `${i + 1} 0 obj\n${o}\nendobj\n`;
        return at;
    });
    const xref = pdf.length;
    pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
    pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
    return pdf;
}

function selfTest() {
    const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
    const jwt = (payload) => `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64(payload)}.c2lnbmF0dXJlLXBhcnQ`;
    const personalKey = jwt({ userInformation: { id: 'x', email: 'someone@example.org' }, exp: 1 });
    const cleanKey = jwt({ scopedKeyKey: 'k', exp: 1 });
    const cases = [
        ['fires: an email in the text', 'contact someone@example.org now', {}, true],
        ['fires: a token whose payload carries an email', `let e="${personalKey}"`, {}, true],
        ['fires: a token with a personal field name', `x=${jwt({ name: 'Ann' })}`, {}, true],
        ['fires: a private-list token', 'by Jane Example', { tokens: ['jane example'] }, true],
        ['quiet: a token without personal fields', `let e="${cleanKey}"`, {}, false],
        ['fires: a byline', 'written by Jane Example for the site', { tokens: ['example'] }, true],
        ['quiet: an address-free text', 'the wallet 0xabc signs', {}, false],
        ['quiet: an author-year citation', '(Genovese and Example 2023)', { tokens: ['example'] }, false],
        ['quiet: a bibliography entry', 'Genovese, F. R., and J. Example. 2023. “Title.”', { tokens: ['example'] }, false],
        ['quiet: another author with the given name', 'Acquisti, Jane, Curtis Taylor, and Liad Wagman. 2016.', { tokens: ['jane'] }, false],
    ];
    let failed = 0;
    for (const [label, text, opts, fires] of cases) {
        const got = scanText(text, opts).length > 0;
        if (got !== fires) {
            failed++;
            console.log(`  FAIL ${label}`);
        } else console.log(`  ok   ${label}`);
    }
    // A published PDF is read through its text layer: an email in it fires,
    // and a PDF without one is quiet.
    const dir = mkdtempSync(join(tmpdir(), 'personal-info-'));
    const pdfCases = [
        ['fires: an email in a PDF', 'contact someone@example.org now', true],
        ['quiet: a PDF without personal information', 'the wallet signs', false],
    ];
    for (const [label, text, fires] of pdfCases) {
        writeFileSync(join(dir, 'paper.pdf'), minimalPdf(text));
        const got = scanDir(dir, []).length > 0;
        if (got !== fires) {
            failed++;
            console.log(`  FAIL ${label}`);
        } else console.log(`  ok   ${label}`);
    }
    // The two founding papers skip the private-token check only.
    mkdirSync(join(dir, 'papers'));
    const foundingCases = [
        ['quiet: a private token in a founding paper', 'by Jane Example', 'papers/figaro-2022-proof-of-delivery.pdf', false],
        ['fires: a private token in another PDF name', 'by Jane Example', 'papers/other-paper.pdf', true],
        ['fires: an email in a founding paper', 'contact someone@example.org now', 'papers/figaro-2023-compositional-market-design.pdf', true],
    ];
    for (const [label, text, rel, fires] of foundingCases) {
        writeFileSync(join(dir, rel), minimalPdf(text));
        const got = scanDir(dir, ['jane example']).length > 0;
        rmSync(join(dir, rel));
        if (got !== fires) {
            failed++;
            console.log(`  FAIL ${label}`);
        } else console.log(`  ok   ${label}`);
    }
    rmSync(dir, { recursive: true, force: true });
    const total = cases.length + pdfCases.length + foundingCases.length;
    console.log(failed ? `[personal-info] self-test: ${failed} case(s) failed` : `[personal-info] self-test: ${total} cases pass`);
    return failed ? 1 : 0;
}

function main(args) {
    if (args[0] === '--self-test') return selfTest();
    if (args.length === 0) {
        console.error('usage: check-export-no-personal-info.mjs <dir>... | --self-test');
        return 2;
    }
    const tokens = personalTokens();
    let hits = 0;
    for (const dir of args) {
        if (!existsSync(dir)) {
            console.log(`[personal-info] ${dir}: missing`);
            hits++;
            continue;
        }
        for (const f of scanDir(dir, tokens)) {
            hits++;
            console.log(`[personal-info] ${f}`);
        }
    }
    if (hits) {
        console.log(`[personal-info] ${hits} finding(s): nothing that leaves the project may carry personal information`);
        return 1;
    }
    console.log(`[personal-info] clean: ${args.join(', ')}`);
    return 0;
}

process.exit(main(process.argv.slice(2)));
