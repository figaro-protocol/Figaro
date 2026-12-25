/**
 * useProcessDesignRegistry — on-chain hooks for the list of keys (process design kind). Parallel
 * to `useMembersRegistry` (members) and the clause-registry wiring (clauses)
 * per the separation-of-concerns doctrine.
 *
 * This is the thin on-chain layer: the ABI, registry-address resolution, the
 * event-derived read hooks, the revert translator, and the IPFS process design
 * fetch. The publish-build + process-design-enrichment orchestration lives one
 * layer up in `@/lib/registries/processDesignChoices`; the member-profile
 * resolution lives in `@/lib/registries/useMemberBoundProcessDesigns`. This file
 * imports nothing from `wagmi`, so a page with no wallet provider reads
 * through it; the withdraw hook, which needs a wallet, is
 * `useWithdrawProcessDesign` in `@/lib/registries/useWithdrawStake`.
 */

import { isValidAddress } from "@/lib/shared/evm";
import { anchorProcessDesign, type Anchored, type HydratedProcessDesign } from "@figaro-protocol/sdk";
import { KEY_REGISTRY_ABI, PROCESS_DESIGN_KIND, getKeyRegistry } from "@/lib/registries/contracts";
import { safeJsonParse } from "@/lib/shared/safeJson";
import { keyRegisterRevertMessage } from "@/lib/registries/registryRevertMessages";
import type { RevertMessage } from "@/lib/shared/errors";
import { createRegistryEventScan, keyRegistryRows, useDesurfaced } from "@/lib/registries/registryEventScan";
import { fetchPinnedDocument, readRegistryBinding } from "@/lib/registries/registryDocument";
import { hydrateAnchoredProcessDesign, getProcessDesignRefusal, getRegisteredAgreementLoadError } from "@/lib/registries/useAgreementRegistry";
import {
    deriveProcessDesignSlug,
    type ProcessDesign,
} from "@/lib/shared/processDesign";

// Per-process gas ceiling lives in `@/lib/shared/chainGasCeilings`
// (`maxOrdersResolvablePerProcess`) — the ceiling depends on the active
// chain's block gas limit; it is never a hardcoded literal. Callers that
// need the chain-aware cap import `maxOrdersResolvablePerProcess` directly.


export interface PublishOutcome {
    hash: `0x${string}`;
    ipfsURI: string;
    /** The content-derived slug the process design was registered under. */
    slug: string;
    /** Each agreement this publish registered on the list of keys under the agreement kind before
     *  the process design (a newly agreement no registry bound yet): its
     *  key, the registration's transaction and the pinned document's URI. */
    agreements: { agreementHash: `0x${string}`; hash: `0x${string}`; ipfsURI: string }[];
}

// ── Read hooks (event-derived) ────────────────────────────────────────────────

/**
 * A single registered process design, reconstructed from an `Registered`
 * event. processDesignHash + registeredBy come from indexed topics; contentURI is
 * event data. The slug exists nowhere on-chain — it is derived here as a
 * pure function of processDesignHash (`deriveProcessDesignSlug`).
 */
interface PublishedProcessDesign {
    slug: string;
    registeredBy: `0x${string}`;
    processDesignHash: `0x${string}`;
    contentURI: string;
    blockNumber: bigint;
    transactionHash: `0x${string}`;
    /** True when the registeredBy reclaimed the registration stake (K4:
     *  surfacing derives from the live stake — withdraw = de-surface).
     *  The binding itself is permanent; committed processes are
     *  unaffected. */
    stakeWithdrawn: boolean;
}

/** The list of keys' `register` revert table, by error name. Used
 *  by `publish()` to surface a specific cause (composition already anchored,
 *  wrong deposit, empty fields) instead of viem's default "execution
 *  reverted" message; a name it leaves unmapped falls to the shared
 *  error-name translation. */
export function processDesignRegisterRevertMessage(attemptedSlug: string): RevertMessage {
    return keyRegisterRevertMessage(
        `This process design is already published — an identical composition is anchored on-chain as "${attemptedSlug}". Identity is the composition, so the same composition always maps to one binding; adopt the existing one rather than re-publishing.`,
        "Computed an empty process design hash — likely a process-design-builder bug.",
    );
}

