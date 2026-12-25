/**
 * useAgreementRegistry — on-chain hooks for the list of keys (agreement kind). Parallel
 * to `useProcessDesignRegistry` (process designs) and the clause-registry wiring
 * (clauses) per the separation-of-concerns doctrine: the agreement family has
 * its own anchor, its own events and its own reader.
 *
 * This is the thin on-chain layer: the registry-address resolution, the
 * event-derived read hook, the register revert translator, and the
 * one reader of a registered agreement — `fetchRegisteredAgreement`, which reads
 * the binding BY KEY (whatever its stake: bindings are never cleared, so an
 * process design composed from an agreement keeps working after its stake is
 * reclaimed), fetches the pinned document from IPFS, and verifies it against
 * the key (`anchorRegisteredAgreement`). `hydrateAnchoredProcessDesign` runs the SDK's
 * `hydrateProcessDesign` over that reader: a process design is offered only when every
 * agreement's agreement reads and verifies — any absence is the process design's
 * absence, never a fallback to another copy. This file imports nothing from
 * `wagmi`; the withdraw hook, which needs a wallet, is `useWithdrawAgreement`
 * in `@/lib/registries/useWithdrawStake`.
 */

import { createVersionStore } from "@/lib/shared/versionStore";
import {
    KEY_REGISTRY_ABI,
    agreementHashOf,
    anchorRegisteredAgreement,
    canonicalize,
    hydrateProcessDesign,
    processDesignHashOf,
    ProcessDesignRefusedError,
    type Anchored,
    type ProcessDesign,
    type RegisteredAgreement,
    type HydratedProcessDesign,
} from "@figaro-protocol/sdk";
import { isValidAddress } from "@/lib/shared/evm";
import { AGREEMENT_KIND, getKeyRegistry } from "@/lib/registries/contracts";
import { publicClient } from "@/lib/shared/publicClient";
import { keyRegisterRevertMessage } from "@/lib/registries/registryRevertMessages";
import type { RevertMessage } from "@/lib/shared/errors";
import { createRegistryEventScan, keyRegistryRows, useDesurfaced } from "@/lib/registries/registryEventScan";
import { fetchPinnedDocument, readRegistryBinding } from "@/lib/registries/registryDocument";


/** One registered agreement, reconstructed from the list of keys under the agreement kind's
 *  `Registered` event; `stakeWithdrawn` folds the registry's `DepositWithdrawn` events. */
export interface PublishedAgreement {
    agreementHash: `0x${string}`;
    registeredBy: `0x${string}`;
    contentURI: string;
    blockNumber: bigint;
    transactionHash: `0x${string}`;
    stakeWithdrawn: boolean;
}

/** The list of keys' `register` revert table, by error name. */
export function agreementRegisterRevertMessage(agreementHash: string): RevertMessage {
    return keyRegisterRevertMessage(
        `Agreement ${agreementHash} is already registered — the same clauses always key to one registration; bind the existing one.`,
        "Computed an empty agreement hash.",
    );
}

const useAgreementRegistryScan = createRegistryEventScan<PublishedAgreement>({
    getRegistry: getKeyRegistry,
    kind: AGREEMENT_KIND,
    abi: KEY_REGISTRY_ABI,
    registeredEventName: "Registered",
    withdrawnEventName: "DepositWithdrawn",
    label: "usePublishedAgreements",
    toRows: (registeredLogs, withdrawnLogs) =>
        keyRegistryRows(registeredLogs, withdrawnLogs, AGREEMENT_KIND).map(({ key, ...row }): PublishedAgreement => ({ agreementHash: key, ...row })),
});

/** Every registered agreement, most recent first. The network-wide read drops
 *  withdrawn stakes (withdraw = de-surface: the drawer offers only LIVE
 *  agreements for a new composition); a wallet-scoped read, or
 *  `includeWithdrawn`, keeps them flagged. */
// lint-allow-duplicate-symbol: the hook that reads the PublishedAgreement rows from the list of keys' events
export function usePublishedAgreements(
    registeredBy: `0x${string}` | undefined,
    opts?: { includeWithdrawn?: boolean; ownAct?: boolean },
) {
    return useDesurfaced(useAgreementRegistryScan({ registeredBy, ownAct: opts?.ownAct }), registeredBy, opts);
}

