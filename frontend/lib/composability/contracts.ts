/**
 * lib/composability/contracts.ts — addresses for the contracts the frontend
 * COMPOSES with: the swap-and-commit coordinator and the swap venue's
 * quoter. The payout-routing contract is not here: the seller names it in
 * its own browser (`payoutRoutingSetting.ts`). Permit2 and the swap router are not here: the
 * coordinator states both, and `readSwapFundingContracts`
 * (`lib/composability/swapFunding.ts`) reads them from it.
 *
 * Not core. `lib/composability/` may import from `lib/core/` (e.g. event-cache
 * primitives); `lib/core/` must NEVER import from here.
 *
 * Addresses come from the page's deployment record (`lib/shared/chains.ts`,
 * `pageRecord`) — an address is not
 * prior knowledge the way an ABI is. STEP-2 TARGET: a composed contract's
 * address + ABI come from its registered clause/assembly spec at runtime, so
 * the terminal needs none of this bundled.
 */
import { isValidAddress } from "@/lib/shared/evm";
import { pageRecord } from "@/lib/shared/chains";

const record = pageRecord();
const addressOf = (value: string | undefined) => (value || "") as `0x${string}`;

const COMPOSITION_CONTRACTS = {
    witnessSwapAndCommitCoordinator: addressOf(record?.witnessSwapAndCommitCoordinator),
    swapQuoter: addressOf(record?.swapQuoter),
};

function resolveAddress(addr: `0x${string}`): `0x${string}` | null {
    return isValidAddress(addr) ? addr : null;
}

/** The swap-and-commit executor (WitnessSwapAndCommitCoordinator). Returns
 *  null when unset or malformed: null = the swap-funded checkout path is
 *  unavailable, never a bad address handed to a call. */
export function getWitnessSwapAndCommitCoordinator(): `0x${string}` | null {
    return resolveAddress(COMPOSITION_CONTRACTS.witnessSwapAndCommitCoordinator);
}

/** The venue's quoter (Uniswap QuoterV2) — needed only by the Uniswap v3
 *  venue; the devnet mock quotes from its own rate. Resolved-empty = unset. */
export function getSwapQuoter(): `0x${string}` | null {
    return resolveAddress(COMPOSITION_CONTRACTS.swapQuoter);
}
