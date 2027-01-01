/**
 * The interface of the swap coordinator, a product beside the Core, written by
 * hand. `sdk/tests/abiParity.test.ts` compares it with the compiled ABI in
 * `abi/`.
 */

import { parseAbi } from "viem";
import { COMMITMENT_TUPLE } from "../abis.js";

// ── WitnessSwapAndCommitCoordinator ABI ─────────────────────────────────────
//
// Off-protocol executor: fund a FigaroCore bond from a swapped input token,
// with the swap route bound into the party's Permit2 witness signature. The
// coordinator funds the party in-place (FigaroCore pulls the bond from
// `c.buyer`/`c.seller`, never `msg.sender`), so the commitment stays
// bilaterally signed and the coordinator is never a counterparty.

/** The coordinator's per-leg `SwapFunding` struct as an ABI tuple string.
 *  `enabled = false` skips the leg (the party self-funds the bond token). */
export const SWAP_FUNDING_TUPLE =
    "(bool enabled, address inputToken, uint256 maxInput, uint256 permitNonce, uint256 permitDeadline, bytes permitSignature, bytes swapData)";

export const WITNESS_SWAP_AND_COMMIT_COORDINATOR_ABI = parseAbi([
    "function figaroCore() view returns (address)",
    "function permit2() view returns (address)",
    "function router() view returns (address)",
    // Recomputes the Permit2 witness a party must sign for a leg — binds
    // {router, inputToken, maxInput, keccak256(swapData), commitmentHash, role}
    // so the signature covers the exact swap route, the one commitment the
    // leg funds and the party's place in it (0 buyer, 1 seller).
    "function swapWitness(address inputToken, uint256 maxInput, bytes swapData, bytes32 commitmentHash, uint8 role) view returns (bytes32)",
    `function swapAndCommit(${COMMITMENT_TUPLE} c, bytes buyerSig, bytes sellerSig, ${SWAP_FUNDING_TUPLE} buyerFunding, ${SWAP_FUNDING_TUPLE} sellerFunding) external returns (bytes32 processId, bytes32 orderHash)`,
    "error NothingToFund()",
    "error SwapCallFailed()",
    "error OutputBelowBond(uint256 received, uint256 required)",
    // The guard against a call back into the swap, and the token library's
    // refusal of a transfer or an approval a token did not make.
    "error ReentrancyGuardReentrantCall()",
    "error SafeERC20FailedOperation(address token)",
]);