/** The registry's binding for one key, read at the edge. Null when the key is
 *  not bound (resolved-empty) or the registry is not configured; a read the
 *  chain did not answer rejects, so a publish stops there and never takes a
 *  registered agreement for an unregistered one. */
export async function readAgreementBinding(
    agreementHash: `0x${string}`,
    client: Pick<typeof publicClient, "readContract"> = publicClient,
): Promise<{ registeredBy: `0x${string}`; registeredAt: bigint; stakeWithdrawn: boolean; contentURI: string } | null> {
    const registry = getKeyRegistry();
    if (!registry) return null;
    const binding = await readRegistryBinding(registry, KEY_REGISTRY_ABI, AGREEMENT_KIND, agreementHash, client);
    if (!binding) return null;
    const [registeredBy, registeredAt, stakeWithdrawn, contentURI] = binding;
    return { registeredBy, registeredAt, stakeWithdrawn, contentURI };
}

// ── The verified documents this tab has read (session cache) ──────────────

const verified = new Map<string, Anchored<RegisteredAgreement>>();
const inflight = new Map<string, Promise<Anchored<RegisteredAgreement> | null>>();
const verifiedVersion = createVersionStore();
/** PERMANENT failures, by key: the bytes the binding points at were fetched
 *  and are not the agreement the key names (not JSON, or keying elsewhere).
 *  A gateway miss keeps nothing and is read again; this is never re-read. */
const loadErrors = new Map<string, string>();

/** The permanent load failure recorded for an agreement hash, if any — the
 *  document behind the binding was served and is not the agreement. */
export function getRegisteredAgreementLoadError(agreementHash: string): string | undefined {
    return loadErrors.get(agreementHash.toLowerCase());
}

function noteVerified(): void {
    verifiedVersion.bump();
}

/** The registered agreement for a key, when this tab has read and verified it
 *  — the synchronous face the design-time build reads (`snapshotToProcessDesign`),
 *  as the clause build reads the warm spec cache. Undefined while unread. */
export function getRegisteredAgreement(agreementHash: string): Anchored<RegisteredAgreement> | undefined {
    return verified.get(agreementHash.toLowerCase());
}

/** Test-only — put a registered agreement into this tab's verified cache, as
 *  a read of its binding and pinned document would: verified against its own
 *  key (`anchorRegisteredAgreement` over its canonical bytes). Returns the key.
 *  @internal */
export function _primeRegisteredAgreement_TESTING_ONLY(doc: RegisteredAgreement): `0x${string}` {
    const agreementHash = agreementHashOf(doc);
    const anchored = anchorRegisteredAgreement(canonicalize(doc), agreementHash);
    if (!anchored) throw new Error(`the document does not verify against its key ${agreementHash}`);
    verified.set(agreementHash.toLowerCase(), anchored);
    noteVerified();
    return agreementHash;
}

/** Bumps each time a registered agreement is read and verified in this tab —
 *  a surface that reads `getRegisteredAgreement` re-derives on it. */
export function useRegisteredAgreementsVersion(): number {
    return verifiedVersion.useVersion();
}

/** The pinned document at `contentURI`, verified against `agreementHash`, or
 *  null (not JSON, or not the agreement the key names); rejects when no
 *  gateway answered with it. */
async function fetchAgreementDocument(
    contentURI: string,
    agreementHash: `0x${string}`,
): Promise<Anchored<RegisteredAgreement> | null> {
    return fetchPinnedDocument(
        contentURI,
        (text) => anchorRegisteredAgreement(text, agreementHash),
        () => {
            const detail = `integrity failure at ${contentURI}: the document is not the agreement the key ${agreementHash} names`;
            console.warn(`[fetchRegisteredAgreement] ${detail} — dropping`);
            loadErrors.set(agreementHash.toLowerCase(), detail);
            noteVerified();
        },
    );
}

/**
 * Read one registered agreement: the list of keys (agreement kind) binding by key (any
 * stake state), the pinned document at its `contentURI`, verified against the
 * key. Null is ABSENCE — no binding, a document that does not parse or is not
 * the one the key names — and nothing falls back to another copy. A gateway
 * that did not answer with the document is a read that failed: the read
 * rejects, keeps nothing, and the key is read again on the next call. A
 * verified document is kept for the session (`getRegisteredAgreement`);
 * concurrent reads of one key share one fetch.
 */