/**
 * Reads the list of keys' `Registered` events, optionally filtered
 * to a specific registering wallet. Returns the most-recent-first list — the
 * composition binding is first-write-wins on-chain, so duplicates per
 * processDesignHash shouldn't occur, but if they do (e.g. a stale fork
 * chain), the most-recent block wins.
 *
 * SURFACING DERIVES FROM THE LIVE STAKE (K4): `DepositWithdrawn` events
 * fold in as `stakeWithdrawn`. The network-wide read (registeredBy === undefined
 * — every discovery/inventory/checkout surface) DROPS withdrawn
 * process designs: withdraw = de-surface. The registeredBy-scoped read keeps them,
 * flagged — a registering wallet must still see (and reason about) their own
 * withdrawn bindings.
 *
 * The paired scan is the shared factory shape (`createRegistryEventScan`):
 * both streams ride the event cache through the standalone `publicClient`
 * (so the marketing tier, which mounts no wallet provider, renders it), and
 * `failed` reports a read that THREW — distinct from resolved-empty. To pick
 * up a newly published process design after mount, call `refetch`.
 */
const useProcessDesignRegistryScan = createRegistryEventScan<PublishedProcessDesign>({
    getRegistry: getKeyRegistry,
    kind: PROCESS_DESIGN_KIND,
    abi: KEY_REGISTRY_ABI,
    registeredEventName: "Registered",
    withdrawnEventName: "DepositWithdrawn",
    label: "usePublishedProcessDesigns",
    // All rows, flagged — the de-surface policy is applied in
    // `usePublishedProcessDesigns`, where a consumer that must SHOW withdrawn
    // stakes (the registry explorer's withdrawn view) can opt out of it.
    toRows: (registeredLogs, withdrawnLogs) =>
        keyRegistryRows(registeredLogs, withdrawnLogs, PROCESS_DESIGN_KIND).map(({ key, ...row }): PublishedProcessDesign => ({
            slug: deriveProcessDesignSlug(key),
            processDesignHash: key,
            ...row,
        })),
});

/** `opts.ownAct`: the caller acts on the list (checkout's choice of a process
 *  design), and a disagreement with a second reading never fails the scan
 *  (`RegistryEventScanOptions.ownAct`). */
export function usePublishedProcessDesigns(
    registeredBy: `0x${string}` | undefined,
    opts?: { includeWithdrawn?: boolean; ownAct?: boolean },
) {
    return useDesurfaced(useProcessDesignRegistryScan({ registeredBy, ownAct: opts?.ownAct }), registeredBy, opts);
}

/**
 * Convenience wrapper for the unfiltered "all published process designs" case.
 * Used by surfaces like the onboarding process-design-picker that need every
 * registered process design regardless of who registered it.
 */
export function useAllPublishedProcessDesigns(opts?: { ownAct?: boolean }) {
    return usePublishedProcessDesigns(undefined, opts);
}

/**
 * Fetch the IPFS-pinned process design at `contentURI` and VERIFY it
 * against the anchored identity: the fetched document's recomputed
 * process design hash must equal the on-chain `processDesignHash`. A document
 * that fails verification is null, never rendered (a tampered or
 * mismatched pin is absence, not content); so are malformed JSON and a
 * body over the size cap. Rejects when no gateway answered with the
 * document: a read that failed (`fetchPinnedDocument`).
 */
/** PERMANENT failures, by process design hash: the process design the binding points
 *  at was served and is not the one the root anchors, or an agreement's
 *  registered agreement failed permanently (`getRegisteredAgreementLoadError`).
 *  A gateway miss keeps nothing and is read again; this is never re-read. */
const loadErrors = new Map<string, string>();

/** The permanent load failure recorded for a process design hash, if any. */
export function getProcessDesignLoadError(processDesignHash: string): string | undefined {
    return loadErrors.get(processDesignHash.toLowerCase());
}

