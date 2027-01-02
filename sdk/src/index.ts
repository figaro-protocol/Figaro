/**
 * @figaro-protocol/sdk — Agent SDK for Figaro Protocol
 *
 * Standalone TypeScript SDK for reading, analyzing, and proposing
 * Figaro transactions. Works with any ECDSA signing key — human wallets
 * or autonomous agent keys. FigaroCore verifies parties by ECDSA recovery
 * alone, so buyer and seller are always externally-owned accounts;
 * contract wallets (Safe, ERC-1271) cannot hold the role directly.
 *
 * @example
 * ```ts
 * import { fetchCoreEvents, reconstruct, buildCommitment, calculateBonds } from "@figaro-protocol/sdk";
 *
 * // 1. Fetch events
 * const events = await fetchCoreEvents(client, addresses, 0n);
 *
 * // 2. Reconstruct state
 * const processes = reconstruct(events);
 *
 * // 3. Calculate bonds
 * const bonds = calculateBonds(runningTotal, payment);
 *
 * // 4. Build commitment
 * const { typedData } = buildCommitment({ ... }, domain);
 * ```
 */

// ABIs
export {
    CORE_ABI, ATTESTATION_COORDINATOR_ABI, BATCH_VERIFIER_ABI,
    // Commitment struct tuple — a core primitive, used by composition-layer
    // contract ABIs that take a Commitment as a calldata arg.
    COMMITMENT_TUPLE,
} from "./abis.js";
export { KEY_REGISTRY_ABI, CLAUSE_KIND, AGREEMENT_KIND, PROCESS_DESIGN_KIND, MEMBERS_REGISTRY_ABI } from "./registries/abis.js";
export { WITNESS_SWAP_AND_COMMIT_COORDINATOR_ABI, SWAP_FUNDING_TUPLE } from "./composability/abis.js";
export { ERC20_ABI, PROOF_GATEWAY_ABI } from "./outside/abis.js";

// A deployed contract's code against a release's build
export { codeDigests, linkExpectation, maskImmutables, splitMetadata, statedValue, DEPLOYMENT_LINKS, STATED_CONSTANTS } from "./releaseCode.js";
export type { CodeDigests, CodeRange, LinkExpectation, MetadataSplit, StatedValue } from "./releaseCode.js";

// Swap-funded bond legs (WitnessSwapAndCommitCoordinator's off-chain half)
export {
    DISABLED_SWAP_FUNDING_LEG,
    SWAP_FUNDING_BIGINT_FIELDS,
    SWAP_WITNESS_PERMIT_TYPES,
    SWAP_WITNESS_ROLE,
    buildSwapWitnessTypedData,
    readSwapCoordinatorContracts,
    type SwapCoordinatorContracts,
    type SwapFundingLeg,
    type SwapWitnessTypedDataArgs,
} from "./swapFunding.js";
export {
    EV_ORDER_COMMITTED,
    EV_ORDER_SELLER,
    EV_ORDER_RESOLVED,
    EV_PROCESS_RESOLVED,
    EV_ATTESTATION,
} from "./abis.js";

// Types
export type {
    Hex,
    Address,
    Order,
    Process,
    OrderCommittedEvent,
    OrderResolvedEvent,
    ProcessResolvedEvent,
    AttestationEvent,
    Commitment,
    EIP712Domain,
    FigaroAddresses,
    BondBreakdown,
    ResolutionBreakdown,
} from "./types.js";
export type { AgentProcessContext, AgentOrderContext } from "./agent/context.js";
export type {
    ClauseRegisteredEvent,
    ClauseWithdrawnEvent,
    MemberRegisteredEvent,
    MemberWithdrawalRequestedEvent,
    ProcessDesignRegisteredEvent,
    ProcessDesignWithdrawnEvent,
    AgreementRegisteredEvent,
    AgreementWithdrawnEvent,
    RegisteredClause,
    RegisteredMember,
    RegisteredProcessDesign,
    AgreementBinding,
} from "./registries/types.js";
export {
    OrderState,
    isOrderOpen,
    orderStateOf,
    hexEqual,
    isBytes32Hex,
    isAddressHex,
    isBytesHex,
    errorMessage,
    bigintAsDecimal,
    isDecimalIntegerString,
    isDecimalAmountString,
    isPlainRecord,
} from "./types.js";
export { addressesFromDeploymentRecord, type FigaroDeploymentRecord } from "./deploymentRecord.js";
export { sleep } from "./sleep.js";

