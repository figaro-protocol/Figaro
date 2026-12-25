/** Semantic-model union types — the runtime semantic layer's canonical
 *  taxonomy for truth class, scope, and roles. */

import type { FieldSpec } from "@figaro-protocol/sdk/clauses";
import type { PartyRole } from "@/lib/core/walletProcessQueries";
import type { ResolutionUniverse } from "@figaro-protocol/sdk";

type TruthClass =
    | "protocol-enforced"
    | "protocol-derived"
    | "process-design-declared"
    | "indexer-derived"
    | "ui-local";

type ScopeType = "process-design" | "process" | "order" | "mechanism";

interface SemanticSource {
    truthClass: TruthClass;
    sourceLabel: string;
    referenceId?: string;
}

interface ResolveProcessCapabilityAction {
    executionType: "transaction";
    kind: "resolve-process";
    processId: string;
}

interface RegisterSellerCapabilityAction {
    executionType: "transaction";
    kind: "register-member";
}

interface UpdateMemberProfileCapabilityAction {
    executionType: "transaction";
    kind: "update-member-profile";
}

interface WithdrawSellerDepositCapabilityAction {
    executionType: "transaction";
    kind: "withdraw-member-deposit";
}

/** Generic runtime attestation — one descriptor for every runtime-attestable
 *  clause; the engine names no clause. Two modes, told apart by the presence
 *  of `ladderField` + `eventCode`:
 *  - LADDER (process-log clause): the party advances the clause's enum ladder;
 *    the executor builds content = `{ [ladderField]: eventCode }`.
 *  - WITNESS (a clause declaring `spec.stages[stage]`): the party files a
 *    runtime witness (temperature reading, measured grams, detected band);
 *    values arrive as `CapabilityExecutionInput` from the rail's generic form
 *    and encode against the declared stage's fields. Repeatable while the
 *    order is active. */
export interface SubmitClauseAttestationCapabilityAction {
    executionType: "transaction";
    kind: "submit-clause-attestation";
    orderHash: string;
    /** The clause key the agreement committed — the hash of the spec without
     *  its `block`; the executor encodes and keys the attestation from exactly that
     *  spec, never another spec of the same name. */
    clauseKey: string;
    /** The on-chain uint8 stage — the enum ordinal for a ladder, the declared
     *  `spec.stages` key for a witness. */
    stage: number;
    /** LADDER mode only: the enum stage CODE — content = `{ [ladderField]: eventCode }`. */
    eventCode?: string;
    /** LADDER mode only: the spec field holding the enum ladder. */
    ladderField?: string;
    /** RE-ASSERT mode: the attestation re-asserts the committed clause —
     *  content is OMITTED on the wire so the coordinator's `content ??
     *  clauseData` default applies (the exact committed bytes; contentRef =
     *  keccak of them). No form, no ladder. */
    reasserts?: boolean;
    /** WHICH party attests. Ladders and witness stages surface to BOTH
     *  parties — each party's ladder is its own log, and who must witness is
     *  never engine policy (sufficiency is derived at read time against the
     *  committed policy). */
    party: PartyRole;
}

/** The buyer's attestation of the agreement FORMAT's provenance leaf — the
 *  reserved key (`PROVENANCE_LEAF_KEY`), not a clause: its clause data is
 *  `provenanceLeafBytes(agreementHash, processDesignHash)` and its content
 *  reference their hash. Filed while the process is open, like every
 *  attestation. */
export interface AttestProvenanceLeafCapabilityAction {
    executionType: "transaction";
    kind: "attest-provenance-leaf";
    orderHash: string;
    /** The agreement's `provenance`: the registered agreement the order
     *  instantiated, and the process design hash of its registered process design. */
    agreementHash: `0x${string}`;
    processDesignHash: `0x${string}`;
    party: "buyer";
}

/** A capability that opens a chooser of complete capabilities, each executed
 *  on its own by its own submit — the card is never executed itself. One
 *  party's re-assert card on one order carries a choice per committed clause
 *  that party has not yet re-asserted: the coordinator attests one clause
 *  per call, so each choice is one deliberate transaction. */
interface ChooseCapabilityAction {
    executionType: "choice";
    kind: "choose-capability";
    choices: CapabilityModel[];
}

interface PrototypeCapabilityAction {
    executionType: "prototype";
    kind: string;
}

