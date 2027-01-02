/**
 * witnessContent — publication, lookup, and erasure of an attestation's
 * content preimage, keyed by the fingerprint the chain carries.
 *
 * The coordinator keeps only `contentRef = keccak256(content)` (WS2: calldata
 * never holds a preimage). This module makes the PUBLIC half of that seam
 * readable again: the attester pins the exact ABI content bytes to IPFS as a
 * RAW block multihashed with keccak-256 — so the CID's digest IS the on-chain
 * `contentRef`, and ANY reader derives the content address from the event
 * alone. No registry, no pointer, no calldata: the fingerprint is the lookup.
 *
 * Disposition gate (FAIL-CLOSED, the committed-pin rule applied to runtime
 * content): a payload publishes only when the clause spec is loaded AND every
 * field in the set the content was encoded from (`attestationContentFields`,
 * the one selection the encoder and every reader use: `stages[stage]` where
 * the spec declares it, else the top-level fields) is public-disposition.
 * An unknown spec or any
 * `private` field withholds — a private value's plaintext never lands on
 * public IPFS; its holder proves the fingerprint match off-chain instead.
 * The agreement format's provenance leaf (`PROVENANCE_LEAF_KEY`) has no spec:
 * its bytes pin as-is when they are the format's own, and not at all otherwise.
 *
 * The private half: content whose encoded set is private is never pinned, so
 * its attester keeps the bytes (the blinding value is inside them) before
 * the attestation is sent (`keepPrivateWitnessContent`, called by the one
 * submitter every filing goes through, `useAttestationCoordinatorActions`).
 * It is kept in localStorage through the one storage seam, outliving the
 * tab, one entry per witness under a key that names its holder (the chain
 * and the wallet, `WitnessHolder`) and its place (order, clause, stage and
 * content reference). It is read back only for that holder, the same wallet
 * connected on the same chain, and only when the bytes hash to the
 * reference (`readKeptWitnessContent`); its values are decoded from those
 * checked bytes (`readKeptWitnessValues`). With no wallet connected, nothing
 * is read and nothing is kept, so a filing is not sent. The counterparty
 * receives a copy only by asking for it, sealed to a key that lives in its
 * own tab (`lib/data/handoff/privateFilings.ts`); that copy is kept under the
 * receiving wallet, marked `received` (`keepReceivedWitnessContent`). The
 * holder's pages and evidence file read it (`resolveHeldWitnessContent`,
 * `readHeldWitness`); no public reader does. The copy has no expiry: an open
 * process has no timeout, and the content is evidence for as long as it
 * stays open. The holder carries it out by its own export
 * (`exportKeptWitnessContent`), brings it back into a browser by import
 * (`importKeptWitnessContent`, each entry checked again) and removes it from
 * the browser (`forgetHeldWitnessContent`). The bytes sit in the profile's
 * storage as written: no page shows them to another wallet, but whoever
 * inspects the profile's storage reads them, so on a shared device the
 * holder exports and removes them (`docs/DATA_LAYER.md`).
 *
 * The same store keeps a party's own private committed terms: each clause
 * the agreement's public pin withholds (`publicForm`), with its values and
 * its blinding value, kept when the party signs (`keepCommittedPrivateClauses`,
 * called by the one signing step every party goes through,
 * `useOrderCommitmentFlow`). One entry per clause, under the same holder
 * prefix and a place of its own (`committed`, the agreement's checkoutHash,
 * the clause key and the data hash the public pin carries). It is read back
 * only for that holder, and only where the entry hashes to that data hash
 * (`readHeldAgreement`, which the evidence file built for the party reads).
 * The export, the import and the removal above take these entries with the
 * witnesses, and with the raw device captures the holder made, which
 * `lib/shared/deviceEvidence.ts` keeps under the same holder.
 *
 * The same store keeps the party's own credential presentations: each
 * attachment, kept once it is made and before it leaves with an order
 * (`keepOwnPresentations`, called by the attach panel the share panel and
 * `/sign` show, `PresentationAttachPanel`, and again by the counter-sign
 * and accept steps of `useOrderCommitmentFlow` for what they are handed),
 * under the
 * order's hash in the domain of the contract the presentation was made for,
 * the clause and the stage. The attestation rail offers it as the value of
 * that stage's presentation field (`heldOwnPresentation`); the party files
 * it by its own act. A tab's copy of a sent order (`keepSentOrder`) is
 * forgotten once the order is committed; this entry is not.
 *
 * The same store keeps the holder's sealing keys (`keepSealingKey`,
 * `heldSealingKeys`), under the same holder prefix, each at a place of its
 * own (`sealing-key:` and its public half), with one marked current
 * (`sealing-key-current`). The current key is the one a member profile
 * publishes as `handoffSealingKey` when the member publishes this browser's
 * key, and the one any wallet that sends an order signs in as its reply key,
 * so the answer comes back sealed to it. Every kept key opens what was sealed
 * to it. Making a key adds one and marks it current; nothing is overwritten.
 * The export carries every kept key and which is current, so the file opens
 * everything those keys open; the import adds the keys the browser lacks;
 * the removal of one key (`forgetSealingKey`) or of everything makes what
 * was sealed to it unopenable wherever no other copy is kept. Keys are kept
 * per wallet and chain, as every entry here: an export names its chain, and
 * an import refuses another chain's file.
 *
 * Erasure mirrors `profileErasure`/`unpinAgreement` (wallet pins → wallet
 * erases): best-effort unpin of the derived CID, idempotent, never throwing —
 * content addressing means only THIS node's copy is erased, and a resolved-
 * empty lookup reads as absence, exactly like a withheld or never-published
 * payload.
 */