// Event parsers
export {
    parseOrderCommittedLogs,
    parseOrderResolvedLogs,
    parseProcessResolvedLogs,
    parseAttestationLogs,
    fetchCoreEvents,
    fetchProcessesResolved,
    fetchAttestationRecords,
    tagAttestationUniverses,
    decodeLogs,
    fetchLogsChunked,
    DEFAULT_LOG_CHUNK_SIZE,
    type DecodedLog,
    type LogPosition,
    logReadRetry,
    ForeignLogError,
    PRUNED_HISTORY_ATTEMPTS,
    RATE_LIMIT_ATTEMPTS,
    type LogReadRetryKind,
    readProcessState,
    type ProcessChainState,
    type ProcessReadOptions,
    type ProcessStateReader,
    type ProcessResolvedState,
    type ResolutionUniverse,
    type UniverseAttestationEvent,
} from "./events.js";

// Cross-endpoint log agreement — divergent public-RPC answers made checkable
export {
    checkEndpointLogAgreement,
    fetchEndpointLogAgreement,
    logPlace,
} from "./logAgreement.js";
export type {
    EndpointLogSet,
    EndpointLogCount,
    EndpointLogAgreementVerdict,
    EndpointLogAgreementReport,
    EndpointClient,
} from "./logAgreement.js";

// State reconstruction
export { reconstruct, Topology, isProcessRoot } from "./state.js";
export type { CoreEvents } from "./state.js";

// Discovery — the cold-start catalog (clauses, members, process designs)
export {
    clauseKeyPreimage,
    computeClauseKey,
    parseKeyRegistryLogs,
    parseClauseRegistryLogs,
    parseMembersRegistryLogs,
    parseProcessDesignRegistryLogs,
    parseAgreementRegistryLogs,
    fetchDiscoveryEvents,
    reconstructDiscovery,
    DiscoveryGraph,
} from "./discovery.js";
export type {
    DiscoveryEvents,
    ClauseRegistryEvents,
    MembersRegistryEvents,
    ProcessDesignRegistryEvents,
    AgreementRegistryEvents,
} from "./discovery.js";

// Commitment builder
export {
    COMMITMENT_TYPES,
    COMMITMENT_TYPEHASH,
    buildDomain,
    generateSalt,
    computeDeadline,
    readChainTimestamp,
    fetchRunningTotal,
    buildCommitment,
    buildCommitmentSafe,
    hashCommitmentStruct,
    verifyCommitmentSignature,
    RESOLVE_PROCESS_TYPES,
    verifyResolveProcessSignature,
    hashResolveProcess,
    computeCommitmentProcessId,
    computeOrderHash,
    orderToCommitment,
    restoreSignedProcessId,
    ZERO_BYTES32,
    isNewProcessId,
    ZERO_PROCESS_ID,
} from "./commitments.js";
export type { CommitmentDomain, CommitmentParams } from "./commitments.js";

// Bond calculator
export {
    calculateBonds,
    calculateResolution,
    calculateRootApproval,
    calculateSubOrderApproval,
    assertApprovalCoversBond,
} from "./bonds.js";

