/**
 * A member profile's sealing key as a member publishes it: the public half,
 * signed by the member's own wallet (`signedSealingKey`). A test that stands
 * a profile in signs the key with the member's account, as the member would.
 */
import type { PrivateKeyAccount } from "viem/accounts";
import { signedSealingKey } from "../src/handoff/index.js";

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