import { hexToBytes, keccak256, type Hex } from "viem";
import {
    PROVENANCE_LEAF_KEY,
    anchorAttestationContent,
    computeCheckoutHash,
    computeOrderHash,
    decodeProvenanceContent,
    fetchIpfsBytes,
    hashClauseData,
    publicForm,
    type Agreement,
    type AgreementClause,
    type Anchored,
    type Commitment,
    type PresentationAttachment,
} from "@figaro-protocol/sdk";
import { decodeContentFromSpec, isStageNumber, parsePresentation } from "@figaro-protocol/sdk/clauses";
import { isCanonicalPublicKey, isSealingKeyPair } from "@figaro-protocol/sdk/handoff";
import { readAttestationContent, witnessContentCid, witnessContentCidBase32 } from "@figaro-protocol/sdk/derive";
import {
    DEFAULT_IPFS_SERVICE,
    activeIpfsGatewayUrls,
    documentReadOptions,
    type CappedFetchOptions,
    type IpfsService,
} from "@/lib/shared/ipfsService";
import { attestationContentFields, getClauseSpec, specSource } from "@/lib/shared/clauseSpecSource";
import { hexEqual, isBytes32Hex, isEmptyHex, isBytesHex } from "@/lib/shared/evm";
import { listStorageKeys, readJsonStorage, removeStorage, writeJsonStorage } from "@/lib/shared/storage";
import { forgetHolderEntries, holderPrefix, usableHolder, type WitnessHolder, EXPORTED_BY_ANOTHER_HOLDER, NOT_A_FILINGS_EXPORT, isSameHolder } from "@/lib/shared/holderStorage";
import {
    findRetainedRawCapture,
    forgetHeldRawCaptures,
    heldRawCaptures,
    retainRawCapture,
    type RetainedRawCapture,
} from "@/lib/shared/deviceEvidence";

export interface PublishWitnessContentParams {
    /** The clause attested — its clause key, the hash of the canonical spec
     *  without `block`, as the Attestation event carries it. */
    clauseId: Hex;
    /** The stage the attestation is made at. The set the content was
     *  encoded from is read from it and the spec by the same selection the
     *  encoder applied (`attestationContentFields`). */
    stage: number;
    /** The canonical ABI content bytes — the `contentRef` preimage. */
    content: Hex;
    ipfs?: Pick<IpfsService, "pinKeccakRawBlock">;
}

/**
 * Publish a runtime attestation's content preimage to public IPFS, gated by
 * the clause spec's field dispositions. Best-effort by design: an attestation
 * that landed on-chain must never fail on a node hiccup — failures are logged
 * loudly and swallowed; a withheld payload is a decision, not an error.
 */
export async function publishWitnessContent(params: PublishWitnessContentParams): Promise<void> {
    const { stage, content } = params;
    if (isEmptyHex(content)) return; // nothing to learn from empty content
    if (hexEqual(params.clauseId, PROVENANCE_LEAF_KEY)) {
        // The agreement FORMAT's provenance leaf has no spec: its bytes are
        // the format's own (`{"agreementHash":…,"processDesignHash":…}`,
        // reproducible from a registered — public — agreement hash and
        // process design hash), so they pin as-is when
        // `decodeProvenanceContent` reads them, and not at all otherwise.
        if (decodeProvenanceContent(content) === null) {
            console.warn(`[witnessContent] content under the provenance leaf is not the format's bytes — withheld`);
            return;
        }
        await pinContent(content, params.ipfs, "the provenance leaf", stage);
        return;
    }
    // The key names the exact spec attested — resolve that spec.
    const spec = getClauseSpec(params.clauseId);
    const clauseId = spec ? `${spec.clauseId} v${spec.version}` : params.clauseId;
    if (!spec) {
        // FAIL-CLOSED: an unknown spec is withheld (the committed-pin rule).
        // Loud, because at attest time the spec was just used to encode — a
        // cold spec here means the values silently vanish from every audit.
        console.warn(`[witnessContent] no spec for ${clauseId} — content withheld (fail-closed)`);
        return;
    }
    const fields = attestationContentFields(params.clauseId, stage) ?? [];
    if (fields.some((f) => f.disposition === "private")) return; // by design, silently
    await pinContent(content, params.ipfs, clauseId, stage);
}

/** Pin the bytes as a keccak raw block at their fingerprint. Best-effort:
 *  failures are logged loudly and swallowed. */
async function pinContent(
    content: Hex,
    ipfsOverride: Pick<IpfsService, "pinKeccakRawBlock"> | undefined,
    label: string,
    stage: number,
): Promise<void> {
    try {
        const ipfs = ipfsOverride ?? DEFAULT_IPFS_SERVICE;
        const contentRef = keccak256(content);
        const cid = await ipfs.pinKeccakRawBlock(hexToBytes(content));
        if (cid !== witnessContentCidBase32(contentRef) && cid !== witnessContentCid(contentRef)) {
            // The node pinned under some OTHER multihash — readers deriving the
            // address from the fingerprint will resolve absence. Loud.
            console.warn(`[witnessContent] pinned CID ${cid} does not match fingerprint ${contentRef} — readers will not resolve this content`);
        }
    } catch (err) {
        console.warn(`[witnessContent] publish for ${label} stage ${stage} failed (fingerprint stays verifiable):`, err);
    }
}

/**
 * Resolve a `contentRef` fingerprint to its published content bytes — the
 * reader half, through the SDK's one reader (`readAttestationContent`) and
 * this browser's gateways. The bytes are VERIFIED to hash back to the
 * fingerprint before they are trusted (a tampered or mismatched block is
 * rejected). Returns null on absence — a withheld, private, erased, or
 * never-published payload all read the same way — and throws when no gateway
 * served it and one of them failed, so that a page says the read failed and
 * never that the party withheld something.
 */
export async function fetchWitnessContent(
    contentRef: Hex | string,
    options: CappedFetchOptions = {},
): Promise<Anchored<Hex> | null> {
    const read = await readAttestationContent(contentRef, (cid) =>
        fetchIpfsBytes(cid, { ...documentReadOptions(options), gateways: activeIpfsGatewayUrls() }));
    return read?.content ?? null;
}

/**
 * Erase this node's copy of a published witness payload: unpin of the CID
 * derived from the fingerprint. Idempotent — unpinning an absent pin is
 * absence; a refused unpin rejects with the service's answer, so the erase
 * control shows it (the same erasure symmetry as the member profile and
 * committed-agreement pins).
 */
