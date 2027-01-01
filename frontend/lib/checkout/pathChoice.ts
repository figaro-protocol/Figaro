/**
 * pathChoice.ts — the paths a buyer may pick at checkout, and the path an
 * order a counter-signer receives was signed for.
 *
 * The seller declares the paths it accepts in its binding of the process design
 * (`ProcessDesignBindingRecord.paths`, `acceptedPaths`); the direct path alone where
 * it declares none. Every named seller of the process, co-sellers included,
 * must accept the path too, since every order of a process is on its one
 * path (the two paths share no state). The batch path is offered only on a
 * deployment with a batch verifier, while a relay is in use whose report
 * matches the chain (`useCheckedRelay`), and to a wallet that can pay that
 * relay's operator (`useBatchPayable`): an order signed for the batch path
 * can be committed nowhere else, and whichever party sends it pays the
 * operator, so the buyer can always send its own order. The direct path
 * needs neither.
 */
import { useChainId, usePublicClient, useWalletClient } from "wagmi";
import type { CommitmentPayload } from "@figaro-protocol/sdk/agent";
import { planSubOrderSellers, type ResolutionUniverse } from "@figaro-protocol/sdk";
import { signedContract, signedPath } from "@/lib/core/relayTransport";
import type { KnownRelay } from "@/lib/core/useRelayActions";
import { canPayThroughRelay, type BatchPayer } from "@/lib/fee/batchPayment";
import { ABSENT, PENDING, present, readNetwork, unreadOf, type NetworkRead } from "@/lib/shared/networkRead";
import { useNetworkRead } from "@/lib/shared/useNetworkRead";

/** The paths every named seller accepts, the direct path first: the
 *  intersection of their declared paths. Empty when they share none. */
function sharedPaths(sellersPaths: readonly (readonly ResolutionUniverse[])[]): ResolutionUniverse[] {
    const all = (path: ResolutionUniverse) => sellersPaths.length > 0 && sellersPaths.every((paths) => paths.includes(path));
    return (["direct", "batch"] as const).filter(all);
}

/** Whether the batch path is among the paths every named seller accepts,
 *  once every seller's binding is read: the condition to read the relays. */
export function batchShared(sellersPaths: readonly NetworkRead<readonly ResolutionUniverse[]>[]): boolean {
    if (sellersPaths.length === 0 || sellersPaths.some((r) => r.status !== "present")) return false;
    return sharedPaths(sellersPaths.map((r) => (r.status === "present" ? r.value : []))).includes("batch");
}

/**
 * The paths offered to the buyer, as a read over every named seller's
 * binding (the lead seller and each co-seller, designated or picked) and the
 * relay and wallet checks. Failed when a seller's binding could not be read, absent when one
 * answered with none; pending
 * while one is read, or while the relays are checked for a batch path every
 * seller accepts. Present: the intersection of the sellers' paths, the batch
 * path kept only on a deployment with a verifier and with a relay in use that
 * the buyer's wallet can pay.
 * Present and empty is the one final refusal.
 */
export function offeredPaths(
    sellersPaths: readonly NetworkRead<readonly ResolutionUniverse[]>[],
    batch: { verifier: boolean; relayInUse: NetworkRead<boolean>; payable: NetworkRead<boolean> },
): NetworkRead<ResolutionUniverse[]> {
    if (sellersPaths.length === 0) return PENDING;
    if (sellersPaths.some((r) => r.status === "absent" || r.status === "failed")) return unreadOf(sellersPaths);
    if (sellersPaths.some((r) => r.status === "pending")) return PENDING;
    const shared = sharedPaths(sellersPaths.map((r) => (r.status === "present" ? r.value : [])));
    if (!shared.includes("batch") || !batch.verifier) return present(shared.filter((p) => p === "direct"));
    if (batch.relayInUse.status === "pending") return PENDING;
    const relay = batch.relayInUse.status === "present" && batch.relayInUse.value;
    if (relay && batch.payable.status === "pending") return PENDING;
    const payable = batch.payable.status === "present" && batch.payable.value;
    return present(relay && payable ? shared : shared.filter((p) => p === "direct"));
}

/** The seller of each order a checkout would sign: the lead, then each
 *  sub-order's designated co-seller. A sub-order the design leaves open takes
 *  every seller the buyer has `picked` (chosen, or won by a race), and null
 *  while there is none. */
