"use client";

/**
 * OrderInteractionSurfaces — the generic mount point for declared
 * interaction surfaces on an order page.
 *
 * Reads the order's committed agreement (IPFS-hydrated), and for every
 * clause whose spec declares `block.runtime.interaction`, mounts the surface this
 * frontend registered for that interface (`interactionSurfaces`). Names no
 * clause and no interface: the DISPATCH KEY is the spec's own declaration —
 * a never-seen clause declaring a known interaction surfaces here with zero
 * code changes; an unknown interaction renders nothing.
 */
import { useProcessAgreements } from "@/hooks/useProcessAgreements";
import { getClauseSpec } from "@/lib/shared/clauseSpecSource";
import { useClauseSpecs } from "@/lib/registries/useClauseSpecs";
import { getInteractionSurface } from "@/components/runtime/interactionSurfaces";
import type { ResolutionUniverse } from "@figaro-protocol/sdk";

export function OrderInteractionSurfaces({
    processId,
    orderHash,
    checkoutHash,
    buyer,
    seller,
    path,
    contract,
}: {
    processId: string;
    orderHash: string;
    checkoutHash: `0x${string}`;
    buyer: `0x${string}`;
    seller: `0x${string}`;
    path?: ResolutionUniverse;
    contract?: `0x${string}`;
}) {
    const agreements = useProcessAgreements([checkoutHash]);
    // The spec cache is a module singleton read synchronously below; calling
    // the loader re-renders this surface as specs land, so an agreement read
    // before its clause's spec still mounts the surface the spec declares.
    useClauseSpecs();
    const agreement = agreements.get(checkoutHash);
    if (!agreement) return null;

    const mounts = agreement.clauses
        .map((clauseEntry) => {
            const interfaceId = getClauseSpec(clauseEntry.clause)?.block?.runtime.interaction?.interface;
            const Surface = getInteractionSurface(interfaceId);
            return Surface ? { clauseKey: clauseEntry.clause, Surface } : null;
        })
        .filter((m): m is NonNullable<typeof m> => m !== null);
    if (mounts.length === 0) return null;

    return (
        <div className="space-y-3">
            {mounts.map(({ clauseKey, Surface }) => (
                <Surface
                    key={clauseKey}
                    processId={processId}
                    orderHash={orderHash}
                    clauseKey={clauseKey}
                    buyer={buyer}
                    seller={seller}
                    path={path}
                    contract={contract}
                />
            ))}
        </div>
    );
}
