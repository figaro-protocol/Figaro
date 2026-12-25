/**
 * devnet-seller.mjs — what the origination proofs' seller agents read and do
 * as sellers, shared by the four `verify-origination*.devnet.mjs` scripts.
 *
 * A seller accepts an order only under a process design its own member profile
 * binds, and its gate reads both the profile and the design the order names at
 * acceptance time. This module supplies the two readers a seller handler takes
 * (`readProfile`, `readDesign`) over a live `FigaroContext`, and the seller's
 * own act of binding a process design: pin a profile that binds it and point
 * `MembersRegistry` at it (register, or update a profile already registered).
 */
import { MEMBERS_REGISTRY_ABI, parseMemberProfileDocument, profileSealingKey } from "@figaro-protocol/sdk";
import { signedSealingKey } from "@figaro-protocol/sdk/handoff";

/** The seller's OWN profile, read at acceptance time: MembersRegistry's
 *  latest metadataURI for the member (folded from the registry's events by a
 *  fresh sync) → the pinned document → the SDK's parse. Null when the member
 *  has no live profile; a read that fails throws (`MemberProfileReader`). */
export function memberProfileReader(ctx, readDocument) {
    return async (member) => {
        await ctx.sync();
        const entry = ctx.getMembers().find((m) => m.member.toLowerCase() === member.toLowerCase());
        if (!entry?.metadataURI) return null;
        const document = await readDocument(entry.metadataURI);
        if (document === null || document === undefined) throw new Error(`The profile at ${entry.metadataURI} could not be fetched.`);
        return parseMemberProfileDocument(document);
    };
}

/** The design an order's provenance leaf names, read at acceptance time: the
 *  process design registered under its process design hash, hydrated and verified by
 *  `hydrate` (the process design against its hash, each registered agreement
 *  against its key). Null when it is not registered or does not verify. */
export function designReader(ctx, hydrate) {
    return async (provenance) => {
        await ctx.sync();
        const registered = ctx.getProcessDesigns()
            .find((a) => a.processDesignHash.toLowerCase() === provenance.processDesignHash.toLowerCase());
        return registered ? hydrate(registered) : null;
    };
}

async function pinJson(ipfsApiUrl, doc) {
    const form = new FormData();
    form.append("file", new Blob([JSON.stringify(doc)], { type: "application/json" }), "profile.json");
    const res = await fetch(`${ipfsApiUrl}/api/v0/add?pin=true`, { method: "POST", body: form });
    if (!res.ok) throw new Error(`IPFS pin failed: ${res.status} ${await res.text()}`);
    const { Hash } = await res.json();
    return `ipfs://${Hash}`;
}

/**
 * The seller binds `processDesignHash` in its own member profile — skipped when
 * its profile already binds it. The profile it already has is kept and the
 * binding added; a wallet with none publishes a profile that names it and
 * binds the process design. With `sealingPublicKeyHex`, the profile also publishes
 * that sealing key, signed by the seller's wallet (`signedSealingKey`): a buyer
 * takes a key only when its signature recovers to the seller, whichever
 * source served the profile. Offers to the seller travel sealed to it. Returns once
 * `MembersRegistry` points at the new pin.
 */
export async function bindProcessDesignAsSeller({ pub, wallet, membersRegistry, processDesignHash, ipfsApiUrl, readProfile, name, sealingPublicKeyHex }) {
    const seller = wallet.account.address;
    const current = await readProfile(seller);
    const bound = (current?.processDesignBindings ?? []).some((b) => b.processDesignHash.toLowerCase() === processDesignHash.toLowerCase());
    const chainId = await pub.getChainId();
    // Keyed only when the profile publishes this key under the seller's own
    // signature: a buyer refuses a key the wallet did not sign.
    const published = current ? await profileSealingKey(current, { member: seller, chainId }) : { status: "absent" };
    const keyed = !sealingPublicKeyHex || (published.status === "present" && published.publicKeyHex === sealingPublicKeyHex.toLowerCase());
    if (bound && keyed) return false;
    const handoffSealingKey = sealingPublicKeyHex && !keyed
        ? await signedSealingKey({
            member: seller, chainId, publicKeyHex: sealingPublicKeyHex.toLowerCase(),
            sign: (typedData) => wallet.signTypedData({ account: wallet.account, ...typedData }),
        })
        : current?.handoffSealingKey;
    const profile = {
        ...(current ?? { name }),
        subjectAddress: seller,
        ...(handoffSealingKey ? { handoffSealingKey } : {}),
        processDesignBindings: [
            ...(current?.processDesignBindings ?? []),
            ...(bound ? [] : [{ bindingId: `binding:${seller.toLowerCase()}:${processDesignHash}`, subjectAddress: seller, processDesignHash }]),
        ],
    };
    const metadataURI = await pinJson(ipfsApiUrl, profile);
    const registered = await pub.readContract({ address: membersRegistry, abi: MEMBERS_REGISTRY_ABI, functionName: "registered", args: [seller] });
    const { request } = registered
        ? await pub.simulateContract({ account: wallet.account, address: membersRegistry, abi: MEMBERS_REGISTRY_ABI, functionName: "updateProfile", args: [metadataURI] })
        : await pub.simulateContract({
            account: wallet.account, address: membersRegistry, abi: MEMBERS_REGISTRY_ABI, functionName: "register", args: [metadataURI],
            value: await pub.readContract({ address: membersRegistry, abi: MEMBERS_REGISTRY_ABI, functionName: "registrationDeposit" }),
        });
    const hash = await wallet.writeContract({ ...request, chain: wallet.chain ?? null });
    const receipt = await pub.waitForTransactionReceipt({ hash });
    if (receipt.status !== "success") throw new Error(`binding the process design reverted for ${seller}`);
    return true;
}
