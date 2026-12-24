/**
 * A member's published sealing key as the member publishes it: the public
 * half under the member wallet's own signature (`signedSealingKey`). A sender
 * seals to a key only when that signature recovers to the member, so a test
 * that stands a profile in signs its key with the member's own account. The
 * members are the standard Anvil accounts (`tests/anvilAccounts.ts`); any
 * other address has no key a test can sign for it.
 */
import { privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";
import { signedSealingKey } from "@figaro-protocol/sdk/handoff";
import { hexEqual, type MemberSealingKey } from "@figaro-protocol/sdk";
import { ANVIL_ACCOUNTS, ANVIL_KEYS } from "../anvilAccounts";
import { CHAIN_ID } from "./parties";

/** The standard Anvil accounts, by index: each one's address is a member
 *  whose key a test can sign. */
export const MEMBER_ACCOUNTS: readonly PrivateKeyAccount[] = ANVIL_KEYS.map((k) => privateKeyToAccount(k as `0x${string}`));
export { ANVIL_ACCOUNTS };

/** The `handoffSealingKey` field `member` publishes for `publicKeyHex`,
 *  signed by `member`'s own account. Throws for an address no Anvil account
 *  holds. */
export async function signedKeyFor(member: string, publicKeyHex: string, chainId = CHAIN_ID): Promise<MemberSealingKey> {
    const account = MEMBER_ACCOUNTS.find((a) => hexEqual(a.address, member));
    if (!account) throw new Error(`No Anvil account signs for ${member}.`);
    return signedSealingKey({ member: account.address, chainId, publicKeyHex, sign: (td) => account.signTypedData(td) });
}

/** A sealing-key read that finds `member`'s signed key. */
export async function signedKeyRead(member: string, publicKeyHex: string, chainId = CHAIN_ID) {
    return { status: "present" as const, value: await signedKeyFor(member, publicKeyHex, chainId) };
}