// Chain gas ceilings — per-process resolve cap + per-block commit landing rate.
// A process grown past the resolve cap can never resolve; every commit path
// checks this client-side because FigaroCore cannot (the agreements are off-chain).
export {
    maxOrdersResolvableForGasLimit,
    maxCommitsLandableForGasLimit,
    maxOrdersResolvablePerProcess,
    maxCommitsLandableInOneBlock,
    readProcessResolveCapacity,
    assertOrderFitsResolveCap,
} from "./gasCeilings.js";
export type { ProcessResolveCapacity, ResolveCapReader } from "./gasCeilings.js";
export { commitAndResolveGasOfOrder } from "./gasCeilings.js";

// What became of a sent transaction (./minedTransaction.ts).
export { minedTransaction } from "./minedTransaction.js";
// The order fee (./orderFee.ts; docs/DESIGN_DECISIONS.md § 62).
export {
    ORDER_FEE_GAS_DIVISOR,
    ORDER_FEE_RECIPIENT_GAS,
    ORDER_FEE_SHARES,
    FOUNDER_BY_CHAIN,
    founderOf,
    MULTICALL3_ADDRESS,
    MULTICALL3_ABI,
    orderFee,
    orderFeeShares,
    orderFeeBundle,
    coreCommittingCall,
    planOrderFee,
    orderFeePaidIn,
    type OrderFeeUnread,
    orderFeeBundleIn,
    isEthTransfer,
    readBaseFee,
    readProcessDesigner,
    commitWithOrderFee,
} from "./orderFee.js";
// Paying for an order on the batch path (./orderPayment.ts).
export {
    BATCH_LANDING_ABI,
    DELEGATIONS_PARAMETERS,
    DELEGATION_FRAMEWORK,
    DELEGATION_ROOT_AUTHORITY,
    ETH_ALLOWANCE_PERMISSION,
    EXECUTIONS_PARAMETERS,
    batchOrderCost,
    batchOrderFeesPaidIn,
    delegationTypedData,
    grantsOrderAllowance,
    orderAllowanceRequest,
    requestOrderAllowance,
    signOrderAllowance,
} from "./orderPayment.js";
export type { BatchCommit, BatchOrderCost, BatchOrderFeesPaid, ExecutionPermissionRequest, UnsignedDelegation, WalletRpc } from "./orderPayment.js";
export type { OrderFeeRole, OrderFeePaid, OrderFeeBundleCalls, OrderFeeRecipients, OrderFeeShare, OrderFeeQuote, ProcessDesigner, ProcessDesignerReader, Call3Value, CommittingCall, OrderFeePlanClient } from "./orderFee.js";

// A failed read: the contract's refusal, by kind, or the read's own failure.
export { contractRefusal } from "./contractRefusal.js";
export type { ContractRefusal } from "./contractRefusal.js";

// Held values — which values of an enum field a chain holds, read from the
// contracts a spec's `block.checkout.heldValues` hint names, by the reader
// its standard registers (an open registry keyed by standard, never by clause).
export {
    parseHeldValuesHint,
    readHeldValues,
    readHeldValuesOutcome,
    registerHeldValuesReader,
    specHeldValues,
} from "./heldValues.js";
export type {
    HeldValues,
    HeldValuesContractRead,
    HeldValuesHint,
    HeldValuesHintParse,
    HeldValuesOutcome,
    HeldValuesReadContext,
    HeldValuesReader,
} from "./heldValues.js";

// Credential presentations — the counterparty's check of a presentation made
// for one order against the request the parties signed, by the verifier a
// builder registers for the request's standard (an open registry keyed by
// standard, never by clause; the SDK registers none).
export {
    checkAgreementPresentations,
    checkPresentation,
    makePresentationAttachments,
    presentationChallenge,
    presentationRequestsOf,
    registerPresentationVerifier,
} from "./presentation.js";
export type {
    AgreementPresentationOutcome,
    AgreementPresentationRequest,
    OrderPresentationContext,
    PresentationAttachment,
    PresentationChallenge,
    PresentationCheckInput,
    PresentationMaker,
    PresentationOutcome,
    PresentationShown,
    PresentationVerifier,
    PresentationVerifierResult,
} from "./presentation.js";
// One presentation verifier a builder may register: SD-JWT VC, selective
// disclosure and not zero knowledge. The SDK does not register it.
export { SD_JWT_VC_FORMAT, SD_JWT_VC_STANDARD, sdJwtVcVerifier, verifySdJwtVcPresentation } from "./sdJwtVc.js";
export type { SdJwtVcVerifierOptions } from "./sdJwtVc.js";

