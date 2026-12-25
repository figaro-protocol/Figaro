/**
 * What the sealing tests share. A member profile's sealing key as a member
 * publishes it: the public half, signed by the member's own wallet
 * (`signedSealingKey`); a test that stands a profile in signs the key with
 * the member's account, as the member would. The golden order, with private
 * terms a carrier must never read. And the refusal a sealed message that
 * does not open is refused with.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import type { PrivateKeyAccount } from "viem/accounts";
import { deserializeCommitmentPayload, serializeCommitmentPayload } from "../src/agent/coordination.js";
import { SealedOpenError, signedSealingKey } from "../src/handoff/index.js";
import { CHAIN_ID } from "./parties.js";

/** The frozen `CommitmentPayload` envelope (`fixtures/promotion-golden-vectors.json`). */
export const GOLDEN_ENVELOPE: string = (JSON.parse(
    readFileSync(path.resolve(__dirname, "fixtures/promotion-golden-vectors.json"), "utf8"),
) as { commitmentPayload: { serialized: string } }).commitmentPayload.serialized;

/** A door-grade address: private terms a carrier must never read. */
export const PRIVATE_ADDRESS = "Door 4B, Via Roma 12, Lucca";

/** The golden order with a private clause holding `data` added to its
 *  agreement, between `parties` when given. */
export function goldenOrderWithPrivateClause(
    data: Record<string, unknown>,
    parties?: { buyer: `0x${string}`; seller: `0x${string}` },
): string {
    const payload = deserializeCommitmentPayload(GOLDEN_ENVELOPE);
    if (parties) Object.assign(payload.commitment, parties);
    payload.agreement.clauses.push({
        clause: "0x5c0ffee5c0ffee5c0ffee5c0ffee5c0ffee5c0ffee5c0ffee5c0ffee5c0ffee5",
        data,
    } as (typeof payload.agreement.clauses)[number]);
    return serializeCommitmentPayload(payload);
}

/** The refusal `opening` is refused with. Throws when it opens, and rethrows
 *  any error that is no refusal. */
export async function refusalOf(opening: Promise<unknown>): Promise<string> {
    try {
        await opening;
    } catch (e) {
        if (e instanceof SealedOpenError) return e.refusal;
        throw e;
    }
    throw new Error("the sealed message opened");
}

export function signedKeyField(account: PrivateKeyAccount, publicKeyHex: string, chainId = CHAIN_ID) {
    return signedSealingKey({ member: account.address, chainId, publicKeyHex, sign: (td) => account.signTypedData(td) });
}

/** The signed key field for `member`, signed by whichever of `accounts` is
 *  that member; throws when none is, since no other wallet can sign for it. */
export function signedKeyFieldFor(accounts: PrivateKeyAccount[], member: string, publicKeyHex: string, chainId = CHAIN_ID) {
    const account = accounts.find((a) => a.address.toLowerCase() === member.toLowerCase());
    if (!account) throw new Error(`No test account signs for ${member}.`);
    return signedKeyField(account, publicKeyHex, chainId);
}
