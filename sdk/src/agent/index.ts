/**
 * @figaro-protocol/sdk/agent — Agent Coordination Layer
 *
 * Stateful agent loop on top of @figaro-protocol/sdk primitives.
 * Provides: sync → analyze → propose → (approve) → execute.
 *
 * @example
 * ```ts
 * import { FigaroContext, proposeActions, ActionQueue, executeAction } from "@figaro-protocol/sdk/agent";
 *
 * // 1. Sync
 * const ctx = new FigaroContext(publicClient, addresses);
 * await ctx.sync();
 *
 * // 2. Analyze + propose
 * const process = ctx.getProcess(processId)!;
 * const actions = proposeActions(process, myAddress);
 *
 * // 3. HITL flow
 * const queue = new ActionQueue<{ bindingId?: string; party?: string }>();
 * queue.enqueueAll(actions.map((action) => ({
 *   action,
 *   approvalContext: { bindingId: "binding:my-seller:local-anvil", party: "seller" },
 * })));
 * const approved = queue.approve(1);
 *
 * // 4. Execute (resolve-process is self-contained; commit/attest take inputs)
 * const result = await executeAction(walletClient, publicClient, addresses, approved.action);
 * queue.markExecuted(1, result.hash);
 * ```
 */

// Context provider
export { FigaroContext, buildAgentContext } from "./context.js";
export type { SyncResult } from "./context.js";

// Action proposer
export { proposeActions, proposeInitiations, filterActions } from "./proposer.js";
export type {
    ActionType,
    ProposedAction,
    InitiateProcessAction,
    ResolveProcessAction,
    AttestAction,
} from "./proposer.js";

// HITL gateway
export { ActionQueue } from "./hitl.js";
export type {
    QueueEnqueueItem,
    QueueEnqueueOptions,
    QueueItem,
    QueueItemStatus,
} from "./hitl.js";

// Autonomous gateway
export {
    resolveProcess,
    attestAsSeller,
    prepareAttestationContent,
    attestAsBuyer,
    executeAction,
} from "./autonomous.js";
export type { TxResult, AttestationArgs, ActionResult, ExecuteActionConfig, ActionExecutionInputs } from "./autonomous.js";

// Coordination channel + offer envelope (the two-party origination transport)
export {
    serializeCommitmentPayload,
    deserializeCommitmentPayload,
    MAX_COMMITMENT_PAYLOAD_BYTES,
    payloadOverLimit,
    InProcessChannel,
} from "./coordination.js";
export type { CommitmentPayload, CoordinationChannel, OfferHandler, PricedField, QuoteRequestTerms } from "./coordination.js";

// The offer sealed on every channel below: sealed to the seller's published
// key, the answer sealed to the buyer's reply key or published key, and
// nothing sent to a counterparty that publishes no key.
export {
    prepareOffer,
    answerOffer,
    answerRefusalText,
    MAX_OFFER_WIRE_BYTES,
} from "./sealedOffer.js";
export type {
    AnswerKey,
    BuyerProfileRefusal,
    OfferAnswer,
    OfferResponderOptions,
    OfferSealing,
    OfferSendOptions,
    PreparedOffer,
    ReplyKeyTypedData,
} from "./sealedOffer.js";

// HTTP transport — the first real (off-process) CoordinationChannel
export {
    HttpChannel,
    postOffer,
    makeHttpOfferResponder,
    didWebEndpointResolver,
    readCappedResponseText,
    postToEndpoint,
} from "./httpChannel.js";
export type {
    EndpointResolver,
    HostLookup,
    HttpChannelOptions,
    OfferPostOptions,
    HttpOfferResponse,
    DidWebResolverOptions,
} from "./httpChannel.js";

// A2A transport — the Agent2Agent-shaped CoordinationChannel (same seam,
// A2A wire): the offer, sealed, rides as an A2A message's data part.
export {
    A2aChannel,
    makeA2aOfferResponder,
    a2aMessageFromWire,
    wireFromA2aMessage,
} from "./a2aChannel.js";
export type {
    A2aChannelOptions,
    A2aMessage,
    A2aOfferResponse,
    A2aPart,
} from "./a2aChannel.js";