export async function unpinWitnessContent(
    contentRef: Hex | string,
    ipfs: Pick<IpfsService, "unpin"> = DEFAULT_IPFS_SERVICE,
): Promise<void> {
    if (!isBytes32Hex(contentRef)) return;
    await ipfs.unpin(witnessContentCid(contentRef as Hex));
}

// ── The private half: the attester keeps its own private witness content ──

/** The prefix of every kept witness's storage key. Each witness is an entry
 *  of its own, so a write touches only its own entry, two tabs keeping at
 *  once never lose each other's, and an unreadable entry harms only itself. */
export const KEPT_WITNESS_STORAGE_KEY = "figaro-kept-witness-content";

/** Where a witness sits on the chain: what an Attestation event carries. */
export interface WitnessPlace {
    orderHash: Hex | string;
    clauseId: Hex | string;
    stage: number;
    contentRef: Hex | string;
}

/** The holder's part of a kept witness's storage key (`holderPrefix`). */
function keptPrefix(holder: WitnessHolder): string {
    return holderPrefix(KEPT_WITNESS_STORAGE_KEY, holder);
}

/** The storage key of one thing the holder keeps: its prefix, then the parts
 *  of the thing's place in order, lowercased. */
function placeKeyFor(holder: WitnessHolder, ...parts: readonly (string | number)[]): string {
    return keptPrefix(holder) + parts.map((p) => String(p).toLowerCase()).join(":");
}

/** The stage a storage key's segment names; null for anything but the digits
 *  of a `uint8`, the type of an attestation's stage. */
function stageOfKeySegment(segment: string | undefined): number | null {
    const stage = /^\d{1,3}$/.test(segment ?? "") ? Number(segment) : null;
    return isStageNumber(stage) ? stage : null;
}

/** The storage key of one kept witness: the holder, then its place. Every
 *  reader looks an entry up by a place an Attestation event carries, so an
 *  entry left by a rejected or reverted transaction is never shown:
 *  no event names its place. */
function keptKey(holder: WitnessHolder, place: WitnessPlace): string {
    return placeKeyFor(holder, place.orderHash, place.clauseId, place.stage, place.contentRef);
}

/** Whether the set a witness's content is encoded from holds a private
 *  field (`attestationContentFields`): true or false once the clause's spec
 *  is read, null while it is unread (not loaded, or its read failed). The
 *  provenance leaf's bytes are the format's own and public. A reader counts
 *  only true. */
export function encodedSetPrivacy(clauseId: Hex | string, stage: number): boolean | null {
    if (hexEqual(clauseId, PROVENANCE_LEAF_KEY)) return false;
    const fields = attestationContentFields(String(clauseId), stage);
    return fields === null ? null : fields.some((f) => f.disposition === "private");
}

/** The keeper's reading of `encodedSetPrivacy`: an unread spec counts as
 *  private, since its content is never published (`publishWitnessContent`),
 *  so it is kept. */
function encodedSetIsPrivate(clauseId: Hex | string, stage: number): boolean {
    return encodedSetPrivacy(clauseId, stage) ?? true;
}

/**
 * Keep the attester's own private witness content, before the attestation is
 * sent: the bytes are never pinned, so without this copy no one, the attester
 * included, could open the attestation afterwards. Only the bytes are kept:
 * the values, the blinding value included, are decoded from them. Returns
 * `"public"` when the encoded set holds no private field (its bytes publish
 * at their reference, so nothing is kept), `"kept"` once stored under the
 * holder, and `"refused"` when no wallet is connected or the browser refuses
 * the write: the caller then sends nothing.
 */
export function keepPrivateWitnessContent(holder: WitnessHolder | null | undefined, params: {
    orderHash: Hex | string;
    clauseId: Hex | string;
    stage: number;
    content: Hex;
}): "public" | "kept" | "refused" {
    if (!encodedSetIsPrivate(params.clauseId, params.stage)) return "public";
    const owner = usableHolder(holder);
    if (!owner) return "refused";
    const place = { orderHash: params.orderHash, clauseId: params.clauseId, stage: params.stage, contentRef: keccak256(params.content) };
    return writeJsonStorage(keptKey(owner, place), { content: params.content }) ? "kept" : "refused";
}

/** Remove the holder's kept copy of one witness. The submitter calls it
 *  where the attestation the copy was kept for never got a transaction hash,
 *  so no event can ever name its place. */
export function forgetKeptWitnessContent(holder: WitnessHolder | null | undefined, place: WitnessPlace): void {
    const owner = usableHolder(holder);
    if (owner) removeStorage(keptKey(owner, place));
}

/**
 * Keep a copy of the counterparty's private witness content, received sealed
 * over the private-filings ceremony (`lib/data/handoff/privateFilings.ts`), in
 * the same per-witness entry its own filings use, so every reader of this
 * browser's copies reads it. The entry carries one more field,
 * `received: true`: a forum reading the evidence file is told that this
 * copy came from the attester and was not filed from this browser. The
 * caller has checked that an Attestation event by the counterparty names
 * this place. Returns `"kept"` once stored under the receiving holder, or
 * when it already holds a copy (which is never overwritten), and
 * `"refused"` when no wallet is connected, the bytes do not hash to the
 * reference or the browser refuses the write.
 */
export function keepReceivedWitnessContent(holder: WitnessHolder | null | undefined, place: WitnessPlace & { content: Hex }): "kept" | "refused" {
    const owner = usableHolder(holder);
    if (!owner) return "refused";
    if (!isBytes32Hex(place.contentRef) || !anchorAttestationContent(place.content, place.contentRef)) return "refused";
    if (readKeptEntry(owner, place)) return "kept";
    return writeJsonStorage(keptKey(owner, place), { content: place.content, received: true }) ? "kept" : "refused";
}

/** One kept entry's stored value, its bytes checked against the reference;
 *  null where the value does not parse or its bytes do not hash to it. */
