// frontend/.env.local, read as the scripts read it: `KEY=value` lines to a
// flat map (`env-lines.mjs`), for the seeding scripts and the devnet preflight.

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readEnvLines } from './env-lines.mjs';

/** Where the local deployment writes the site's environment. */
export const ENV_LOCAL_PATH = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../.env.local');

/** `readEnvLines` of the site's `.env.local`. */
export function readEnvLocal(envPath = ENV_LOCAL_PATH) {
    return readEnvLines(envPath);
}
