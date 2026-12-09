/**
 * useMemberBoundAssemblies — resolves a member's on-chain bound assemblies
 * into the buyer-facing choice set at checkout.
 *
 * Member-domain composition: reads the member's profile (MembersRegistry →
 * IPFS), intersects the profile's `processBindings[].processDesignHash` with the
 * published assembly events, and reads each matched assembly hydrated — the
 * assembly and every agreement's registered agreement, each verified. The
 * on-chain reads come from `@/lib/registries/useProcessRegistry` (a legal
 * downward arrow); the member-profile parsing stays intra-seller.
 */

import { useEffect, useState } from "react";
import { acceptedPaths, type HydratedProcessDesign, type ResolutionUniverse } from "@figaro-protocol/sdk";
import { useMemberProfile } from "@/lib/registries/useMembersRegistry";
import { fetchMemberProfile } from "@/lib/registries/profileFetcher";
import type { CoSellerBinding } from "@/lib/registries/memberProfileMetadata";
import { processDesignHashOf } from "@figaro-protocol/sdk";
import { bindsAssembly, findListingByAddress } from "@/lib/registries/memberListing";
import {
    useAllPublishedAssemblies,
    fetchHydratedAssembly,
} from "@/lib/registries/useProcessRegistry";
import { hexEqual } from "@/lib/shared/evm";
import { PENDING, present, readNetworkDocument, applyUntilCleanup, type NetworkRead } from "@/lib/shared/networkRead";
import { useDepsChanged } from "@/lib/shared/useDepsChanged";

/** A member's on-chain bound assembly, hydrated. */
export interface BoundAssembly {
    /** Derived from the assembly hash (`deriveProcessDesignSlug`) — display only. */
    slug: string;
    /** Display name from the assembly; falls back to the slug. */
    name: string;
    /** The assembly verified against its assembly hash, beside every
     *  agreement's registered agreement verified against its key. */
    hydratedAssembly: HydratedProcessDesign;
    /** The member's designated co-seller wallets for this assembly,
     *  keyed by sub-order process clause (the runtime ladder clause the
     *  sub-order carries). Sourced from the member profile's
     *  ProcessBindingRecord — checkout reads it to fill a delegated
     *  order's seller. */
    coSellerBindings: CoSellerBinding[];
    /** The paths the member accepts an order of this assembly on, from its
     *  binding (`acceptedPaths`). Absent, the direct path alone. */
    paths?: ResolutionUniverse[];
}

/**
 * Resolves a member's on-chain bound assemblies into the buyer-facing
 * choice set — the buyer picks one assembly at checkout. Reads the member's
 * profile (MembersRegistry → IPFS), intersects the profile's
 * `processBindings[].processDesignHash` with the published assembly events, and
 * reads each matched assembly hydrated.
 *
 * A `NetworkRead`: `present([])` when the chain and the profile say the
 * member binds nothing published; `failed` when a read failed (the registry,
 * the process design scan, a profile no gateway answered with); `absent` when
 * the profile document came back and is no profile — never an empty choice
 * set. A bound process design whose document did not arrive is left out.
 */
export function useMemberBoundAssemblies(
    sellerAddress: `0x${string}` | undefined,
    opts: { ownAct?: boolean } = {},
): NetworkRead<BoundAssembly[]> {
    // `opts.ownAct`: checkout acts on the choice set (`HistoryReadOptions`).
    const { read: registration } = useMemberProfile(sellerAddress, opts);
    const { read: published } = useAllPublishedAssemblies(opts);
    const [result, setResult] = useState<NetworkRead<BoundAssembly[]>>(PENDING);

    // The reads that end without a fetch are set during render, on the
    // render the inputs change (`useDepsChanged`); the effect fetches only.
    const settled: NetworkRead<BoundAssembly[]> | null = !sellerAddress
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

        return applyUntilCleanup(readNetworkDocument("useMemberBoundAssemblies", async (): Promise<BoundAssembly[] | null> => {
            // The ONE cached profile read (`fetchMemberProfile`): IPFS-only,
            // size-capped and parsed. A profile it answers null for (an
            // http(s) metadataURI, a document of another shape) is absent;
            // a profile no gateway answered with rejects, and is failed.
            const profile = await fetchMemberProfile(metadataURI);
            if (!profile) return null;
            if (!profile.processBindings || profile.processBindings.length === 0) return [];

            const boundHashes = new Set(profile.processBindings.map((b) => b.processDesignHash.toLowerCase()));
            const matchedEvents = publishedEvents.filter((e) => boundHashes.has(e.processDesignHash.toLowerCase()));
            if (matchedEvents.length === 0) return [];

            // A seller binds process designs any wallet registered, so one whose
            // document no gateway serves never fails the seller's other designs:
            // that design is left out, as one whose document is absent is.
            const hydratedAssemblies = await Promise.all(
                matchedEvents.map((e) => fetchHydratedAssembly(e.contentURI, e.processDesignHash).catch(() => null)),
            );

            // matchedEvents and hydratedAssemblies are index-aligned (Promise.all
            // over a .map preserves order). Pair them into BoundAssembly,
            // dropping any assembly that did not arrive.
            const assemblies: BoundAssembly[] = [];
            hydratedAssemblies.forEach((m, i) => {
                if (!m) return;
                const { slug, processDesignHash } = matchedEvents[i];
                const binding = (profile.processBindings ?? []).find(
                    (b) => hexEqual(b.processDesignHash, processDesignHash),
                );
                assemblies.push({
                    slug,
                    name: slug,
                    hydratedAssembly: m,
                    coSellerBindings: binding?.coSellerBindings ?? [],
                    paths: acceptedPaths(profile, processDesignHash),
                });
            });
            return assemblies;
        }), setResult);
    }, [sellerAddress, registration, published]);

    return result;
}

/**
 * The bound assembly with each designated co-seller kept only when its
 * OWN profile binds the assembly too: every seller in a process must have
 * bound the order's assembly, so a designated wallet that has not is never
 * offered — it would refuse the sub-order. `members` is the discovered member
 * set (`useRegisteredCatalogs`); a designated wallet outside it has no profile
 * to read a binding from. A designation left with no wallet is dropped, and
 * the sub-order falls to the buyer's checkout choice.
 */
export function withBoundCoSellers(
    bound: BoundAssembly,
    members: readonly { address: string; processBindings?: readonly { processDesignHash: string }[] }[],
): BoundAssembly {
    const processDesignHash = processDesignHashOf(bound.hydratedAssembly.assembly);
    const coSellerBindings = bound.coSellerBindings
        .map((cb) => ({
            ...cb,
            addresses: cb.addresses.filter((a) => {
                const member = findListingByAddress(members, a);
                return !!member && bindsAssembly(member, processDesignHash);
            }),
        }))
        .filter((cb) => cb.addresses.length > 0);
    return { ...bound, coSellerBindings };
}