export type CapabilityActionDescriptor =
    | ResolveProcessCapabilityAction
    | RegisterSellerCapabilityAction
    | UpdateMemberProfileCapabilityAction
    | WithdrawSellerDepositCapabilityAction
    | SubmitClauseAttestationCapabilityAction
    | AttestProvenanceLeafCapabilityAction
    | ChooseCapabilityAction
    | PrototypeCapabilityAction;

interface RegisterSellerCapabilityInput {
    kind: "register-member";
    metadataURI?: string;
}

interface UpdateMemberProfileCapabilityInput {
    kind: "update-member-profile";
    metadataURI?: string;
}

interface WithdrawSellerDepositCapabilityInput {
    kind: "withdraw-member-deposit";
}

/** Values a party filled into a witness capability's generic form — keyed by
 *  the declared stage's field names, validated off-chain before encoding. */
interface SubmitClauseAttestationCapabilityInput {
    kind: "submit-clause-attestation";
    values: Record<string, unknown>;
}

export type CapabilityExecutionInput =
    | RegisterSellerCapabilityInput
    | UpdateMemberProfileCapabilityInput
    | WithdrawSellerDepositCapabilityInput
    | SubmitClauseAttestationCapabilityInput;

export interface CapabilityModel {
    id: string;
    label: string;
    /** The order this capability acts on, named for its reader (position on
     *  the process chain and seller): the buyer holds a card per order of
     *  its process, and the rail renders this under the label. */
    orderLabel?: string;
    /** The raw enum stage/band CODE for a clause-attestation capability (e.g.
     *  "prep-started", "zone-wifi"). Stable across label changes — surfaced as a
     *  `data-event-code` attribute so a test (or any consumer) can target a
     *  specific stage's button without depending on the humanized `label`. */
    eventCode?: string;
    actionKind: string;
    action: CapabilityActionDescriptor;
    /** Fields the party fills BEFORE executing (a witness stage's declared
     *  field set) — the rail renders them through the one generic FieldControl
     *  and passes the values as `CapabilityExecutionInput`. Absent for
     *  one-click capabilities (ladder stages, resolve). */
    inputFields?: readonly FieldSpec[];
    mechanismId: string;
    scopeType: ScopeType;
    scopeId: string;
    preconditions: string[];
    riskLabel?: string;
    writeTarget?: string;
    uiPriority?: number;
    prototype?: boolean;
    source: SemanticSource;
}

export interface EconomicBreakdownValue {
    label: string;
    amount: bigint;
    source: SemanticSource;
}

export interface EconomicBreakdownModel {
    scopeType: ScopeType;
    scopeId: string;
    lockedBond?: EconomicBreakdownValue;
    settledAvailable?: EconomicBreakdownValue;
    typedOutputs: EconomicBreakdownValue[];
    downstreamReferencedAmount?: EconomicBreakdownValue;
}

export interface OrderNodeModel {
    orderId: string;
    processId: string;
    buyer: `0x${string}`;
    seller: `0x${string}`;
    currency?: `0x${string}`;
    payment: bigint;
    state: string;
    /** The bytes32 order hashes this order follows, from its agreement's
     *  topology leaf; `[]` when the leaf is empty, `null` when the edges are
     *  unknown (the agreement absent, unread, or carrying no leaf). */
    follows: string[] | null;
    /** The order's committed checkout hash — lets consumers load the
     *  agreement and read its clauses (e.g. a courier handoff's
     *  proximity-policy band). */
    checkoutHash: `0x${string}`;
    /** The path whose contract emitted the order's commit (`Order.path`),
     *  where the read derived it. */
    path?: ResolutionUniverse;
    capabilities: CapabilityModel[];
    resolutionBreakdown?: EconomicBreakdownModel;
}

export interface ProcessModel {
    processId: string;
    /** The chain's root (`isProcessRoot`); null when the read holds no root. */
    rootOrderId: string | null;
    currency?: `0x${string}`;
    /** The root order's committed modality: the value of the field a
     *  committed clause's spec marks (`block.runtime.modality`), surfaced by
     *  the builder so the order page can show it without reading a clause
     *  itself. Null when no committed clause marks one. */
    rootModality?: string | null;
    orders: OrderNodeModel[];
    capabilities: CapabilityModel[];
    /** True when an order of the process was committed on the batch path.
     *  The two paths share no state, so the whole process is then on the
     *  batch path: FigaroCore and the attestation coordinator do not know
     *  it, and this frontend derives no capability for it. */
    onBatchPath: boolean;
}
