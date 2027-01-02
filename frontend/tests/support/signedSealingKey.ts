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

/** What a stood-in read of a member's profile answers: no profile at all, a
 *  profile that publishes no key, a profile that publishes a key, or a read
 *  that fails. */
export type ProfileRead = "absent" | "no-key" | "with-key" | "failed";

/** `membersRegistryIndexer` with the member's profile address stood in: none
 *  for "absent", a thrown "the node did not answer" for "failed", `uri`
 *  otherwise. For a `vi.mock` factory, reached by `await import`. */
export function memberProfileUriMock<M extends object>(actual: M, read: () => ProfileRead, uri = "ipfs://bafyprofile") {
    return {
        ...actual,
        getMemberMetadataURI: async () => {
            if (read() === "failed") throw new Error("the node did not answer");
            return read() === "absent" ? null : uri;
        },
    };
}

/** `profileReaderForChain` over stood-in reads: the members registry's as the
 *  test mocks it (`getMemberMetadataURI`), then `fetchProfile`. */
export function profileReaderOver(fetchProfile: (uri: string) => Promise<object>) {
    // One import for every read: several reads that each import the mocked
    // registry at once can be handed the real one.
    let registry: Promise<typeof import("@/lib/registries/membersRegistryIndexer")> | undefined;
    return (chainId: number) => async (member: `0x${string}`) => {
        registry ??= import("@/lib/registries/membersRegistryIndexer");
        const { getMemberMetadataURI } = await registry;
        const uri = await getMemberMetadataURI(chainId, member);
        return uri ? fetchProfile(uri) : null;
    };
}

/** `profileFetcher` with the pinned profile stood in: `name`, and `key`
 *  signed by `member`'s own account unless the read is "no-key". `more`
 *  replaces further exports. For a `vi.mock` factory, reached by `await import`. */
export function memberProfileMock<M extends object>(
    actual: M,
    profile: () => { member: string; name: string; key: string; read?: ProfileRead },
    more: Record<string, unknown> = {},
) {
    const fetchMemberProfile = async () => {
        const { member, name, key, read } = profile();
        return { name, ...(read === "no-key" ? {} : { handoffSealingKey: await signedKeyFor(member, key) }) };
    };
    return { ...actual, fetchMemberProfile, profileReaderForChain: profileReaderOver(fetchMemberProfile), ...more };
}

/** A sealing-key read that finds `member`'s signed key. */
export async function signedKeyRead(member: string, publicKeyHex: string, chainId = CHAIN_ID) {
    return { status: "present" as const, value: await signedKeyFor(member, publicKeyHex, chainId) };
}
