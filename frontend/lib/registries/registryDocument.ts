/**
 * registryDocument — the two reads the agreement family (`useAgreementRegistry`) and the
 * assembly family (`useProcessRegistry`) restated: a staked-intent registry's BINDING for
 * one key, and the pinned document at the binding's `contentURI` verified against its
 * anchor. Each family keeps its own anchor, its own verifier and its own permanent failures
 * (parallel registries, never nested); this is the one shape of the read at the edge.
 * Null is absence: no binding, an unresolvable URI, a body over the size cap, a document
 * that is not the anchor's. A gateway that did not answer with the document is a read
 * that failed: the document read rejects.
 */

import type { Abi } from "viem";
import { DEFAULT_IPFS_SERVICE, fetchCappedContent, isDocumentTooLarge } from "@/lib/shared/ipfsService";
import { publicClient } from "@/lib/shared/publicClient";

/** The list's `bindings(kind, key)` row: who registered it, when, whether the stake is
 *  withdrawn, and where the document is pinned. */
type RegistryBinding = readonly [`0x${string}`, bigint, boolean, string];

/** The list's binding for one key of one kind (whatever its stake: bindings are never
 *  cleared), or null when the entry is unbound, carries no `contentURI`, or the read fails. */
export async function readRegistryBinding(
    registry: `0x${string}`,
    abi: Abi,
    kind: `0x${string}`,
    key: `0x${string}`,
    client: Pick<typeof publicClient, "readContract"> = publicClient,
): Promise<RegistryBinding | null> {
    try {
        const binding = (await client.readContract({
            address: registry, abi, functionName: "bindings", args: [kind, key],
        })) as RegistryBinding;
        const [, registeredAt, , contentURI] = binding;
        return registeredAt === 0n || !contentURI ? null : binding;
    } catch {
        return null;
    }
}

/**
 * The pinned document at `contentURI`, size-capped (F4), read by the family's verifier.
 * `read` returns the verified document from the served text, or null when the bytes are
 * not the anchor's document, in which case `onRejected` runs once (the family notes the
 * permanent failure and warns) and the result is null. An unresolvable URI and a body
 * over the size cap are null without a report. When no gateway answered with the
 * document (an error status from every gateway, or an unreachable pin), the read
 * rejects without a report, and the document is read again later.
 */
export async function fetchPinnedDocument<T>(
    contentURI: string,
    read: (text: string) => T | null,
    onRejected: () => void,
): Promise<T | null> {
    const url = DEFAULT_IPFS_SERVICE.resolveFetchUrl(contentURI);
    if (!url) return null;
    let text: string;
    try {
        const response = await fetchCappedContent(url);
        if (!response.ok) throw new Error(`no gateway answered with ${contentURI} (status ${response.status})`);
        text = await response.text();
    } catch (err) {
        if (isDocumentTooLarge(err)) return null;
        throw err;
    }
    // The bytes arrived: a verifier that throws on them has refused them, as a null does.
    let doc: T | null;
    try {
        doc = read(text);
    } catch {
        doc = null;
    }
    if (doc === null) onRejected();
    return doc;
}