// The token report — what a token's own contract can do to a bond (an upgrade
// storage key, a pause, a fee on transfer, a guessed blocklist, a call to an
// account's code on a transfer), read from that contract on the chain with no
// list of tokens.
export {
    BLOCKLIST_SIGNATURES,
    ERC1820_REGISTRY,
    HOLDER_CALL_PROBE_CODE,
    HOLDER_CALL_PROBE_TOPIC,
    UPGRADE_STORAGE_KEYS,
    codePushes,
    readStorageWord,
    readTokenReport,
} from "./tokenReport.js";
export type {
    TokenFinding,
    TokenProperty,
    TokenReport,
    TokenReportClient,
    TokenReportProbe,
    UpgradeStorageName,
} from "./tokenReport.js";

// Agreement + merkle root + inclusion proofs + the canonical-JSON convention
export {
    canonicalize,
    canonicalContentHash,
    computeClauseLeaf,
    computeCheckoutHash,
    agreementLeaves,
    buildSignedClauseInclusionProof,
    buildProvenanceInclusionProof,
    computeProvenanceLeaf,
    provenanceLeafBytes,
    provenanceContentRef,
    provenanceLeafAttestation,
    decodeProvenanceContent,
    PROVENANCE_LEAF_KEY,
    PROVENANCE_LEAF_LABEL,
    computeTopologyLeaf,
    topologyLeafBytes,
    topologyContentRef,
    TOPOLOGY_LEAF_DOMAIN,
    TOPOLOGY_LEAF_LABEL,
    verifyInclusionProof,
    getClauseDataBytes,
    hashClauseData,
    withholdClauseContent,
    // A private set's field tree, and one field of it disclosed alone.
    FIELD_LEAF_DOMAIN,
    FIELD_LEAF_LABEL,
    FIELD_BLINDING_DOMAIN,
    FIELD_BLINDING_LABEL,
    FIELD_TREE_DOMAIN,
    FIELD_TREE_LABEL,
    clauseFieldBlinding,
    clauseFieldLeaf,
    clauseFieldTree,
    discloseClauseField,
    verifyClauseFieldDisclosure,
    verifyClauseFieldInAgreement,
} from "./agreement.js";
export type { Agreement, AgreementProvenance, AgreementClause, ClauseFieldDisclosure, ClauseFieldTree } from "./agreement.js";

// Prototype-pollution defense for parsed envelopes
export { safeJsonFromResponse, safeJsonParse, strippingReviver, type SafeJsonResponse } from "./safeJson.js";
// Whether fetched bytes are the content an IPFS URI names
export {
    DEFAULT_PIN_SERVICE_INTERFACE,
    PIN_STATUS_INTERVAL_MS,
    PIN_STATUS_READS,
    nodePublisher,
    pinServiceInterface,
    pinServiceInterfaces,
    registerPinServiceInterface,
    type AddAnswer,
    type AddressPinner,
    type ContentPublisher,
    type PinServiceAccess,
    type PinServiceInterface,
} from "./contentPublishers.js";
export { checkContentAddress, cidOfUri, parseIpfsUri, type ContentAddressCheck } from "./contentAddress.js";
// The protobuf encoders and the varint reader the content address is computed with
export { lengthDelimited, readVarint, varint } from "./contentAddress.js";
// The one size-capped read of a response body, and the walk over the IPFS gateways
export { readCappedBytes, IPFS_GATEWAY_TIMEOUT_MS, MAX_IPFS_DOCUMENT_BYTES } from "./cappedRead.js";
export { documentFailureText, fetchIpfsBytes, readDocumentAt, walkDocumentAddresses } from "./cappedRead.js";
export type { DocumentAnswer, DocumentReadOptions } from "./cappedRead.js";
// The one bounded-concurrency walk over a list of reads
export { forEachConcurrently } from "./boundedConcurrency.js";
export {
    type Anchored,
    anchorClauseSpec,
    anchorProcessDesign,
    anchorRegisteredAgreement,
    hydrateProcessDesign,
    anchorAgreement,
    anchorAttestationContent,
    deriveAnchored,
} from "./anchored.js";
export { anchorClauseSpecAtUri, clauseSpecView, clauseSpecViewAtUri } from "./clauseSpecAtUri.js";

