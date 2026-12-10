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
import { isValidAddress } from "@/lib/shared/evm";
import { pageRecord } from "@/lib/shared/chains";

const record = pageRecord();
const addressOf = (value: string | undefined) => (value || "") as `0x${string}`;

const COMPOSITION_CONTRACTS = {
    witnessSwapAndCommitCoordinator: addressOf(record?.witnessSwapAndCommitCoordinator),
};

function resolveAddress(addr: `0x${string}`): `0x${string}` | null {
    return isValidAddress(addr) ? addr : null;
}

/** The swap-and-commit coordinator (WitnessSwapAndCommitCoordinator) the
 *  deployment record names. Returns null when unset or malformed, never a
 *  bad address handed to a call. */
export function getWitnessSwapAndCommitCoordinator(): `0x${string}` | null {
    return resolveAddress(COMPOSITION_CONTRACTS.witnessSwapAndCommitCoordinator);
}

