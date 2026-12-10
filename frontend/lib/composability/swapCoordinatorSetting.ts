/**
 * swapCoordinatorSetting — the swap-and-commit coordinator a party builds its
 * own funding leg against, kept in this browser, one address per chain
 * (`contractSetting.ts`).
 *
 * A funding leg is the party's own act and never a term of the order: the
 * commitment both parties sign names no coordinator. The party's Permit2
 * witness signature binds one, since Permit2's `spender` is the coordinator
 * that pulls the input token (`WitnessSwapAndCommitCoordinator.sol`). Anyone
 * may deploy another coordinator with another router, so the choice is the
 * party's: the coordinator this browser names, else the one the page's
 * deployment record names. The Permit2 and the router are read from the
 * named coordinator itself (`readSwapFundingContracts`). The page approves
 * the party's input token to that Permit2, so a named coordinator must state
 * the Permit2 the deployment record's coordinator states, and none is
 * accepted where the deployment record names no coordinator (`checkSwapCoordinator`). A
 * router that answers as no known venue gives no swap (`detectSwapVenue`).
 * The party names one on `/endpoints` (`SwapCoordinatorSetting`).
 */
import { contractSetting } from "@/lib/composability/contractSetting";
import { getWitnessSwapAndCommitCoordinator } from "@/lib/composability/contracts";

const setting = contractSetting("figaro.swap-coordinator");

/** Name `address` as the swap coordinator of `chainId` (the page's chain by
 *  default) in this browser; null clears it, and the deployment record's
 *  coordinator is used again. Returns false when the value is not an address
 *  or storage refuses the write. */
export function writeSwapCoordinatorSetting(address: string | null, chainId?: number): boolean {
    return setting.write(address, chainId);
}

/** The coordinator this browser names for the page's chain, or null when it
 *  names none: the deployment record's is then used (`namedSwapCoordinator`). */
export function readSwapCoordinatorSetting(): `0x${string}` | null {
    return setting.read();
}

/** The coordinator a party's funding leg is built against and its
 *  `swapAndCommit` is sent to, on the page's chain: the one this browser
 *  names, else the page's deployment record's. Null when neither names one:
 *  no swap is offered then. */
export function namedSwapCoordinator(): `0x${string}` | null {
    return setting.read() ?? getWitnessSwapAndCommitCoordinator();
}
