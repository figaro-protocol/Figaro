/**
 * The two messages of the ECDH key exchange as every transport carries them:
 * each is the fields the sender signed under its own kind, and nothing else a
 * caller passed.
 */
import type { EcdhPubkeyMessage, EcdhWrappedKeyMessage } from "@figaro-protocol/sdk/handoff";

export const ecdhPubkeyMessage = ({ orderId, pubKeyHex, senderAddress, sig, ts }: Omit<EcdhPubkeyMessage, "type">): EcdhPubkeyMessage =>
    ({ type: "ECDH_PUBKEY", orderId, pubKeyHex, senderAddress, sig, ts });

export const ecdhWrappedKeyMessage = ({ orderId, wrappedKeyB64, senderAddress, sig, ts }: Omit<EcdhWrappedKeyMessage, "type">): EcdhWrappedKeyMessage =>
    ({ type: "ECDH_WRAPPED_KEY", orderId, wrappedKeyB64, senderAddress, sig, ts });