// Agreement + process design projection (the reference tooling's rules for collecting the data a party signs)
export {
    assertAgreementSignable,
    assertPublicClauseValues,
    assertPublicFormAnswerable,
    buildProcessDesign,
    composeOrderAgreement,
    buildOrderAgreement,
    parseProjectionHints,
    pinnedAgreement,
    readBlockHints,
    readProjectionHints,
    isKnownCombine,
    publicForm,
    serializeProcessDesign,
    composeAuthoredAgreement,
    composeAuthoredAgreements,
    composeAuthoredProcessDesign,
    fillDeployTimeToken,
    deployTimeTokenOf,
    specDeclaresDesignFill,
    specHasPrivateField,
    specCatalogFills,
    specCatalogueMeasures,
    specProfileFills,
    specIsProcessLog,
    specIsProcessDesignScoped,
    specDesignFills,
    specPricedLines,
    specMarkedFields,
    specEndpoints,
    specDataSources,
    readDataSources,
    specCheckoutDerivations,
    specDenominationPinField,
    parseFieldNameMark,
    warnProcessLogFillsTrap,
    validateCommitmentAgreement,
    validatePublicFormAgreement,
    followedOrderIssues,
    freshBlindingHex,
    withFreshBlinding,
    withClauseBlinding,
    withPrivateFieldTree,
} from "./projection.js";
export type {
    CommitmentAgreementIssue,
    OrderAgreement,
    CatalogueMeasure,
    PricedLinesMark,
    TimeWindowMark,
    EndpointsMark,
    DerivationInput,
    CheckoutDerivation,
    FollowedOrderRead,
    ProjectionHints,
    BlockHintsReading,
    ProjectionSpecView,
    SpecSource,
    ProcessOrderNode,
    BuiltProcessDesign,
    AuthoredAgreement,
} from "./projection.js";

// The ONE process design → orders walk (+ the generic topology math under it)
export {
    planProcessOrders,
    reconstructOrdersFromProcessDesign,
} from "./reconstructOrders.js";
export type {
    PlannedProcessOrder,
    ReconstructNodeSpec,
    ReconstructParams,
    ReconstructedOrder,
} from "./reconstructOrders.js";
export { topologicalOrder, depthsOverParents } from "./topology.js";

