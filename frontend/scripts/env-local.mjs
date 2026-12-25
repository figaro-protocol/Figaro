// frontend/.env.local, read as the scripts read it: `KEY=value` lines to a
// flat map. The one parser for the seeding scripts and the devnet preflight.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** Where the local deployment writes the site's environment. */
export const ENV_LOCAL_PATH = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../.env.local');

/** The file's `KEY=value` lines as a flat key→value map, split at the first
 *  `=`; blank lines and `#` lines are skipped. A file that does not exist is
 *  an empty map: a caller that needs the file checks for it first. */
export function readEnvLocal(envPath = ENV_LOCAL_PATH) {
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
