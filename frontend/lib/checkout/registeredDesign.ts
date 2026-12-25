/**
 * registeredDesign — one process design read from the network by its key, for
 * a page that shows its terms before anyone binds or selects it.
 *
 * The key is the process design's hash. The list of keys holds the entry
 * under the process design kind and that key (`KeyRegistry.bindings`), and the
 * document is read from its pin and verified against the key
 * (`fetchHydratedProcessDesign`). A slug is only the first 16 hex characters of a
 * key (`deriveProcessDesignSlug`), so a slug resolves to a key only when one
 * registered key carries it.
 *
 * Three outcomes are kept apart, since a page says something different for
 * each: the list of keys could not be read (`failed`); it answered and holds
 * no entry under the key (`absent`); it holds one, and its document could or
 * could not be read (`present`, with `hydrated` null for the second).
 */
import type { HydratedProcessDesign } from "@figaro-protocol/sdk";
import { KEY_REGISTRY_ABI, PROCESS_DESIGN_KIND, getKeyRegistry } from "@/lib/registries/contracts";
import { readRegistryBinding } from "@/lib/registries/registryDocument";
import { fetchHydratedProcessDesign } from "@/lib/registries/useProcessDesignRegistry";
import { publicClient } from "@/lib/shared/publicClient";
import { FAILED, present, readNetworkDocument, type NetworkRead } from "@/lib/shared/networkRead";

export interface RegisteredDesign {
    processDesignHash: `0x${string}`;
    registeredBy: `0x${string}`;
    /** The registering wallet withdrew the stake. The entry stays, and the
     *  lists of published process designs no longer show it. */
    stakeWithdrawn: boolean;
    /** The design with every agreement's registered agreement, each verified
     *  against its key; null when a document could not be read from the
     *  network or is not the one its key names, and null for a design the
     *  SDK refuses, whose reason `getProcessDesignRefusal` then holds. */
    hydrated: HydratedProcessDesign | null;
}

/** Read one process design by its key. */
export async function readRegisteredDesign(
    processDesignHash: `0x${string}`,
    client: Pick<typeof publicClient, "readContract"> = publicClient,
): Promise<NetworkRead<RegisteredDesign>> {
    const registry = getKeyRegistry();
    // No list of keys is named for this page's network: nothing could be read.
    if (!registry) return FAILED;
    const binding = await readNetworkDocument("readRegisteredDesign",
        () => readRegistryBinding(registry, KEY_REGISTRY_ABI, PROCESS_DESIGN_KIND, processDesignHash, client));
    if (binding.status !== "present") return binding;
    const [registeredBy, , stakeWithdrawn, contentURI] = binding.value;
    let hydrated: HydratedProcessDesign | null;
    try {
        hydrated = await fetchHydratedProcessDesign(contentURI, processDesignHash);
    } catch {
        // No gateway answered with the design or one of its agreements.
        hydrated = null;
    }
    return present({ processDesignHash, registeredBy, stakeWithdrawn, hydrated });
}

/** What a slug names among the registered process designs: one key, none, or
 *  more than one (two keys that share their first 16 hex characters). */
type SlugMatch =
    | { kind: "one"; processDesignHash: `0x${string}` }
    | { kind: "none" }
    | { kind: "many" };

/** The key a slug names among the registrations read, every stake included. */
export function matchDesignSlug(
    rows: readonly { slug: string; processDesignHash: `0x${string}` }[],
    slug: string,
): SlugMatch {
    const keys = new Set(rows.filter((r) => r.slug === slug).map((r) => r.processDesignHash.toLowerCase() as `0x${string}`));
    if (keys.size === 0) return { kind: "none" };
    if (keys.size > 1) return { kind: "many" };
    return { kind: "one", processDesignHash: [...keys][0] };
}
