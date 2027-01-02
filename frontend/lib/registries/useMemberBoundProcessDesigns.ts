/**
 * useMemberBoundProcessDesigns — resolves a member's on-chain bound process designs
 * into the buyer-facing choice set at checkout.
 *
 * Member-domain composition: reads the member's profile (MembersRegistry →
 * IPFS), intersects the profile's `processDesignBindings[].processDesignHash` with the
 * published process design events, and reads each matched process design hydrated — the
 * process design and every agreement's registered agreement, each verified. The
 * on-chain reads come from `@/lib/registries/useProcessDesignRegistry` (a legal
 * downward arrow); the member-profile parsing stays intra-seller.
 */

import { useEffect, useState } from "react";
import {
    acceptedPaths,
    type HydratedProcessDesign,
    type ResolutionUniverse,
    type CoSellerBinding,
} from "@figaro-protocol/sdk";
import { useMemberProfile } from "@/lib/registries/useMembersRegistry";
import { fetchMemberProfile } from "@/lib/registries/profileFetcher";
import { processDesignHashOf } from "@figaro-protocol/sdk";
import { processDesignNameOf } from "@/lib/registries/processDesignChoices";
import { bindsProcessDesign, findListingByAddress } from "@/lib/registries/memberListing";
import {
    usePublishedProcessDesigns,
    fetchHydratedProcessDesign,
} from "@/lib/registries/useProcessDesignRegistry";
import { hexEqual } from "@/lib/shared/evm";
import { PENDING, present, readNetworkDocument, applyUntilCleanup, type NetworkRead } from "@/lib/shared/networkRead";
import { useDepsChanged } from "@/lib/shared/useDepsChanged";

/** A member's on-chain bound process design, hydrated. */
export interface BoundProcessDesign {
    /** Derived from the process design hash (`deriveProcessDesignSlug`) — display only. */
    slug: string;
    /** Display name from the process design; falls back to the slug. */
    name: string;
    /** The process design verified against its process design hash, beside every
     *  agreement's registered agreement verified against its key. */
    hydratedProcessDesign: HydratedProcessDesign;
    /** The member's designated co-seller wallets for this process design,
     *  keyed by sub-order process clause (the runtime ladder clause the
     *  sub-order carries). Sourced from the member profile's
     *  ProcessDesignBindingRecord — checkout reads it to fill a delegated
     *  order's seller. */
    coSellerBindings: CoSellerBinding[];
    /** The paths the member accepts an order of this process design on, from its
     *  binding (`acceptedPaths`). Absent, the direct path alone. */
    paths?: ResolutionUniverse[];
}

/**
 * Resolves a member's on-chain bound process designs into the buyer-facing
 * choice set — the buyer picks one process design at checkout. Reads the member's
 * profile (MembersRegistry → IPFS), intersects the profile's
 * `processDesignBindings[].processDesignHash` with the published process design events, and
 * reads each matched process design hydrated.
 *
 * A `NetworkRead`: `present([])` when the chain and the profile say the
 * member binds nothing published; `failed` when a read failed (the registry,
 * the process design scan, a profile no gateway answered with); `absent` when
 * the profile document came back and is no profile — never an empty choice
 * set. A bound process design whose document did not arrive is left out.
 */
