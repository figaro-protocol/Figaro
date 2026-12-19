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
import type { MemberSealingKey } from "@figaro-protocol/sdk";
import { ANVIL_ACCOUNTS, ANVIL_KEYS } from "../anvilAccounts";

/** The standard Anvil accounts, by index: each one's address is a member
 *  whose key a test can sign. */
export const MEMBER_ACCOUNTS: readonly PrivateKeyAccount[] = ANVIL_KEYS.map((k) => privateKeyToAccount(k as `0x${string}`));
export { ANVIL_ACCOUNTS };

/** The `handoffSealingKey` field `member` publishes for `publicKeyHex`,
 *  signed by `member`'s own account. Throws for an address no Anvil account
 *  holds. */
export async function signedKeyFor(member: string, publicKeyHex: string, chainId = 31337): Promise<MemberSealingKey> {
    const account = MEMBER_ACCOUNTS.find((a) => a.address.toLowerCase() === member.toLowerCase());
    if (!account) throw new Error(`No Anvil account signs for ${member}.`);
    return signedSealingKey({ member: account.address, chainId, publicKeyHex, sign: (td) => account.signTypedData(td) });
}

/** A sealing-key read that finds `member`'s signed key. */
export async function signedKeyRead(member: string, publicKeyHex: string, chainId = 31337) {
    return { status: "present" as const, value: await signedKeyFor(member, publicKeyHex, chainId) };
}

/** A sealing keypair of the first scheme (secp256k1), as a member that made
 *  one before X-Wing still keeps it: the private keys 1 and 10. The SDK makes
 *  none now. */
export const SECP256K1_KEYPAIRS = [
    {
        privateKeyHex: `${"0".repeat(63)}1`,
        publicKeyHex: "0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798",
    },
    {
        privateKeyHex: `${"0".repeat(63)}a`,
        publicKeyHex: "03a0434d9e47f3c86235477c7b1ae6ae5d3442d49b1943c2b752a68e2a47e247c7",
    },
] as const;