export function plannedSellers(
    lead: `0x${string}` | null,
    design: Parameters<typeof planSubOrderSellers>[0] | undefined,
    picked: readonly `0x${string}`[],
): (`0x${string}` | null)[] {
    if (!design || design.hydratedProcessDesign.processDesign.agreements.length <= 1) return [lead];
    try {
        return [lead, ...planSubOrderSellers(design).flatMap<`0x${string}` | null>(({ seller }) => seller ? [seller] : picked.length > 0 ? [...picked] : [null])];
    } catch {
        // A design whose orders cannot be planned names no seller.
        return [lead, null];
    }
}

/** Whether `account`'s wallet can pay `relay`'s operator for an order from
 *  each of `sellers` (`plannedSellers`): read from the relay's quote, which
 *  names an operator that pays for its own orders, and the wallet's answer. Pending while they are
 *  read, and with no relay in use; false with no wallet connected; failed
 *  when the relay gives no quote this site can use. */
export function useBatchPayable(
    relay: KnownRelay | null,
    account: `0x${string}` | undefined,
    sellers: readonly (`0x${string}` | null)[],
): NetworkRead<boolean> {
    const chainId = useChainId();
    const publicClient = usePublicClient();
    const { data: walletClient } = useWalletClient();
    const client = relay?.client;
    const read = useNetworkRead(
        client && account && publicClient ? [relay?.url, client, account, chainId, publicClient, walletClient, sellers.join()] : null,
        () => readNetwork("relay payable", () => canPayThroughRelay(client as NonNullable<typeof client>, {
            client: publicClient as unknown as BatchPayer["client"],
            chainId,
            account: account as `0x${string}`,
            wallet: (walletClient ?? null) as BatchPayer["wallet"],
        }, sellers)),
    );
    // A relay with no wallet connected is answered without a read.
    return relay && !account ? present(false) : read;
}

/** `payloadPath` as a read: pending while the signature is checked, absent
 *  when the payload carries no signature that verifies under either path. */
export function usePayloadPath(
    payload: Pick<CommitmentPayload, "commitment" | "buyerSig" | "sellerSig"> | null,
): NetworkRead<ResolutionUniverse> {
    const chainId = useChainId();
    return useNetworkRead(
        payload ? [payload, chainId] : null,
        async () => {
            const path = await payloadPath(payload as NonNullable<typeof payload>, chainId);
            return path ? present(path) : ABSENT;
        },
    );
}

/** The path a received payload was signed for: the domain the signature
 *  already on it recovers under, the buyer's where it carries one, else the
 *  seller's. Null when it carries none, or none that verifies. */
export async function payloadPath(
    payload: Pick<CommitmentPayload, "commitment" | "buyerSig" | "sellerSig">,
    chainId: number,
): Promise<ResolutionUniverse | null> {
    const { commitment } = payload;
    if (payload.buyerSig) return signedPath(commitment, payload.buyerSig, commitment.buyer as `0x${string}`, chainId);
    if (payload.sellerSig) return signedPath(commitment, payload.sellerSig, commitment.seller as `0x${string}`, chainId);
    return null;
}

/** The contract a received payload was signed for, with its path
 *  (`signedContract`): read from the buyer's signature where it carries one,
 *  else the seller's. Null when it carries none, or none that verifies. */
export async function payloadContract(
    payload: Pick<CommitmentPayload, "commitment" | "buyerSig" | "sellerSig">,
    chainId: number,
): Promise<{ path: ResolutionUniverse; contract: `0x${string}` } | null> {
    const { commitment } = payload;
    if (payload.buyerSig) return signedContract(commitment, payload.buyerSig, commitment.buyer as `0x${string}`, chainId);
    if (payload.sellerSig) return signedContract(commitment, payload.sellerSig, commitment.seller as `0x${string}`, chainId);
    return null;
}

/** `payloadContract` as a read: pending while the signature is checked,
 *  absent when the payload carries no signature that verifies. */
export function usePayloadContract(
    payload: Pick<CommitmentPayload, "commitment" | "buyerSig" | "sellerSig"> | null,
): NetworkRead<{ path: ResolutionUniverse; contract: `0x${string}` }> {
    const chainId = useChainId();
    return useNetworkRead(
        payload ? [payload, chainId] : null,
        async () => {
            const signed = await payloadContract(payload as NonNullable<typeof payload>, chainId);
            return signed ? present(signed) : ABSENT;
        },
    );
}