// Bitchat transport — the same seam over Bitchat's binary packet format: the
// builder supplies the link to a Bitchat client and the address-to-peer map.
export {
    BitchatChannel,
    serveBitchatOffers,
    encodeBitchatPacket,
    decodeBitchatPacket,
    fragmentBitchatPacket,
    BitchatReassembler,
    BitchatFrameError,
    BITCHAT_FRAGMENT_TYPE,
    BITCHAT_ASSIGNED_TYPES,
    BITCHAT_MAX_FRAGMENTS,
    MAX_BITCHAT_OFFER_PACKET_BYTES,
} from "./bitchatChannel.js";
export type {
    BitchatChannelOptions,
    BitchatEndOptions,
    BitchatPacket,
    BitchatPeerDirectory,
    BitchatRefusal,
    BitchatTransport,
} from "./bitchatChannel.js";

// Process design instantiation + origination handshake + the two loops
export {
    instantiateRootAgreement,
    buildBuyerOffer,
    validateOffer,
    counterSignOffer,
    offerToExecutionInputs,
    originateProcess,
    makeSellerOfferHandler,
    buildChainOffers,
    originateChain,
    checkDeadlineCap,
    DEFAULT_MAX_DEADLINE_SECONDS,
} from "./originate.js";
export type {
    ProcessDesign,
    HydratedProcessDesign,
    ProcessDesignAgreement,
    InstantiateParams,
    BuildOfferParams,
    OfferBuyer,
    OfferCheck,
    OfferPolicy,
    SellerSignCtx,
    OriginateParams,
    PayloadCheckArgs,
    DesignReader,
    SellerHandlerOpts,
    SellerOfferHandlerOpts,
    AgentPresentationOpts,
    ChainNodeSpec,
    BuildChainParams,
    ChainOffer,
    OriginateChainParams,
} from "./originate.js";

// The dispatch race — market formation with zero contracts: countersign-first
// choreography over unsigned drafts (the seller-signs-first inverse of the
// origination handshake). A draft holding a private clause goes out in its
// public form, is answered unsigned, and the winner alone receives it whole.
// The RFQ leg is the same choreography with the CANDIDATE authoring the
// price: request at the buyer's ceiling, counter-draft at the quote,
// verified by reconstruction.
export {
    validateDraft,
    counterSignDraft,
    candidateForm,
    withholdsContent,
    validatePublicDraft,
    availabilityAnswer,
    answerPublicDraft,
    verifyAvailabilityAnswer,
    verifyRaceReply,
    selectRaceWinner,
    substitutePricedValue,
    buildQuoteRequest,
    buildCounterDraft,
    quoteDraft,
    verifyQuoteReply,
    requestQuotes,
    requestCounterSignatures,
    startRace,
    makeSellerRaceHandler,
    makeSellerQuoteHandler,
} from "./dispatchRace.js";
export type { RaceReply, BuildQuoteRequestParams, ChannelFor, RaceContext, RaceOutcome, RaceRun, StartRaceOptions, ChainClock, DraftHandlerOpts } from "./dispatchRace.js";

// did:web identity — agents bind their on-chain address to a resolvable DID
export {
    isDidWeb,
    didWebToUrl,
    validateDidDocument,
    resolveDidWeb,
    extractEthereumAddresses,
    extractServiceEndpoints,
    didDocumentMatchesAddress,
    buildSellerDidDocument,
} from "./did.js";
export type {
    VerificationMethod,
    DIDService,
    DIDDocument,
    DIDResolutionResult,
} from "./did.js";

// Sequencer client (batch path)
export {
    SequencerClient,
    SequencerError,
    toSequencerCommitment,
    toSequencerSig,
    MAX_SEQUENCER_RESPONSE_BYTES,
    ATTEST_SELLER_TYPES,
    ATTEST_BUYER_TYPES,
    RELAY_WIRE_FORMAT_VERSION,
    parseSequencerStatus,
    batchAttestationTypedData,
    batchPayment,
    parseSequencerQuote,
} from "./sequencer.js";
export type {
    SequencerClientConfig,
    SequencerOp,
    SequencerCommitment,
    SequencerSignature,
    SequencerAttestationWitness,
    SequencerStatus,
    SequencerDroppedOp,
    SubmitResult,
    BatchAttestation,
    BatchAttestationRole,
    BatchAttestationTypedData,
    SequencerPayment,
    SequencerProvenance,
    SequencerQuote,
} from "./sequencer.js";