function checkedEntry(entry: unknown, contentRef: Hex | string): { content: Anchored<Hex>; received: boolean } | null {
    if (!isBytes32Hex(contentRef) || !entry || typeof entry !== "object") return null;
    const { content, received } = entry as { content?: unknown; received?: unknown };
    if (!isBytesHex(content)) return null;
    const anchored = anchorAttestationContent(content, contentRef);
    return anchored ? { content: anchored, received: received === true } : null;
}

/** One entry the holder keeps, its bytes checked against the reference;
 *  null where it keeps none, or where the entry does not parse or its bytes
 *  do not hash to the reference. `received` is true only for a copy
 *  received from the counterparty (`keepReceivedWitnessContent`). */
function readKeptEntry(holder: WitnessHolder | null | undefined, place: WitnessPlace): { content: Anchored<Hex>; received: boolean } | null {
    const owner = usableHolder(holder);
    if (!owner || !isBytes32Hex(place.contentRef)) return null;
    return checkedEntry(readJsonStorage<unknown>(keptKey(owner, place), null), place.contentRef);
}

/** The holder's kept bytes of a witness, checked against its content
 *  reference (`anchorAttestationContent`); null where no wallet is
 *  connected, where it keeps none, or where the entry does not parse or its
 *  bytes do not hash to the reference. Only the bytes and the `received`
 *  mark are read; any other field an entry carries is never read. */
export function readKeptWitnessContent(holder: WitnessHolder | null | undefined, place: WitnessPlace): Anchored<Hex> | null {
    return readKeptEntry(holder, place)?.content ?? null;
}

/** The values of a kept witness, the blinding value included, decoded from
 *  its checked bytes through the set they were encoded from (`stages[stage]`
 *  where declared, else the top-level fields: `attestationContentFields`); null unless the bytes check against the
 *  reference and decode under the clause's spec. */
export function readKeptWitnessValues(holder: WitnessHolder | null | undefined, place: WitnessPlace): Record<string, unknown> | null {
    const content = readKeptWitnessContent(holder, place);
    const spec = content ? getClauseSpec(String(place.clauseId)) : undefined;
    if (!content || !spec) return null;
    try {
        return decodeContentFromSpec(spec, content, { stage: place.stage });
    } catch {
        return null;
    }
}

/** The content the holder keeps for one attestation, checked against its
 *  reference, with its decoded values and whether the copy was received from
 *  the counterparty (`received`) or kept by its attester. Null where it
 *  keeps none. */
export function readHeldWitness(holder: WitnessHolder | null | undefined, place: WitnessPlace): { content: Anchored<Hex>; values: Record<string, unknown> | null; received: boolean } | null {
    const entry = readKeptEntry(holder, place);
    return entry ? { content: entry.content, values: readKeptWitnessValues(holder, place), received: entry.received } : null;
}

/** `readHeldWitness` bound to one holder: the reader the evidence file and
 *  the audit page share (`HeldWitnessReader`), so the two name the same
 *  pieces missing. */
// lint-allow-duplicate-symbol: the function that builds a HeldWitnessReader for one holder, beside the reader's own type
export function heldWitnessReader(holder: WitnessHolder | null | undefined): (place: WitnessPlace) => ReturnType<typeof readHeldWitness> {
    return (place) => readHeldWitness(holder, place);
}

/**
 * A witness's bytes for its holder's own pages: the copy the holder kept,
 * else the public pin (`fetchWitnessContent`). Both are checked against the
 * reference. Null where neither resolves; the page then shows nothing in
 * their place. Throws when the public pin could not be read
 * (`fetchWitnessContent`).
 */
export async function resolveHeldWitnessContent(holder: WitnessHolder | null | undefined, place: WitnessPlace, options: CappedFetchOptions = {}): Promise<Anchored<Hex> | null> {
    return readKeptWitnessContent(holder, place) ?? fetchWitnessContent(place.contentRef, options);
}

// ── The private half of the committed terms: each party keeps its own ──

/** The first part of a committed clause's place in its storage key, after
 *  the holder: a witness's place starts with an order hash, never with it. */
const COMMITTED_PLACE = "committed";

/** Where a kept committed clause sits: the agreement's checkoutHash, the
 *  clause key, and the data hash the agreement's public pin carries for it. */
interface CommittedPlace {
    checkoutHash: Hex | string;
    clauseKey: Hex | string;
    dataHash: Hex | string;
}

function committedKey(holder: WitnessHolder, place: CommittedPlace): string {
    return placeKeyFor(holder, COMMITTED_PLACE, place.checkoutHash, place.clauseKey, place.dataHash);
}

/** One kept committed clause's stored value, checked: a clause entry under
 *  the place's clause key that carries its values (never a data hash of its
 *  own) and hashes to the place's data hash (`hashClauseData`). Null
 *  otherwise. */
function checkedClause(stored: unknown, place: CommittedPlace): AgreementClause | null {
    if (!isBytes32Hex(place.clauseKey) || !isBytes32Hex(place.dataHash) || !stored || typeof stored !== "object") return null;
    const entry = (stored as { clauseEntry?: unknown }).clauseEntry;
    if (!entry || typeof entry !== "object") return null;
    const clauseEntry = entry as AgreementClause;
    const data: unknown = clauseEntry.data;
    if (typeof clauseEntry.clause !== "string" || !hexEqual(clauseEntry.clause, place.clauseKey)) return null;
    if (clauseEntry.dataHash !== undefined || !data || typeof data !== "object" || Array.isArray(data)) return null;
    try {
        return hexEqual(hashClauseData(clauseEntry), place.dataHash) ? clauseEntry : null;
    } catch {
        return null;
    }
}

/**
 * Keep the party's own private committed terms, before it signs: every
 * clause the agreement's public pin withholds (`publicForm`, which also
 * withholds a clause whose spec is not loaded), with its values and its
 * blinding value. The pin carries only each one's data hash, so without
 * this copy the party could not show its own terms once the tab is gone.
 * Returns `"public"` when the pin withholds no clause (nothing is kept),
 * `"kept"` once every such clause is stored under the holder, and
 * `"refused"` when no wallet is connected, the agreement does not hash, or
 * the browser refuses a write: the caller then signs nothing.
 */
