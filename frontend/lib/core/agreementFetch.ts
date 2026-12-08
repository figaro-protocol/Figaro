/**
 * agreementFetch.ts — get a committed agreement from the network.
 *
 * The chain stores only an agreement's 32-byte merkle hash; the body lives on
 * IPFS, the SSoT. `fetchAgreement` resolves the body by the URI that traveled
 * in the order's payload, then VERIFIES the fetched bytes against the on-chain
 * `checkoutHash` before trusting them — so a tampered IPFS copy is rejected.
 *
 * No body cache, no authoritative store: the in-memory `useProcessAgreements`
 * singleton holds bodies for the session (pure UX), and re-fetches from IPFS
 * each load. The ONLY local state here is the witnessed-URI pointer — FigaroCore
 * never puts the URI on-chain, so "which URI for this hash" is event-driven
 * local knowledge of orders this wallet saw (like a draft: data not on the
 * network). A wallet that didn't witness an order has no URI
 * (`witnessedAgreementUri` is null) and makes no read.
 *
 * `fetchAgreement` answers with a `NetworkRead`: `present` with the verified
 * body, `absent` when there is nothing to read (no hash, no URI) or the bytes
 * do not hash to `checkoutHash`, and `failed` when the read itself failed (a
 * gateway failure, a parse failure) — never null standing in for any of them.
 */
import type { Hex } from "viem";
import { anchorAgreement, type Agreement, type Anchored } from "@figaro-protocol/sdk";
import { DEFAULT_IPFS_SERVICE, extractIpfsCid, fetchCappedContent, type IpfsService } from "@/lib/shared/ipfsService";
import { safeJsonFromResponse } from "@/lib/shared/safeJson";
import { readStorage, removeStorage, writeStorage } from "@/lib/shared/storage";
import { ABSENT, FAILED, present, type NetworkRead } from "@/lib/shared/networkRead";

const URI_PREFIX = "figaro:agreement-uri:";
const uriKey = (h: Hex | string) => URI_PREFIX + h;

export interface AgreementFetchOptions {
    evidenceTransport?: Pick<IpfsService, "pinJSON" | "buildURI" | "resolveFetchUrl">;
}

export const agreementTransport = (o?: AgreementFetchOptions) => o?.evidenceTransport ?? DEFAULT_IPFS_SERVICE;

/** Store the IPFS URI a wallet witnessed for an checkoutHash (event-driven).
 *  Internal: the witnessed-URI pointer is written via `publishAgreement` and read
 *  via `fetchAgreement` — both in this file. */
export function saveAgreementUri(checkoutHash: Hex | string, uri: string): void {
    if (!uri) return;
    writeStorage(uriKey(checkoutHash), uri);
}

/** The IPFS URI this wallet witnessed for an order's checkoutHash, or null
 *  when it never saw the order (its body is party-private to it). */
export function witnessedAgreementUri(checkoutHash: Hex | string | undefined | null): string | null {
    if (!checkoutHash) return null;
    return readStorage(uriKey(checkoutHash));
}

/** Drop the witnessed-URI pointer for a hash (the "forget" half of erasure). */
function forgetAgreementUri(checkoutHash: Hex | string): void {
    removeStorage(uriKey(checkoutHash));
}

const inflight = new Map<string, Promise<NetworkRead<Anchored<Agreement>>>>();

/**
 * Fetch a committed agreement from IPFS and verify it against `checkoutHash`.
 * `uri` defaults to the witnessed URI for the hash. `absent` when there is no
 * URI (un-witnessed) or the fetched bytes don't hash to
 * `checkoutHash`. Concurrent calls for the same target share one in-flight
 * fetch.
 */
export async function fetchAgreement(
    checkoutHash: Hex | string | undefined | null,
    uri?: string | null,
    options: AgreementFetchOptions = {},
): Promise<NetworkRead<Anchored<Agreement>>> {
    if (!checkoutHash) return ABSENT;
    const resolvedUri = uri ?? witnessedAgreementUri(checkoutHash);
    const fetchUrl = resolvedUri ? agreementTransport(options).resolveFetchUrl(resolvedUri) : null;
    if (!fetchUrl) return ABSENT;

    const cacheKey = `${checkoutHash}:${fetchUrl}`;
    const pending = inflight.get(cacheKey);
    if (pending) return pending;

    const run = (async (): Promise<NetworkRead<Anchored<Agreement>>> => {
        try {
            // Size-capped: an attacker-pinned multi-GB body aborts mid-stream
            // (throws → the catch below → failed) before the hash check buffers it.
            const res = await fetchCappedContent(fetchUrl);
            const agreement = anchorAgreement(await safeJsonFromResponse<unknown>(res), checkoutHash);
            if (agreement === null) return ABSENT;
            // Remember the URI we just proved good (witnessed-pointer only).
            if (resolvedUri) saveAgreementUri(checkoutHash, resolvedUri);
            return present(agreement);
        } catch (err) {
            console.warn("[fetchAgreement] network read failed:", err);
            return FAILED;
        } finally {
            inflight.delete(cacheKey);
        }
    })();
    inflight.set(cacheKey, run);
    return run;
}

export interface PinnedAgreement {
    checkoutHash: Hex;
    cid: string;
    uri: string;
}

/**
 * Erase a witnessed agreement pin: best-effort unpin the body from this
 * wallet's node and forget the local URI pointer (unpin + forget — the same
 * erasure symmetry as the member profile and device-evidence paths, and the
 * controller-erasure half of "wallet pins → wallet erases"). The committed
 * agreement carries the most participant-linkable content of any pin, and this
 * is its erasure affordance.
 *
 * Controller-initiated, never automatic: the committed agreement is the Layer-3
 * dispute evidence an off-chain forum receives, so it must outlive `resolveProcess`
 * — a party erases it deliberately, once the evidence is no longer needed.
 *
 * Idempotent by design: content addressing means this erases only THIS
 * wallet's copy (a counterparty node or a gateway may still hold it); a
 * refused unpin rejects with the service's answer and the pointer is KEPT —
 * it alone names which CID to unpin, so a retry (the erasure control's)
 * reaches the same pin; unpinning an absent pin or forgetting an absent
 * pointer is absence, not an error.
 */
export async function unpinAgreement(
    checkoutHash: Hex | string,
    ipfs: Pick<IpfsService, "unpin"> = DEFAULT_IPFS_SERVICE,
): Promise<void> {
    const uri = witnessedAgreementUri(checkoutHash);
    const cid = uri ? extractIpfsCid(uri) : null;
    if (cid) await ipfs.unpin(cid);
    forgetAgreementUri(checkoutHash);
}