export async function fetchProcessDesign(
    contentURI: string,
    expectedProcessDesignHash: `0x${string}`,
): Promise<Anchored<ProcessDesign> | null> {
    // Size-capped fetch (F4) and a reviver-backed parse: the processDesignHash proves
    // DESIGNER-integrity, not prototype-pollution safety — the registering wallet is
    // untrusted (the list of keys (process design kind) is permissionless), so a hostile process design can be
    // anchored under its own hash and pass verification. Matches the clause-spec path;
    // strips __proto__/constructor/prototype.
    return fetchPinnedDocument(
        contentURI,
        (text) => anchorProcessDesign(safeJsonParse<unknown>(text), expectedProcessDesignHash),
        () => {
            loadErrors.set(expectedProcessDesignHash.toLowerCase(), `integrity failure at ${contentURI}: the document is not the process design the root anchors`);
            console.warn(
                `[fetchProcessDesign] integrity failure at ${contentURI}: the document is not the process design whose composition the chain anchors (${expectedProcessDesignHash}) — dropping`,
            );
        },
    );
}

/**
 * The process design a checkout, a view or a member profile consumes: the process design
 * read and verified against its process design hash (`fetchProcessDesign`),
 * then every agreement's registered agreement read from the list of keys under the agreement kind
 * by key and verified against it (`hydrateAnchoredProcessDesign`). Null when the
 * process design or any agreement's agreement is absent, or the SDK refuses the
 * design (`getProcessDesignRefusal` then holds its reason) — the process design is
 * not offered, and nothing falls back to a bundled copy. Rejects when no gateway
 * answered with the process design or with one of its agreements: a caller's
 * `readNetwork` reads that `failed`.
 */
export async function fetchHydratedProcessDesign(
    contentURI: string,
    expectedProcessDesignHash: `0x${string}`,
): Promise<HydratedProcessDesign | null> {
    const processDesign = await fetchProcessDesign(contentURI, expectedProcessDesignHash);
    if (!processDesign) return null;
    const hydrated = await hydrateAnchoredProcessDesign(processDesign);
    if (hydrated === null) {
        // Absence that can never resolve: an agreement's agreement was served
        // and is not the agreement its key names.
        const failed = processDesign.agreements.find((entry) => getRegisteredAgreementLoadError(entry.agreementHash));
        if (failed) {
            loadErrors.set(
                expectedProcessDesignHash.toLowerCase(),
                `agreement ${failed.id} binds ${failed.agreementHash}, whose document is not the agreement the key names`,
            );
        }
        // And a design the SDK refuses for what it holds: read again, it is
        // refused again.
        const refusal = getProcessDesignRefusal(expectedProcessDesignHash);
        if (refusal) loadErrors.set(expectedProcessDesignHash.toLowerCase(), `refused: ${refusal}`);
    }
    return hydrated;
}

/**
 * The process design a process design registry binding names, read BY ITS COMPOSITION
 * ROOT (whatever the stake: bindings are never cleared) and verified against
 * it — the first read of `fetchHydratedProcessDesignByHash` below.
 * Null when unbound or not the process design the root names; rejects when no
 * gateway answered with it.
 */
async function fetchProcessDesignByHash(
    processDesignHash: `0x${string}`,
): Promise<Anchored<ProcessDesign> | null> {
    const registry = getKeyRegistry();
    if (!registry) return null;
    const binding = await readRegistryBinding(registry, KEY_REGISTRY_ABI, PROCESS_DESIGN_KIND, processDesignHash);
    return binding ? fetchProcessDesign(binding[3], processDesignHash) : null;
}

/**
 * The hydrated process design an agreement's provenance names, read BY ITS
 * COMPOSITION ROOT (`fetchProcessDesignByHash`) and every agreement's registered
 * agreement read and verified against its key (`hydrateAnchoredProcessDesign`) —
 * the design the sign gate checks the designer's values against. Null when
 * the process design or any registered agreement is unbound or not the document
 * its key names; rejects when no gateway answered with one of them (the sign
 * gate refuses either way: `readSigningDesign`).
 */
export async function fetchHydratedProcessDesignByHash(
    processDesignHash: `0x${string}`,
): Promise<HydratedProcessDesign | null> {
    const processDesign = await fetchProcessDesignByHash(processDesignHash);
    return processDesign ? hydrateAnchoredProcessDesign(processDesign) : null;
}