export function keepCommittedPrivateClauses(holder: WitnessHolder | null | undefined, agreement: Agreement): "public" | "kept" | "refused" {
    const pinned = publicForm(agreement, specSource()).clauses;
    const withheld = agreement.clauses
        .map((clauseEntry, i) => ({ clauseEntry, dataHash: pinned[i]?.dataHash }))
        .filter((c): c is { clauseEntry: AgreementClause; dataHash: Hex } => c.clauseEntry.data !== undefined && c.dataHash !== undefined);
    if (withheld.length === 0) return "public";
    const owner = usableHolder(holder);
    if (!owner) return "refused";
    let checkoutHash: Hex;
    try {
        checkoutHash = computeCheckoutHash(agreement);
    } catch {
        return "refused";
    }
    for (const { clauseEntry, dataHash } of withheld) {
        if (!writeJsonStorage(committedKey(owner, { checkoutHash, clauseKey: clauseEntry.clause, dataHash }), { clauseEntry })) return "refused";
    }
    return "kept";
}

/**
 * `agreement` with each withheld clause the holder keeps put back: its
 * values and its blinding value, read from the holder's own entry and
 * checked against the data hash the agreement carries, so the agreement
 * still hashes to the same checkoutHash. A clause the holder does not keep,
 * or whose entry does not check, stays withheld. The agreement as given
 * where no wallet is connected or nothing is put back.
 */
export function readHeldAgreement<T extends Agreement>(holder: WitnessHolder | null | undefined, agreement: T): T {
    const owner = usableHolder(holder);
    if (!owner || !agreement.clauses.some((c) => c.dataHash !== undefined)) return agreement;
    let checkoutHash: Hex;
    try {
        checkoutHash = computeCheckoutHash(agreement);
    } catch {
        return agreement;
    }
    let restored = false;
    const clauses = agreement.clauses.map((clauseEntry) => {
        if (clauseEntry.dataHash === undefined) return clauseEntry;
        const place = { checkoutHash, clauseKey: clauseEntry.clause, dataHash: clauseEntry.dataHash };
        const held = checkedClause(readJsonStorage<unknown>(committedKey(owner, place), null), place);
        if (!held) return clauseEntry;
        restored = true;
        return held;
    });
    return restored ? { ...agreement, clauses } : agreement;
}

// ── The holder's own credential presentations ──

/** The first part of a presentation's place in its storage key, after the
 *  holder: a witness's place starts with an order hash, never with it. */
const PRESENTATION_PLACE = "held-presentation";

/** Where a kept presentation sits: the order it was made for, under the
 *  domain of the contract it was made for, and the clause and stage the
 *  request names. */
interface PresentationPlace {
    orderHash: Hex | string;
    clause: Hex | string;
    stage: number;
}

function presentationKey(holder: WitnessHolder, place: PresentationPlace): string {
    return placeKeyFor(holder, PRESENTATION_PLACE, place.orderHash, place.clause, place.stage);
}

/** A stored attachment's content, checked: an object whose every value is a
 *  presentation in its format (`parsePresentation`). Null otherwise. */
function checkedPresentationContent(stored: unknown): Record<string, string> | null {
    if (!stored || typeof stored !== "object") return null;
    const content = (stored as { content?: unknown }).content;
    if (!content || typeof content !== "object" || Array.isArray(content)) return null;
    const entries = Object.entries(content as Record<string, unknown>);
    if (entries.length === 0) return null;
    for (const [, value] of entries) {
        if (typeof value !== "string" || !parsePresentation(value).ok) return null;
    }
    return Object.fromEntries(entries) as Record<string, string>;
}

function validPresentationPlace(place: { orderHash: unknown; clause: unknown; stage: unknown }): boolean {
    return isBytes32Hex(place.orderHash) && isBytes32Hex(place.clause)
        && isStageNumber(place.stage);
}

/**
 * Keep the holder's own credential presentations for an order, as they leave
 * with it: each attachment's content, under the order's hash in the domain of
 * the contract the presentations were made for (`computeOrderHash`), its
 * clause and its stage. That is the hash the order's committed row carries
 * when it lands on that contract's path, so the attestation rail finds the
 * presentation by the row (`heldOwnPresentation`). A copy the holder already
 * keeps for the place is replaced: the last presentation sent is the one the
 * counterparty holds. Returns `"none"` when there is no attachment, `"kept"`
 * once each is stored, and `"refused"` when no wallet is connected, an
 * attachment is not a presentation, the order does not hash, or the browser
 * refuses a write: the caller then sends nothing.
 */
export function keepOwnPresentations(holder: WitnessHolder | null | undefined, params: {
    commitment: Commitment;
    chainId: number;
    contract: Hex;
    attachments: readonly PresentationAttachment[] | null | undefined;
}): "none" | "kept" | "refused" {
    if (!params.attachments || params.attachments.length === 0) return "none";
    const owner = usableHolder(holder);
    if (!owner) return "refused";
    let orderHash: Hex;
    try {
        orderHash = computeOrderHash(params.commitment, params.chainId, params.contract);
    } catch {
        return "refused";
    }
    for (const a of params.attachments) {
        const place = { orderHash, clause: a.clause, stage: a.stage };
        const content = checkedPresentationContent({ content: a.content });
        if (!content || !validPresentationPlace(place)) return "refused";
        if (!writeJsonStorage(presentationKey(owner, place), { content })) return "refused";
    }
    return "kept";
}

/** The presentation the holder keeps for one field of an order's request:
 *  the text it sent with the order (`keepOwnPresentations`), checked as a
 *  presentation; null where no wallet is connected or it keeps none. */
export function heldOwnPresentation(
    holder: WitnessHolder | null | undefined,
    place: PresentationPlace & { field: string },
): string | null {
    const owner = usableHolder(holder);
    if (!owner || !validPresentationPlace(place)) return null;
    const content = checkedPresentationContent(readJsonStorage<unknown>(presentationKey(owner, place), null));
    return content && Object.prototype.hasOwnProperty.call(content, place.field) ? content[place.field] : null;
}

