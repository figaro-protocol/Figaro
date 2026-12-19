/**
 * A member profile's sealing key as a member publishes it: the public half,
 * signed by the member's own wallet (`signedSealingKey`). A test that stands
 * a profile in signs the key with the member's account, as the member would.
 */
import type { PrivateKeyAccount } from "viem/accounts";
import { secp256k1 } from "@noble/curves/secp256k1";
import { bytesToHex } from "@noble/hashes/utils";
import { signedSealingKey, type EphemeralKeypair } from "../src/handoff/index.js";

/** A keypair of the first sealing scheme (secp256k1), as a member that
 *  published one before X-Wing still holds it. The SDK makes none. */
export function secp256k1Keypair(): EphemeralKeypair {
    const key = secp256k1.utils.randomPrivateKey();
    return { privateKeyHex: bytesToHex(key), publicKeyHex: bytesToHex(secp256k1.getPublicKey(key, true)) };
}

export function signedKeyField(account: PrivateKeyAccount, publicKeyHex: string, chainId = 31337) {
    return signedSealingKey({ member: account.address, chainId, publicKeyHex, sign: (td) => account.signTypedData(td) });
}

/** The signed key field for `member`, signed by whichever of `accounts` is
 *  that member; throws when none is, since no other wallet can sign for it. */
export function signedKeyFieldFor(accounts: PrivateKeyAccount[], member: string, publicKeyHex: string, chainId = 31337) {
    const account = accounts.find((a) => a.address.toLowerCase() === member.toLowerCase());
    if (!account) throw new Error(`No test account signs for ${member}.`);
    return signedKeyField(account, publicKeyHex, chainId);
}