// Checkout planning — fill-where-composed clause writers, the sub-order
// seller plan, live contributor pricing, the rate-quantity-source registry
export {
    profileValuesFor,
    fillCatalogueMeasures,
    derivePricedFields,
    fillClassClauses,
    fillProfileClauses,
    fillPricedLines,
    readPricedLines,
    pricedLinesSum,
    readUtilityTokenPin,
    readUtilityTokenPins,
    designClauseSets,
    fillDerivedClauses,
    fillCheckoutDerivations,
    registerCheckoutDerivation,
    getRateQuantityResolver,
    listRateQuantitySources,
    mechanicallyFilledFieldNames,
    buyerFieldNames,
    fillBuyerFields,
    BuyerFieldsError,
    missingCatalogueMeasures,
    planSubOrderSellers,
    registerRateQuantitySource,
    CHECKOUT_QUANTITY_SOURCE,
    resolveSubOrderPricing,
    listedPriceInSmallestUnit,
} from "./checkoutPlan.js";
export type {
    ProcessDesignCheckoutLineItem,
    BuyerFieldSet,
    BuyerFieldValues,
    BoundProcessDesignPlanInput,
    MissingCatalogueMeasure,
    PricingCatalog,
    RateQuantityContext,
    RateQuantityResolver,
    SubOrderPricing,
    PricedLine,
    CheckoutDerivationInputs,
    CheckoutDerivationRule,
} from "./checkoutPlan.js";

// Process design identity (the process design key in the list of keys + derived slug) + the process design
// shape and its accessors (topology parents, composed clause keys) + the
// authoring resolver (clause names in a source document → clause keys)
export {
    processDesignHashOf,
    deriveProcessDesignSlug,
    processDesignFollows,
    ProcessDesignRefusedError,
    rootAgreementOf,
    processDesignComposedClauseKeys,
    agreementHashOf,
    agreementClauseLeaves,
    buildRegisteredClauseInclusionProof,
    boundAgreement,
    agreementClauses,
    agreementLeafBytes,
    processDesignLeaves,
    PROCESS_LEAF_DOMAIN,
    PROCESS_LEAF_DOMAIN_LABEL,
    computeProcessLeaf,
    buildAgreementInclusionProof,
    assertNotReservedKey,
    PROCESS_DESIGN_CLAUSES_LEAF_KEY,
    PROCESS_DESIGN_CLAUSES_LEAF_LABEL,
    resolveAuthoredClauseKeys,
} from "./process.js";
export type {
    ProcessDesign,
    ProcessDesignFaqEntry,
    ProcessDesignAgreement,
    RegisteredAgreement,
    HydratedProcessDesign,
    AuthoredSpecSet,
} from "./process.js";

// Member profile document — the identity envelope pinned to
// MembersRegistry.metadataURI (discovery hands you the URI; this is the
// natural next call). Types + strict/lenient parsers + the agent-service
// projection.
export {
    parseMemberProfileDocument,
    tryParseMemberProfileDocument,
    projectAgentServices,
    checkSellerBindsProcessDesign,
    acceptedPaths,
    bindingIdOf,
    profileRelayUrl,
    profileSealingKey,
    RELAY_SERVICE_KEY,
} from "./memberProfile.js";
export type {
    MemberProfileMetadata,
    AcceptedTokenMetadata,
    MemberBrandingMetadata,
    MemberAgentServices,
    MemberAssetReferences,
    CoSellerBinding,
    ProcessDesignBindingRecord,
    BuyerProcessDesignSubscription,
    AgentServiceInfo,
    MemberProfileReader,
    ProcessDesignBindingCheck,
} from "./memberProfile.js";
export type { MemberSealingKey } from "./handoff/sealingKey.js";

// Member catalog document — the volatile item list pinned to
// MemberProfileMetadata.catalogURI. Types + strict parser.
export { parseMemberCatalogDocument } from "./memberCatalog.js";
export type {
    UnitSystem,
    CatalogItemMetadata,
    MemberCatalogMetadata,
} from "./memberCatalog.js";

// THE TWO MECHANISMS AND THEIR NASH EQUILIBRIA, stated once — sdk/src/equilibrium.json: the bonds,
// the payoffs, the outcome table, the deterrent gap, and the hypotheses every
// comparison carries. The paper owns the theorem; THEORY.md binds these
// figures to the Core's transfers; the Lean file proves the inequalities
// over the same table; pages render numbers from here, never retype them.
import equilibrium from "./equilibrium.json" with { type: "json" };
export const KERNEL_EQUILIBRIUM = equilibrium;