/** One exported presentation: its place and its content. */
interface ExportedPresentation extends PresentationPlace {
    content: Record<string, string>;
}

/** Every presentation the holder keeps whose place and content check. */
function heldOwnPresentations(holder: WitnessHolder): ExportedPresentation[] {
    const prefix = keptPrefix(holder) + PRESENTATION_PLACE + ":";
    const out: ExportedPresentation[] = [];
    for (const key of listStorageKeys(prefix)) {
        const [orderHash, clause, stageText] = key.slice(prefix.length).split(":");
        const stage = stageOfKeySegment(stageText);
        if (stage === null) continue;
        const place = { orderHash, clause, stage };
        if (!validPresentationPlace(place)) continue;
        const content = checkedPresentationContent(readJsonStorage<unknown>(key, null));
        if (content) out.push({ ...place, content });
    }
    return out;
}

// ── The private half of the holder's sealing keys ──

/** The first part of a sealing key's place in its storage key, after the
 *  holder: a witness's place starts with an order hash, never with it. */
const SEALING_KEY_PLACE = "sealing-key";
/** The place of the mark that names the current key. */
const SEALING_KEY_CURRENT_PLACE = "sealing-key-current";

/** A sealing keypair as the holder keeps it: the public half its profile
 *  may publish (`handoffSealingKey`) and the private half that opens what is
 *  sealed to it, including an answer sealed to the reply key it signs into an
 *  order it sends. Both are hex with no `0x`, in the SDK's one spelling. */
export interface HeldSealingKey {
    publicKeyHex: string;
    privateKeyHex: string;
}

function sealingKeyKey(holder: WitnessHolder, publicKeyHex: string): string {
    return keptPrefix(holder) + SEALING_KEY_PLACE + ":" + publicKeyHex;
}

function currentMarkKey(holder: WitnessHolder): string {
    return keptPrefix(holder) + SEALING_KEY_CURRENT_PLACE;
}

/** A stored sealing key, checked by the SDK (`isSealingKeyPair`). Null
 *  otherwise. */
function checkedSealingKey(stored: unknown): HeldSealingKey | null {
    if (!stored || typeof stored !== "object") return null;
    const { publicKeyHex, privateKeyHex } = stored as { publicKeyHex?: unknown; privateKeyHex?: unknown };
    return isSealingKeyPair(publicKeyHex, privateKeyHex) ? { publicKeyHex: publicKeyHex as string, privateKeyHex: privateKeyHex as string } : null;
}

/** The public half the current mark names, or null. */
function currentMark(holder: WitnessHolder): string | null {
    const mark = readJsonStorage<unknown>(currentMarkKey(holder), null);
    const publicKeyHex = mark && typeof mark === "object" ? (mark as { publicKeyHex?: unknown }).publicKeyHex : undefined;
    return isCanonicalPublicKey(publicKeyHex) ? publicKeyHex : null;
}

/** What became of a sealing key handed to the store: kept and marked
 *  current; kept and not current (the browser refused the mark's write, or
 *  no mark was asked); or not kept. */
export type SealingKeyKept = "current" | "kept-not-current" | "not-kept";

/** Add a checked key to the holder's set, unless it is kept already. Marks
 *  it current when `markCurrent`. */
function addSealingKey(holder: WitnessHolder, key: HeldSealingKey, markCurrent: boolean): SealingKeyKept {
    const kept = checkedSealingKey(readJsonStorage<unknown>(sealingKeyKey(holder, key.publicKeyHex), null));
    if (!kept && !writeJsonStorage(sealingKeyKey(holder, key.publicKeyHex), key)) return "not-kept";
    if (!markCurrent) return "kept-not-current";
    return writeJsonStorage(currentMarkKey(holder), { publicKeyHex: key.publicKeyHex }) ? "current" : "kept-not-current";
}

/**
 * Keep a sealing key the holder made in this browser, beside its other
 * private entries, and mark it current; given a key it keeps already, mark
 * that key current. The keys it kept before stay kept, and still open what
 * was sealed to them. `not-kept` where no wallet is connected, the pair does
 * not check, or the browser refuses the key's write; `kept-not-current`
 * where the browser kept the key and refused the mark's write.
 */
export function keepSealingKey(holder: WitnessHolder | null | undefined, key: HeldSealingKey): SealingKeyKept {
    const owner = usableHolder(holder);
    const checked = checkedSealingKey(key);
    if (!owner || !checked) return "not-kept";
    return addSealingKey(owner, checked, true);
}

/** Every sealing key the holder keeps in this browser whose pair checks,
 *  the current one first, and which one is current (null when none is
 *  marked, or the marked key is not kept). Empty where no wallet is
 *  connected. */
export function heldSealingKeys(holder: WitnessHolder | null | undefined): { keys: HeldSealingKey[]; current: HeldSealingKey | null } {
    const owner = usableHolder(holder);
    if (!owner) return { keys: [], current: null };
    const prefix = keptPrefix(owner) + SEALING_KEY_PLACE + ":";
    const keys: HeldSealingKey[] = [];
    for (const storageKey of listStorageKeys(prefix)) {
        const key = checkedSealingKey(readJsonStorage<unknown>(storageKey, null));
        if (key && storageKey === sealingKeyKey(owner, key.publicKeyHex)) keys.push(key);
    }
    const mark = currentMark(owner);
    const current = keys.find((k) => k.publicKeyHex === mark) ?? null;
    return { keys: current ? [current, ...keys.filter((k) => k !== current)] : keys, current };
}

/** The current sealing key the holder keeps in this browser; null where it
 *  keeps none marked current or no wallet is connected. */
export function heldSealingKey(holder: WitnessHolder | null | undefined): HeldSealingKey | null {
    return heldSealingKeys(holder).current;
}

/** The kept sealing key whose public half is `publicKeyHex`, current or
 *  not; null where this browser keeps none such for the holder. */
