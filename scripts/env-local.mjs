// frontend/.env.local, read as the scripts read it: `KEY=value` lines to a
// flat map (`env-lines.mjs`), for the seeding scripts, the devnet preflight and
// the SDK's devnet proofs.

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readEnvLines } from './env-lines.mjs';

/** Where the local deployment writes the site's environment. */
export const ENV_LOCAL_PATH = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../frontend/.env.local');

/** `readEnvLines` of the site's `.env.local`. */
export function readEnvLocal(envPath = ENV_LOCAL_PATH) {
    return readEnvLines(envPath);
}

/** The settings a seeding script reads: each from the environment, then from
 *  `.env.local`, then, for the local storage node's address, the default.
 *  @param {Record<string, string | undefined>} [environment]
 *  @param {string} [envPath]
 *  @returns {Record<string, string | undefined>} */
export function readSeedSettings(environment = process.env, envPath = ENV_LOCAL_PATH) {
    return {
        NEXT_PUBLIC_IPFS_API_URL: 'http://127.0.0.1:5001',
        ...readEnvLocal(envPath),
        ...environment,
    };
}
