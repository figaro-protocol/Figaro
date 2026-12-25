/**
 * The `/sign?payload=` search a link carries in a test: the order sealed to
 * the recipient's sealing key, which this browser keeps for the recipient
 * (`keepSealingKey`). A link carries a sealed order only, so a test that opens
 * `/sign` through its link builds the link here. One key per wallet, made the
 * first time and kept for the run. The helper stands for a sender that has
 * already taken the recipient's key: it seals with the SDK's primitive
 * (`sealOrder`), and no profile is read.
 */
import type { CommitmentPayload } from "@figaro-protocol/sdk/agent";
import { serializeCommitmentPayload } from "@figaro-protocol/sdk/agent";
import { generateOrderKeypair, sealOrder, serializeSealedOrderMessage } from "@figaro-protocol/sdk/handoff";
import { keepSealingKey } from "@/lib/core/witnessContent";
import { CHAIN_ID } from "./parties";

const SEALING_KEYS = new Map<string, ReturnType<typeof generateOrderKeypair>>();

export async function sealedLinkSearch(order: CommitmentPayload, to: string, chainId = CHAIN_ID): Promise<string> {
    let key = SEALING_KEYS.get(to.toLowerCase());
    if (!key) {
        key = generateOrderKeypair();
        SEALING_KEYS.set(to.toLowerCase(), key);
    }
    keepSealingKey({ address: to, chainId }, { publicKeyHex: key.publicKeyHex, privateKeyHex: key.privateKeyHex });
    const message = await sealOrder({ recipientAddress: to, recipientPublicKeyHex: key.publicKeyHex, payload: serializeCommitmentPayload(order) });
    return `payload=${encodeURIComponent(serializeSealedOrderMessage(message))}`;
}
