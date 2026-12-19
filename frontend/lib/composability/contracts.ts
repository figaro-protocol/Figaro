/**
 * lib/composability/contracts.ts — the swap-and-commit coordinator the
 * page's deployment record names. It is the default: a party that names
 * another in its own browser builds its funding leg against that one
 * (`swapCoordinatorSetting.ts`, `namedSwapCoordinator`). The payout-routing
 * contract is not here: the seller names it in its own browser
 * (`payoutRoutingSetting.ts`). Permit2 and the swap router are not here: the
 * coordinator states both, and `readSwapFundingContracts`
 * (`lib/composability/swapFunding.ts`) reads them from it. The swap's price
 * is read from the pools the router's factory names
 * (`lib/composability/swapVenue.ts`).
 *
 * Not core. `lib/composability/` may import from `lib/core/` (e.g. event-cache
 * primitives); `lib/core/` must NEVER import from here.
 *
 * The address comes from the page's deployment record (`lib/shared/chains.ts`,
 * `pageRecord`) — an address is not prior knowledge the way an ABI is.
 */
import { recordAddress, validAddressOrNull } from "@/lib/shared/evm";
import { pageRecord } from "@/lib/shared/chains";

const record = pageRecord();

const COMPOSITION_CONTRACTS = {
    witnessSwapAndCommitCoordinator: recordAddress(record?.witnessSwapAndCommitCoordinator),
};

/** The swap-and-commit coordinator (WitnessSwapAndCommitCoordinator) the
 *  deployment record names. Returns null when unset or malformed, never a
 *  bad address handed to a call. */
export function getWitnessSwapAndCommitCoordinator(): `0x${string}` | null {
    return validAddressOrNull(COMPOSITION_CONTRACTS.witnessSwapAndCommitCoordinator);
}

