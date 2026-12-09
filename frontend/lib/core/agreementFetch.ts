/**
 * agreementFetch.ts — get a committed agreement from the network.
 *
 * The chain stores only an agreement's 32-byte merkle hash; the body lives on
 * IPFS, the SSoT. `fetchAgreement` resolves the body by the URI that traveled
 * in the order's payload, then VERIFIES the fetched bytes against the on-chain
 * `checkoutHash` before trusting them — so a tampered IPFS copy is rejected.
 *
 * No body cache, no authoritative store: the in-memory `useProcessAgreements`
 * store holds bodies for the session (pure UX), and re-fetches from IPFS
 * each load. The ONLY local state here is the witnessed-URI pointer — FigaroCore
 * never puts the URI on-chain, so "which URI for this hash" is event-driven
 * local knowledge of orders this wallet saw (like a draft: data not on the
 * network). A wallet that didn't witness an order has no URI
 * (`witnessedAgreementUri` is null) and makes no read.
 *
 * The pointer is the witnessing wallet's own. Its presence says that wallet
 * took part in the order, and the address it holds reaches terms the chain
 * never names, so it sits under a key that names its holder (the chain and the
 * wallet, `holderPrefix`) and the checkoutHash. It is read and written only
 * for that holder: a second wallet in the same browser reads none of it, and
 * with no wallet connected nothing is read or kept. A pointer left under a key
 * that names no holder is read as no one's.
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
import { holderPrefix, usableHolder, type WitnessHolder } from "@/lib/shared/holderStorage";

/** The store name every witnessed-URI pointer's key starts with. */
const URI_STORE = "figaro:agreement-uri";

/** The pointer's key for its holder and checkoutHash; null where no wallet is
 *  connected. */
function uriKey(holder: WitnessHolder | null | undefined, checkoutHash: Hex | string): string | null {
    const owner = usableHolder(holder);
    return owner ? holderPrefix(URI_STORE, owner) + String(checkoutHash).toLowerCase() : null;
}

export interface AgreementFetchOptions {
    evidenceTransport?: Pick<IpfsService, "pinJSON" | "buildURI" | "resolveFetchUrl">;
    /** The wallet, on the page's chain, whose witnessed-URI pointer is read
     *  and written. Absent where no wallet is connected: no pointer is read
     *  or kept then. */
    holder?: WitnessHolder | null;
}

export const agreementTransport = (o?: AgreementFetchOptions) => o?.evidenceTransport ?? DEFAULT_IPFS_SERVICE;

/** Store the IPFS URI the holder witnessed for a checkoutHash (event-driven).
 *  The witnessed-URI pointer is written via `publishAgreement` and read via
 *  `fetchAgreement`. Nothing is kept where no wallet is connected. */
export function saveAgreementUri(holder: WitnessHolder | null | undefined, checkoutHash: Hex | string, uri: string): void {
    const key = uriKey(holder, checkoutHash);
    if (!uri || !key) return;
    writeStorage(key, uri);
}

/** The IPFS URI the holder witnessed for an order's checkoutHash, or null
 *  when it never saw the order (its body is party-private to it) or no
 *  wallet is connected. */
export function witnessedAgreementUri(holder: WitnessHolder | null | undefined, checkoutHash: Hex | string | undefined | null): string | null {
    const key = checkoutHash ? uriKey(holder, checkoutHash) : null;
    return key ? readStorage(key) : null;
}

/** Drop the holder's witnessed-URI pointer for a hash (the "forget" half of
 *  erasure). */
function forgetAgreementUri(holder: WitnessHolder | null | undefined, checkoutHash: Hex | string): void {
    const key = uriKey(holder, checkoutHash);
    if (key) removeStorage(key);
}

const inflight = new Map<string, Promise<NetworkRead<Anchored<Agreement>>>>();

/**
 * Fetch a committed agreement from IPFS and verify it against `checkoutHash`.
 * `uri` defaults to the URI `options.holder` witnessed for the hash. `absent`
 * when there is no URI (un-witnessed, or no wallet connected) or the fetched
 * bytes don't hash to
 * `checkoutHash`. Concurrent calls for the same target share one in-flight
 * fetch.
 */
export async function fetchAgreement(
    checkoutHash: Hex | string | undefined | null,
    uri?: string | null,
    options: AgreementFetchOptions = {},
): Promise<NetworkRead<Anchored<Agreement>>> {
    if (!checkoutHash) return ABSENT;
    const resolvedUri = uri ?? witnessedAgreementUri(options.holder, checkoutHash);
    const fetchUrl = resolvedUri ? agreementTransport(options).resolveFetchUrl(resolvedUri) : null;
    if (!fetchUrl) return ABSENT;

    const owner = usableHolder(options.holder);
    const cacheKey = `${checkoutHash}:${fetchUrl}:${owner ? holderPrefix(URI_STORE, owner) : ""}`;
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
            if (resolvedUri) saveAgreementUri(options.holder, checkoutHash, resolvedUri);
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
 * wallet's node and forget the holder's local URI pointer (unpin + forget — the same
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
    holder: WitnessHolder | null | undefined,
    checkoutHash: Hex | string,
    ipfs: Pick<IpfsService, "unpin"> = DEFAULT_IPFS_SERVICE,
): Promise<void> {
    const uri = witnessedAgreementUri(holder, checkoutHash);
    const cid = uri ? extractIpfsCid(uri) : null;
    if (cid) await ipfs.unpin(cid);
    forgetAgreementUri(holder, checkoutHash);
}
