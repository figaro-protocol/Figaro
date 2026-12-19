/**
 * @figaro-protocol/sdk/handoff — the runtime handoff wire protocol.
 *
 * Message shapes + the `HandoffChannel` transport seam (`./messages.js`) and
 * the ECDH key agreement + AES-GCM wrapping they carry, with sealing to a
 * recipient's published key (`./ecdh.js`) and the sealed order with its
 * signed reply key (`./sealedOrder.js`, `./auth.js`). A second frontend
 * implements a transport against `HandoffChannel` and reproduces the exact
 * key-exchange bytes from this entry point alone.
 */

export type {
    ChannelMessage,
    CommitmentSignatureMessage,
    EcdhPubkeyMessage,
    EcdhWrappedKeyMessage,
    HandoffChannel,
    SealedCommitmentPayloadMessage,
} from "./messages.js";

export {
    HANDOFF_MESSAGE_TYPES,
    handoffMessageTypedData,
    sealedReplyKeyTypedData,
    sealingKeyDomain,
    sealingKeyTypedData,
    signedSealingKey,
    verifyHandoffMessage,
    verifyPublishedSealingKey,
    verifySealedReplyKey,
    type PublishedSealingKey,
    type PublishedSealingKeyField,
    type SealingKeyFields,
    type UnboundSealingKeyReason,
    type AuthenticatedEcdhMessage,
    type HandoffDeployment,
    type HandoffExpectation,
    type HandoffMessageFields,
    type HandoffMessageKind,
    type SealedReplyKeyFields,
    type HandoffRefusal,
    type HandoffVerdict,
} from "./auth.js";

export {
    answerExchange,
    deriveSharedSecretAsReceiver,
    deriveSharedSecretAsSender,
    generateOrderKeypair,
    NoSealingKeyError,
    openExchange,
    openSealed,
    prepareForCarrier,
    SEALED_MESSAGE_VERSION,
    SealedOpenError,
    sealToKey,
    UnboundSealingKeyError,
    unwrapWithSharedSecret,
    wrapWithSharedSecret,
    type CarrierForm,
    type EphemeralKeypair,
    type ExchangeAnswer,
    type SealedContents,
    type SealedMessage,
    type SealedOpenRefusal,
    type SealedReplyKey,
} from "./ecdh.js";

export {
    isCanonicalPublicKey,
    isSealingKeyPair,
    SEALING_KEY_SCHEME,
    sealingKeySchemeOf,
    SECP256K1_SEALING_KEY_SCHEME,
    type SealingKeyScheme,
} from "./sealingKey.js";

export {
    MAX_SEALED_ORDER_MESSAGE_BYTES,
    newThreadId,
    openSealedOrder,
    parseSealedOrderMessage,
    ReplyKeyRefusedError,
    sealAnswer,
    sealOrder,
    serializeSealedOrderMessage,
    type OpenedOrder,
} from "./sealedOrder.js";