export function heldSealingKeyFor(holder: WitnessHolder | null | undefined, publicKeyHex: string | null | undefined): HeldSealingKey | null {
    if (!publicKeyHex) return null;
    const wanted = publicKeyHex.toLowerCase();
    return heldSealingKeys(holder).keys.find((k) => k.publicKeyHex === wanted) ?? null;
}

/**
 * Remove one sealing key from this browser. What was sealed to it then
 * opens nowhere that keeps no other copy of its private half. Removing the
 * current key leaves no key current. Returns true when it found the key and
 * the key is gone; false when the browser kept it (`removeStorage` reports
 * no refusal, so the key's place is read again).
 */
export function forgetSealingKey(holder: WitnessHolder | null | undefined, publicKeyHex: string): boolean {
    const owner = usableHolder(holder);
    if (!owner || !heldSealingKeyFor(owner, publicKeyHex)) return false;
    const place = sealingKeyKey(owner, publicKeyHex.toLowerCase());
    removeStorage(place);
    if (readJsonStorage<unknown>(place, null) !== null) return false;
    if (currentMark(owner) === publicKeyHex.toLowerCase()) removeStorage(currentMarkKey(owner));
    return true;
}

// ── The holder's export, import and removal ──

/** The format an export names, so an import reads only its own files. It
 *  carries every kept sealing key (`sealingKeys`) and the public half of the
 *  current one (`currentSealingKey`). */
export const KEPT_WITNESS_EXPORT_FORMAT = "figaro-kept-witness-content/2";
/** The earlier format an import still reads: its entries, committed clauses
 *  and captures. It carries no sealing key. */
const KEPT_WITNESS_EXPORT_FORMAT_EARLIER = "figaro-kept-witness-content/1";

/** One exported entry: its place, its bytes and how the holder came by it. */
interface ExportedWitness extends WitnessPlace {
    content: Hex;
    received: boolean;
}

/** Every entry the holder keeps whose bytes check against its reference. */
function heldEntries(holder: WitnessHolder): ExportedWitness[] {
    const prefix = keptPrefix(holder);
    const out: ExportedWitness[] = [];
    for (const key of listStorageKeys(prefix)) {
        const [orderHash, clauseId, stageText, contentRef] = key.slice(prefix.length).split(":");
        const stage = stageOfKeySegment(stageText);
        const checked = checkedEntry(readJsonStorage<unknown>(key, null), contentRef);
        if (!checked || !isBytes32Hex(orderHash) || !isBytes32Hex(clauseId) || stage === null) continue;
        out.push({ orderHash, clauseId, stage, contentRef, content: checked.content, received: checked.received });
    }
    return out;
}

/** One exported committed clause: its place and its clause entry. */
interface ExportedCommittedClause extends CommittedPlace {
    clauseEntry: AgreementClause;
}

/** Every committed clause the holder keeps whose entry checks. */
function heldCommittedClauses(holder: WitnessHolder): ExportedCommittedClause[] {
    const prefix = keptPrefix(holder) + COMMITTED_PLACE + ":";
    const out: ExportedCommittedClause[] = [];
    for (const key of listStorageKeys(prefix)) {
        const [checkoutHash, clauseKey, dataHash] = key.slice(prefix.length).split(":");
        const place = { checkoutHash, clauseKey, dataHash };
        const clauseEntry = isBytes32Hex(checkoutHash) ? checkedClause(readJsonStorage<unknown>(key, null), place) : null;
        if (clauseEntry) out.push({ ...place, clauseEntry });
    }
    return out;
}

/** How many private entries the holder keeps in this browser: its private
 *  witnesses, its private committed clauses, its own credential
 *  presentations, its raw device captures and its sealing keys. */
export function countHeldWitnessContent(holder: WitnessHolder | null | undefined): number {
    const owner = usableHolder(holder);
    return owner
        ? heldEntries(owner).length + heldCommittedClauses(owner).length + heldOwnPresentations(owner).length
            + heldRawCaptures(owner).length + heldSealingKeys(owner).keys.length
        : 0;
}

/**
 * The holder's own export of every private entry it keeps in this browser,
 * as JSON text: the chain, the wallet, each witness's place, bytes and
 * `received` mark (`entries`), each committed clause's place and clause
 * entry (`committed`), each of its own credential presentations with the
 * order, clause and stage it was sent for (`presentations`), each raw device
 * capture with the URI of its
 * pinned artifact (`captures`, `lib/shared/deviceEvidence.ts`), every sealing
 * key pair (`sealingKeys`) and the public half of the current one
 * (`currentSealingKey`, null when none is current). Null where no wallet is
 * connected or it keeps none. The file holds the content, the raw captures,
 * their blinding values and the private half of every sealing key in
 * plaintext, so it opens every order sealed to those keys: it is the
 * holder's to keep.
 */
export function exportKeptWitnessContent(holder: WitnessHolder | null | undefined): string | null {
    const owner = usableHolder(holder);
    const entries = owner ? heldEntries(owner) : [];
    const committed = owner ? heldCommittedClauses(owner) : [];
    const presentations = owner ? heldOwnPresentations(owner) : [];
    const captures = owner ? heldRawCaptures(owner) : [];
    const sealing = heldSealingKeys(owner);
    if (!owner || entries.length + committed.length + presentations.length + captures.length + sealing.keys.length === 0) return null;
    return JSON.stringify({
        format: KEPT_WITNESS_EXPORT_FORMAT,
        chainId: owner.chainId,
        address: owner.address.toLowerCase(),
        entries,
        committed,
        presentations,
        captures,
        sealingKeys: sealing.keys,
        currentSealingKey: sealing.current?.publicKeyHex ?? null,
    }, null, 2);
}

