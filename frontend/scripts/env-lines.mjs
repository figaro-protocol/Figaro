// An env file's `KEY=value` lines as a flat map, and a comma-separated value's
// entries. No `import.meta` here, so a
// Playwright helper can load it as well as Node (`env-local.mjs`).

import fs from 'node:fs';

/** The file's `KEY=value` lines as a flat key→value map, split at the first
 *  `=`; blank lines and `#` lines are skipped. A file that does not exist is
 *  an empty map: a caller that needs the file checks for it first.
 *  @param {string} envPath
 *  @returns {Record<string, string>} */
export function readEnvLines(envPath) {
    /** @type {Record<string, string>} */
    const out = {};
    if (!fs.existsSync(envPath)) return out;
    for (const line of fs.readFileSync(envPath, 'utf8').split('\n')) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('#')) continue;
        const eq = trimmed.indexOf('=');
        if (eq === -1) continue;
        out[trimmed.slice(0, eq).trim()] = trimmed.slice(eq + 1).trim();
    }
    return out;
}

/** The entries of a comma-separated setting, trimmed; none when it is unset. */
export function commaList(value) {
    return (value ?? '').split(',').map((entry) => entry.trim()).filter(Boolean);
}
