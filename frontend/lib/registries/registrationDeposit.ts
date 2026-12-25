/**
 * The one read of a registry's `registrationDeposit`, the stake a
 * registration sends as its value.
 */

import type { Abi } from "viem";
import { extractErrorMessage } from "@/lib/shared/errors";

/** How a refusal names each registry. */
export const MEMBERS_REGISTRY_NAME = "MembersRegistry";
export const KEY_REGISTRY_NAME = "the list of keys";

/** What a registration says when the page has no client to read the stake through. */
export const NO_STAKE_CLIENT = "No public client available to read the registration stake.";

/** The client the stake read needs. */
export interface RegistrationDepositReader {
    readContract(args: { address: `0x${string}`; abi: Abi; functionName: string }): Promise<unknown>;
}

/** The registry's `registrationDeposit`, read from the chain at the moment
 *  of the write. `registryName` is how the refusal names the registry. A read
 *  that fails or returns no amount throws — the caller sends nothing; there
 *  is no default stake. */
export async function readRegistrationDeposit(
    client: RegistrationDepositReader,
    registry: `0x${string}`,
    abi: Abi,
    registryName: string,
): Promise<bigint> {
    let deposit: unknown;
    try {
        deposit = await client.readContract({ address: registry, abi, functionName: "registrationDeposit" });
    } catch (err) {
        throw new Error(
            `The registration stake could not be read from ${registryName}, so nothing was sent: ${extractErrorMessage(err, String(err))}`,
        );
    }
    if (typeof deposit !== "bigint") {
        throw new Error(`${registryName} returned no registration stake, so nothing was sent.`);
    }
    return deposit;
}
