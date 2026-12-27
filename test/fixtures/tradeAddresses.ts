/**
 * Addresses the website's tests and the SDK's tests both name. It imports
 * nothing: a suite checksums one through its own viem where it needs to.
 */

/** Permit2, at the address it has on every chain. */
export const PERMIT2 = "0x000000000022D473030F116dDEE9F6B43aC78BA3" as const;

/** The order-fee read-back tests' made-up seller and founder, and the
 *  delegation enforcer their relayed calls name. */
export const FEE_SELLER = "0x00000000000000000000000000000000000005e1" as const;
export const FEE_FOUNDER = "0x00000000000000000000000000000000000000f0" as const;
export const FEE_ENFORCER = "0xbD7B277507723490Cd50b12EaaFe87C616be6880" as const;