export async function fetchRegisteredAgreement(
    agreementHash: `0x${string}`,
    contentURI?: string,
): Promise<Anchored<RegisteredAgreement> | null> {
    const key = agreementHash.toLowerCase();
    const known = verified.get(key);
    if (known) return known;
    if (loadErrors.has(key)) return null;
    const pending = inflight.get(key);
    if (pending) return pending;
    const run = (async () => {
        try {
            const uri = contentURI ?? (await readAgreementBinding(agreementHash))?.contentURI;
            if (!uri) return null;
            const doc = await fetchAgreementDocument(uri, agreementHash);
            if (doc) {
                verified.set(key, doc);
                noteVerified();
            }
            return doc;
        } finally {
            inflight.delete(key);
        }
    })();
    inflight.set(key, run);
    return run;
}

/** Read one registered agreement into this tab's cache, for a surface that
 *  reads it back through `getRegisteredAgreement` when the version bumps. The
 *  outcome is not awaited: a gateway that did not answer leaves nothing, and
 *  the next call reads the key again. */
export function warmRegisteredAgreement(agreementHash: `0x${string}`, contentURI?: string): void {
    fetchRegisteredAgreement(agreementHash, contentURI).catch(() => undefined);
}

/** The process designs the SDK refused for what they hold
 *  (`ProcessDesignRefusedError`: one clause key composed for the whole design
 *  and in an agreement), by process design hash: the SDK's reason. The hash
 *  covers the design and each agreement it binds, so a refusal is FINAL: it
 *  is an answer about the document, never a read that failed, and the design
 *  is not read again in the hope of another. */
const refusedDesigns = new Map<string, string>();

/** The SDK's reason for refusing a process design this tab has read, if it
 *  refused it. Every reader of a design goes through `hydrateOrReject`, which
 *  answers null for a refused design; a surface asks here to tell that null
 *  from an absent document, words it with `ProcessDesignRefusedNotice`, and
 *  offers no order under the design. */
export function getProcessDesignRefusal(processDesignHash: string): string | undefined {
    return refusedDesigns.get(processDesignHash.toLowerCase());
}

/** The refusal in words, wherever a surface or an action's gate says it. */
export function processDesignRefusedText(processDesignHash: string, reason: string): string {
    return `The process design ${processDesignHash} is refused: ${reason}. Reading it again changes nothing, and no order is placed or signed under it.`;
}

/** The SDK's `hydrateProcessDesign` over `readAgreement`, with the reader's
 *  rejection passed on. The SDK reads a reader's throw as an absent agreement;
 *  here a gateway that did not answer stays a read that failed, so the
 *  hydration rejects with it. Null when an agreement is absent, and null for
 *  a design the SDK refuses, whose reason is then kept under the design's
 *  hash (`getProcessDesignRefusal`). */
export async function hydrateOrReject(
    processDesign: Anchored<ProcessDesign> | ProcessDesign,
    readAgreement: (agreementHash: `0x${string}`) => Promise<unknown>,
): Promise<HydratedProcessDesign | null> {
    const unanswered: unknown[] = [];
    let hydrated: HydratedProcessDesign | null;
    try {
        hydrated = await hydrateProcessDesign(processDesign, async (agreementHash) => {
            try {
                return await readAgreement(agreementHash);
            } catch (err) {
                unanswered.push(err);
                throw err;
            }
        });
    } catch (err) {
        if (!(err instanceof ProcessDesignRefusedError)) throw err;
        refusedDesigns.set(processDesignHashOf(processDesign).toLowerCase(), err.message);
        return null;
    }
    if (hydrated === null && unanswered.length > 0) throw unanswered[0];
    return hydrated;
}

/** Hydrate an anchored process design: every agreement's registered agreement read
 *  through `fetchRegisteredAgreement` and verified against its key. Null when
 *  any agreement's agreement is absent, or the design is refused
 *  (`getProcessDesignRefusal`) — the process design is not offered. Rejects
 *  when a gateway did not answer with one of them. */
export function hydrateAnchoredProcessDesign(
    processDesign: Anchored<ProcessDesign> | ProcessDesign,
): Promise<HydratedProcessDesign | null> {
    return hydrateOrReject(processDesign, (agreementHash) => fetchRegisteredAgreement(agreementHash));
}
