// Which network the browser suite reads and drives, read by
// `playwright.config.ts` and by the specs' helpers: Anvil (the default) or
// Sepolia (`E2E_CHAIN=sepolia`, the public rehearsal).

import { SEPOLIA_PUBLIC_RPC_URL } from '../../scripts/sepolia-rpc.mjs';

/** @type {'devnet' | 'sepolia'} */
export const E2E_CHAIN = process.env.E2E_CHAIN === 'sepolia' ? 'sepolia' : 'devnet';

/** The endpoint a Sepolia run reads through: `E2E_SEPOLIA_RPC_URL`, else the
 *  public one the site itself reads through — never the deploy key's
 *  `SEPOLIA_RPC_URL` (keyed, and rate-limited under a long run). */
export const E2E_SEPOLIA_RPC_URL = process.env.E2E_SEPOLIA_RPC_URL ?? SEPOLIA_PUBLIC_RPC_URL;