export function useMemberBoundProcessDesigns(
    sellerAddress: `0x${string}` | undefined,
    opts: { ownAct?: boolean } = {},
): NetworkRead<BoundProcessDesign[]> {
    // `opts.ownAct`: checkout acts on the choice set (`HistoryReadOptions`).
    const { read: registration } = useMemberProfile(sellerAddress, opts);
    const { read: published } = usePublishedProcessDesigns(undefined, opts);
    const [result, setResult] = useState<NetworkRead<BoundProcessDesign[]>>(PENDING);

    // The reads that end without a fetch are set during render, on the
    // render the inputs change (`useDepsChanged`); the effect fetches only.
    const settled: NetworkRead<BoundProcessDesign[]> | null = !sellerAddress
        ? PENDING
        : registration.status !== "present"
          ? registration
          : published.status !== "present"
            ? published
            : !registration.value.registered
              ? present([])
              : null;
    const inputsChanged = useDepsChanged([sellerAddress, registration, published]);
    if (inputsChanged && settled) setResult(settled);

    useEffect(() => {
        if (!sellerAddress || registration.status !== "present" || published.status !== "present") return;
        if (!registration.value.registered) return;
        const publishedEvents = published.value;
        const metadataURI = registration.value.metadataURI;

        return applyUntilCleanup(readNetworkDocument("useMemberBoundProcessDesigns", async (): Promise<BoundProcessDesign[] | null> => {
            // The ONE cached profile read (`fetchMemberProfile`): IPFS-only,
            // size-capped and parsed. A profile it answers null for (an
            // http(s) metadataURI, a document of another shape) is absent;
            // a profile no gateway answered with rejects, and is failed.
            const profile = await fetchMemberProfile(metadataURI);
            if (!profile) return null;
            if (!profile.processDesignBindings || profile.processDesignBindings.length === 0) return [];

            const boundHashes = new Set(profile.processDesignBindings.map((b) => b.processDesignHash.toLowerCase()));
            const matchedEvents = publishedEvents.filter((e) => boundHashes.has(e.processDesignHash.toLowerCase()));
            if (matchedEvents.length === 0) return [];

            // A seller binds process designs any wallet registered, so one whose
            // document no gateway serves never fails the seller's other designs:
            // that design is left out, as one whose document is absent is.
            const hydratedProcessDesigns = await Promise.all(
                matchedEvents.map((e) => fetchHydratedProcessDesign(e.contentURI, e.processDesignHash).catch(() => null)),
            );

            // matchedEvents and hydratedProcessDesigns are index-aligned (Promise.all
            // over a .map preserves order). Pair them into BoundProcessDesign,
            // dropping any process design that did not arrive.
            const processDesigns: BoundProcessDesign[] = [];
            hydratedProcessDesigns.forEach((m, i) => {
                if (!m) return;
                const { slug, processDesignHash } = matchedEvents[i];
                const binding = (profile.processDesignBindings ?? []).find(
                    (b) => hexEqual(b.processDesignHash, processDesignHash),
                );
                processDesigns.push({
                    slug,
                    name: processDesignNameOf(m.processDesign, slug),
                    hydratedProcessDesign: m,
                    coSellerBindings: binding?.coSellerBindings ?? [],
                    paths: acceptedPaths(profile, processDesignHash),
                });
            });
            return processDesigns;
        }), setResult);
    }, [sellerAddress, registration, published]);

    return result;
}

/**
 * The bound process design with each designated co-seller kept only when its
 * OWN profile binds the process design too: every seller in a process must have
 * bound the order's process design, so a designated wallet that has not is never
 * offered — it would refuse the sub-order. `members` is the discovered member
 * set (`useRegisteredCatalogs`); a designated wallet outside it has no profile
 * to read a binding from. A designation left with no wallet is dropped, and
 * the sub-order falls to the buyer's checkout choice.
 */
export function withBoundCoSellers(
    bound: BoundProcessDesign,
    members: readonly { address: string; processDesignBindings?: readonly { processDesignHash: string }[] }[],
): BoundProcessDesign {
    const processDesignHash = processDesignHashOf(bound.hydratedProcessDesign.processDesign);
    const coSellerBindings = bound.coSellerBindings
        .map((cb) => ({
            ...cb,
            addresses: cb.addresses.filter((a) => {
                const member = findListingByAddress(members, a);
                return !!member && bindsProcessDesign(member, processDesignHash);
            }),
        }))
        .filter((cb) => cb.addresses.length > 0);
    return { ...bound, coSellerBindings };
}
