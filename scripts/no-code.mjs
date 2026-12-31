// Whether an address holds no code, from what viem's getCode answered: viem
// gives undefined for no code, and a node's own answer is "0x". The shell
// scripts ask with holds_code (scripts/deploy-common.sh).

/** `code`, a getCode answer, is that of an address with no code. */
export const noCode = (code) => !code || code === "0x";
