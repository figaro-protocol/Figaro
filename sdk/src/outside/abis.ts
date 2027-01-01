/**
 * The interfaces of outside contracts, as Figaro's readers speak to them: a
 * standard token and the proof gateway. Neither is a Figaro contract, so
 * `abi/` holds neither.
 */

import { parseAbi } from "viem";

// ── ERC-20 ABI (standard + EIP-2612 permit + the Transfer event) ──────────
// `transfer` and `transferFrom` are the two calls the Core moves tokens with.
// The SDK simulates them (`../tokenReport.ts`) and sends neither.

export const ERC20_ABI = parseAbi([
    "function balanceOf(address account) view returns (uint256)",
    "function approve(address spender, uint256 amount) external returns (bool)",
    "function transfer(address to, uint256 amount) external returns (bool)",
    "function transferFrom(address from, address to, uint256 amount) external returns (bool)",
    "function allowance(address owner, address spender) view returns (uint256)",
    "function name() view returns (string)",
    "function symbol() view returns (string)",
    "function decimals() view returns (uint8)",
    "function nonces(address owner) view returns (uint256)",
    "function DOMAIN_SEPARATOR() view returns (bytes32)",
    "function permit(address owner, address spender, uint256 value, uint256 deadline, uint8 v, bytes32 r, bytes32 s) external",
    "event Transfer(address indexed from, address indexed to, uint256 value)",
]);

// ── The proof gateway (an outside contract: SP1's verifier gateway) ─────────

/** The one getter Figaro's readers call: the verifier a proof selector leads
 *  to, and whether its owner froze it. */
export const PROOF_GATEWAY_ABI = parseAbi(["function routes(bytes4) view returns (address verifier, bool frozen)"]);