/**
 * Bring an export back into this browser for the holder that made it. The
 * file must name this format, this chain and this wallet; each entry is
 * checked again (its place, and its bytes against its reference; a
 * presentation against its format; a raw
 * capture against the hash it names; a sealing key pair against itself)
 * and kept with its `received` mark. A copy the holder already keeps is never
 * overwritten. Sealing keys the browser lacks are added beside those it
 * keeps, and none is marked current: the current mark stays as it stood,
 * and the holder marks an imported key current by its own act
 * (`keepSealingKey`), since a file proves nothing of who made it. A file in
 * the earlier format (`figaro-kept-witness-content/1`) is read for its
 * entries. Returns how many entries the holder now keeps from the file, how
 * many it leaves out, and the refusal of a file that is not this holder's
 * (no entry is read then).
 */
export function importKeptWitnessContent(
    holder: WitnessHolder | null | undefined,
    text: string,
): { kept: number; dropped: number; refusal: string | null } {
    const owner = usableHolder(holder);
    if (!owner) return { kept: 0, dropped: 0, refusal: "Connect the wallet that exported this file." };
    let parsed: unknown;
    try {
        parsed = JSON.parse(text);
    } catch {
        return { kept: 0, dropped: 0, refusal: NOT_A_FILINGS_EXPORT };
    }
    const file = (parsed && typeof parsed === "object" ? parsed : {}) as {
        format?: unknown; chainId?: unknown; address?: unknown; entries?: unknown; committed?: unknown; presentations?: unknown; captures?: unknown;
        sealingKeys?: unknown;
    };
    if ((file.format !== KEPT_WITNESS_EXPORT_FORMAT && file.format !== KEPT_WITNESS_EXPORT_FORMAT_EARLIER) || !Array.isArray(file.entries)) {
        return { kept: 0, dropped: 0, refusal: NOT_A_FILINGS_EXPORT };
    }
    if (!isSameHolder(file, owner)) {
        return { kept: 0, dropped: 0, refusal: EXPORTED_BY_ANOTHER_HOLDER };
    }
    let kept = 0;
    for (const raw of file.entries) {
        const e = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
        const stage = e.stage;
        if (!isBytes32Hex(e.orderHash) || !isBytes32Hex(e.clauseId) || !isStageNumber(stage)) continue;
        const place = { orderHash: e.orderHash as Hex, clauseId: e.clauseId as Hex, stage, contentRef: e.contentRef as string };
        const checked = checkedEntry({ content: e.content, received: e.received }, place.contentRef);
        if (!checked) continue;
        if (readKeptEntry(owner, place)) { kept += 1; continue; }
        const value = checked.received ? { content: checked.content, received: true } : { content: checked.content };
        if (writeJsonStorage(keptKey(owner, place), value)) kept += 1;
    }
    const committed = Array.isArray(file.committed) ? file.committed : [];
    for (const raw of committed) {
        const e = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
        if (!isBytes32Hex(e.checkoutHash)) continue;
        const place = { checkoutHash: e.checkoutHash as Hex, clauseKey: String(e.clauseKey), dataHash: String(e.dataHash) };
        const clauseEntry = checkedClause({ clauseEntry: e.clauseEntry }, place);
        if (!clauseEntry) continue;
        if (checkedClause(readJsonStorage<unknown>(committedKey(owner, place), null), place)) { kept += 1; continue; }
        if (writeJsonStorage(committedKey(owner, place), { clauseEntry })) kept += 1;
    }
    // The holder's own presentations: a copy it keeps for the place is never
    // overwritten.
    const presentations = Array.isArray(file.presentations) ? file.presentations : [];
    for (const raw of presentations) {
        const e = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
        const place = { orderHash: e.orderHash, clause: e.clause, stage: e.stage };
        const content = checkedPresentationContent({ content: e.content });
        if (!content || !validPresentationPlace(place)) continue;
        const key = presentationKey(owner, place as PresentationPlace);
        if (checkedPresentationContent(readJsonStorage<unknown>(key, null))) { kept += 1; continue; }
        if (writeJsonStorage(key, { content })) kept += 1;
    }
    const captures = Array.isArray(file.captures) ? file.captures : [];
    for (const raw of captures) {
        const uri = raw && typeof raw === "object" ? (raw as { uri?: unknown }).uri : undefined;
        if (typeof uri === "string" && findRetainedRawCapture(owner, uri)) { kept += 1; continue; }
        if (retainRawCapture(owner, raw as RetainedRawCapture)) kept += 1;
    }
    // The sealing keys, kept and never marked current.
    const fileKeys: unknown[] = file.format === KEPT_WITNESS_EXPORT_FORMAT && Array.isArray(file.sealingKeys) ? file.sealingKeys : [];
    for (const raw of fileKeys) {
        const key = checkedSealingKey(raw);
        if (key && addSealingKey(owner, key, false) !== "not-kept") kept += 1;
    }
    return { kept, dropped: file.entries.length + committed.length + presentations.length + captures.length + fileKeys.length - kept, refusal: null };
}

/** Remove from this browser every private entry the holder keeps, its
 *  witnesses, its committed clauses, its own credential presentations, its
 *  raw device captures and every
 *  sealing key. Returns how many entries it deletes. The content is then
 *  gone from this browser: its export, where the holder made one, is the
 *  copy left, and an order sealed to a removed key opens nowhere that keeps
 *  no other copy of it. */
export function forgetHeldWitnessContent(holder: WitnessHolder | null | undefined): number {
    const owner = usableHolder(holder);
    // The current mark is a storage entry and no private entry: not counted.
    const marked = owner !== null && readJsonStorage<unknown>(currentMarkKey(owner), null) !== null;
    return forgetHolderEntries(KEPT_WITNESS_STORAGE_KEY, holder) - (marked ? 1 : 0) + forgetHeldRawCaptures(holder);
}

/** The content a party holds for one attestation, checked against its
 *  `contentRef` by the reader that supplies it; null where it holds none.
 *  `heldWitnessReader` builds one for a holder; the evidence file and the
 *  audit page take any reader of this shape. */
// lint-allow-duplicate-symbol: the type of the reader heldWitnessReader builds, beside that function
export type HeldWitnessReader = (place: {
    orderHash: string;
    clauseId: string;
    stage: number;
    contentRef: string;
}) => { content: `0x${string}`; values: Record<string, unknown> | null; received?: boolean } | null;
