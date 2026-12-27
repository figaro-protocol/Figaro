/**
 * Addresses the website's tests and the SDK's tests both name. It imports no
 * package: a suite checksums one through its own viem where it needs to. A
 * value a `.mjs` suite names too is written in `trade-addresses.json`, which
 * that suite reads itself.
 */

import shared from "./trade-addresses.json";

/** Permit2, at the address it has on every chain. */
export const PERMIT2 = shared.permit2 as `0x${string}`;

/** The swap router the Sepolia swap coordinator names. */
export const SEPOLIA_SWAP_ROUTER = shared.sepoliaSwapRouter as `0x${string}`;

/** The order-fee read-back tests' made-up seller and founder, and the
 *  delegation enforcer their relayed calls name. */
export const FEE_SELLER = "0x00000000000000000000000000000000000005e1" as const;
export const FEE_FOUNDER = "0x00000000000000000000000000000000000000f0" as const;
export const FEE_ENFORCER = "0xbD7B277507723490Cd50b12EaaFe87C616be6880" as const;
