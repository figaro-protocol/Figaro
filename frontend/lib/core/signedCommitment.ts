/**
 * signedCommitment.ts — recover the SIGNED Commitment from indexer/event data.
 *
 * The `OrderCommitted` event (and the order store derived from it) carries the
 * DERIVED processId. But a ROOT order was SIGNED with `processId = 0` — the
 * FigaroCore derives the process id as the root commitment's EIP-712 digest and
 * emits THAT. Every FigaroCore path that recomputes an order's hash from
 * `hashStruct(commitment)` — the attestation coordinator, `resolveProcess` —
 * needs the SIGNED struct, so the root must carry `processId = 0` or the
 * recomputed `orderHash` misses (UnknownOrder / OrderNotCommitted). A sub-order's
 * signed processId equals the event's (its as-root digest differs from the
 * process id), so it is returned unchanged.
 */
import {
    computeOrderHash,
    orderToCommitment,
    restoreSignedProcessId as sdkRestoreSignedProcessId,
    type Commitment,
    type ResolutionUniverse,
} from "@figaro-protocol/sdk";
import { configuredCore } from "@/lib/core/configuredCore";
import { getBatchVerifiers } from "@/lib/core/batchVerifiers";
import { getBatchVerifier } from "@/lib/core/contracts";
import { hexEqual } from "@/lib/shared/evm";

const NO_HASHES = ", so commitment hashes cannot be derived";

/** A commitment's order hash on the direct path, under FigaroCore's domain —
 *  the hash a write to FigaroCore or the attestation coordinator recomputes.
 *  Throws when the Core address is unconfigured. */
export function commitmentOrderHash(c: Commitment, chainId: number): `0x${string}` {
    return computeOrderHash(c, chainId, configuredCore(NO_HASHES));
}

/** A commitment's order hash under every order emitter's domain: FigaroCore's,
 *  and each batch verifier's the deployment names, the live one and those it
 *  replaced. A signed payload does not say which contract will commit it, and
 *  a root order's id differs between the domains, so a reader matching a
 *  payload to a committed order tries each. Throws when the Core address is
 *  unconfigured. */
export function commitmentOrderHashes(c: Commitment, chainId: number): `0x${string}`[] {
    return [configuredCore(NO_HASHES), ...getBatchVerifiers()].map((contract) => computeOrderHash(c, chainId, contract));
}

/** The contract a path's orders are signed under and its bonds approved to:
 *  FigaroCore on the direct path, FigaroBatchVerifier on the batch path. Its
 *  address is the `verifyingContract` of the path's EIP-712 domain. Throws
 *  when the path's contract is not configured on this deployment. */
export function pathContract(path: ResolutionUniverse): `0x${string}` {
    if (path === "direct") return configuredCore(NO_HASHES);
    const verifier = getBatchVerifier();
    if (!verifier) {
        throw new Error("This deployment names no batch verifier, so nothing can be signed for the batch path.");
    }
    return verifier;
}

/** The path's contract, or undefined where this deployment names none (a
 *  page naming an unlisted deployment has no address): the form a render
 *  reads, where `pathContract` would throw. */
export function namedPathContract(path: ResolutionUniverse): `0x${string}` | undefined {
    try {
        return pathContract(path);
    } catch {
        return undefined;
    }
}

/** Deployment-curried wrapper over the SDK's `restoreSignedProcessId` — the
 *  one home for the root-detection logic (a root reproduces its own processId
 *  as its as-root EIP-712 digest). A root's id is its digest under its own
 *  contract's domain, so a batched order is restored under its verifier's:
 *  `contract` when the caller knows which verifier holds the order
 *  (`rowContract`), else the path's own. */
export function restoreSignedProcessId(
    c: Commitment,
    chainId: number,
    path: ResolutionUniverse = "direct",
    contract: `0x${string}` = pathContract(path),
): Commitment {
    return sdkRestoreSignedProcessId(c, chainId, contract);
}

/** Every contract an order of `path` can be held by: FigaroCore on the direct
 *  path; on the batch path the live verifier, then each verifier the
 *  deployment replaced. */
function pathContracts(path: ResolutionUniverse): `0x${string}`[] {
    return path === "direct" ? [configuredCore(NO_HASHES)] : getBatchVerifiers();
}

/** The signed commitment `row` carries under `contract`'s domain, when the
 *  row's own fields hash to the order hash it names; null when they do not. */
function signedUnder(row: Commitment & { readonly orderHash: string }, chainId: number, contract: `0x${string}`): Commitment | null {
    const signed = sdkRestoreSignedProcessId(orderToCommitment(row), chainId, contract);
    return hexEqual(computeOrderHash(signed, chainId, contract), row.orderHash) ? signed : null;
}

/** The contract that holds the committed order `row` of `path`: the one
 *  under whose EIP-712 domain the row's own fields hash to the order hash it
 *  names. On the batch path that is the live verifier or one the deployment
 *  replaced, and an order's acts are signed for it and land there. Null when
 *  the row hashes to its order hash under none: an endpoint altered it or
 *  made it up. The answer rests on the hash, never on what an endpoint says
 *  emitted the row. */
export function rowContract(
    row: Commitment & { readonly orderHash: string },
    chainId: number,
    path: ResolutionUniverse,
): `0x${string}` | null {
    return pathContracts(path).find((contract) => signedUnder(row, chainId, contract) !== null) ?? null;
}

/** The signed commitment an `OrderCommitted` row of `path` carries, when the
 *  row's own fields hash to the order hash it names (`computeOrderHash` under
 *  the domain of the contract that holds it, the root's id restored); null
 *  when they do not. The event carries the whole commitment, so a row an
 *  endpoint altered or made up is refused here before an act is built on it. */
export function committedRowCommitment(
    row: Commitment & { readonly orderHash: string },
    chainId: number,
    path: ResolutionUniverse,
): Commitment | null {
    for (const contract of pathContracts(path)) {
        const signed = signedUnder(row, chainId, contract);
        if (signed) return signed;
    }
    return null;
}
