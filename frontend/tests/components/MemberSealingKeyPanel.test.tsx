/**
 * MemberSealingKeyPanel — the member's sealing keys on its profile's Agents
 * page. Keys are made and kept in this browser (the kept-content store) as a
 * set with one current, and the current key's public half is published
 * through the profile save. The panel states how the published key stands
 * against the current key and the whole set, removes one key at a time after
 * a warning, and tells a save's outcome as it was. Publishing asks the
 * wallet for one signature over the key (`signedSealingKey`), and a key the
 * profile names without the member's own signature is told as unsigned.
 *
 * Mutations caught: saving the key with no signature (the saved field does
 * not verify for the member); telling a key signed by another wallet, or by
 * none, as published; saving after the wallet refused to sign.
 */
import React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { generateOrderKeypair, SEALING_KEY_SCHEME, sealingKeySchemeOf, verifyPublishedSealingKey } from "@figaro-protocol/sdk/handoff";
import type { MemberSealingKey } from "@figaro-protocol/sdk";

/** The member's wallet client, as wagmi answers it: `undefined` before the
 *  wallet is ready. */
const wallet = vi.hoisted(() => ({ client: undefined as unknown }));
vi.mock("wagmi", async () => (await import("../support/wagmiMock")).wagmiMock({ chainId: 31337 }, {
    useWalletClient: () => ({ data: wallet.client }),
}));

import { MemberSealingKeyPanel, sealingKeyStanding } from "@/components/members/MemberSealingKeyPanel";
import { heldSealingKey, heldSealingKeys, keepSealingKey } from "@/lib/core/witnessContent";
import { ProfileUpdatedStepFailedError } from "@/lib/registries/useUpdateMemberProfile";
import type { MemberProfileMetadata } from "@/lib/registries/memberProfileMetadata";
import { MEMBER_ACCOUNTS, SECP256K1_KEYPAIRS, signedKeyFor } from "../support/signedSealingKey";

const MEMBER_ACCOUNT = MEMBER_ACCOUNTS[1]!;
const OTHER_ACCOUNT = MEMBER_ACCOUNTS[2]!;
const MEMBER = MEMBER_ACCOUNT.address;
const holder = { address: MEMBER, chainId: 31337 };
/** The member's wallet: it signs what it is asked, and counts the asks. */
const signingWallet = { asked: 0, signTypedData: (td: Parameters<typeof MEMBER_ACCOUNT.signTypedData>[0]) => { signingWallet.asked += 1; return MEMBER_ACCOUNT.signTypedData(td); } };
const profileOf = (handoffSealingKey?: MemberSealingKey) => ({
    name: "Member",
    ...(handoffSealingKey ? { handoffSealingKey } : {}),
}) as unknown as MemberProfileMetadata;
/** A profile that publishes `publicKeyHex` under the member's own signature. */
const profileWith = async (publicKeyHex?: string) =>
    profileOf(publicKeyHex ? await signedKeyFor(MEMBER, publicKeyHex) : undefined);
/** The field a save was called with, checked: it must verify for the member. */
async function savedKey(save: ReturnType<typeof vi.fn>, call = -1): Promise<string> {
    const calls = save.mock.calls;
    const field = (calls.at(call)![0] as { handoffSealingKey: MemberSealingKey }).handoffSealingKey;
    const read = await verifyPublishedSealingKey(field, { member: MEMBER, chainId: 31337 });
    if (read.status !== "present") throw new Error(`the saved key does not verify for the member: ${JSON.stringify(read)}`);
    return read.publicKeyHex;
}
const newKey = () => {
    const k = generateOrderKeypair();
    return { publicKeyHex: k.publicKeyHex, privateKeyHex: k.privateKeyHex };
};

function renderPanel(existingProfile: MemberProfileMetadata | null, save = vi.fn(async () => {})) {
    render(<MemberSealingKeyPanel address={MEMBER} existingProfile={existingProfile} save={save} saving={false} />);
    return save;
}
const standing = () => screen.getByTestId("member-sealing-key-standing").getAttribute("data-standing");
/** The standing once the check of the profile's signature has landed. */
async function settledStanding(): Promise<string | null> {
    await waitFor(() => expect(standing()).not.toBe("checking"));
    return standing();
}

beforeEach(() => {
    localStorage.clear();
    signingWallet.asked = 0;
    wallet.client = signingWallet;
});

describe("sealingKeyStanding", () => {
    it("reads the published key against the current key, then against the whole set", () => {
        const older = newKey();
        const current = newKey();
        const none = { keys: [], current: null };
        const set = { keys: [current, older], current };
        expect(sealingKeyStanding(none, null)).toBe("none");
        expect(sealingKeyStanding(none, older.publicKeyHex)).toBe("published-elsewhere");
        expect(sealingKeyStanding(set, null)).toBe("kept-unpublished");
        expect(sealingKeyStanding(set, current.publicKeyHex)).toBe("published-here");
        expect(sealingKeyStanding(set, older.publicKeyHex)).toBe("published-older");
        expect(sealingKeyStanding(set, newKey().publicKeyHex)).toBe("kept-differs");
    });
});

describe("MemberSealingKeyPanel", () => {
    it("MemberSealingKeyPanel.publish: no key kept or published: making one keeps it here, the wallet signs it once, and only its public half is published", async () => {
        const save = renderPanel(await profileWith());
        expect(standing()).toBe("none");
        expect(screen.getByTestId("member-sealing-key-loss").textContent).toContain("no one can open the orders sealed to your keys, you included");
        expect(screen.getByTestId("member-sealing-key-signature").textContent).toContain("asks your wallet for one signature, over the key, this chain and your address. It moves no tokens.");
        await act(async () => { fireEvent.click(screen.getByTestId("member-sealing-key-make")); });
        const kept = heldSealingKey(holder)!;
        expect(kept).not.toBeNull();
        expect(signingWallet.asked).toBe(1);
        expect(await savedKey(save)).toBe(kept.publicKeyHex);
        expect(JSON.stringify(save.mock.calls)).not.toContain(kept.privateKeyHex);
        expect(standing()).toBe("published-here");
    });

    it("a new key is added beside the kept one and becomes current; the old key stays kept", async () => {
        const old = newKey();
        keepSealingKey(holder, old);
        const save = renderPanel(await profileWith(old.publicKeyHex));
        expect(await settledStanding()).toBe("published-here");
        expect(screen.queryByTestId("member-sealing-key-publish")).toBeNull();
        await act(async () => { fireEvent.click(screen.getByTestId("member-sealing-key-make")); });
        const { keys, current } = heldSealingKeys(holder);
        expect(keys).toHaveLength(2);
        expect(keys.map((k) => k.publicKeyHex)).toContain(old.publicKeyHex);
        expect(current!.publicKeyHex).not.toBe(old.publicKeyHex);
        expect(await savedKey(save)).toBe(current!.publicKeyHex);
    });

    it("a published key of the older kind is told, and the key made in its place is of the new one", async () => {
        const old = SECP256K1_KEYPAIRS[0];
        keepSealingKey(holder, old);
        const save = renderPanel(await profileWith(old.publicKeyHex));
        expect(await settledStanding()).toBe("published-here");
        expect(screen.getByTestId("member-sealing-key-older-kind").textContent).toContain("Make a new key and publish it");
        await act(async () => { fireEvent.click(screen.getByTestId("member-sealing-key-make")); });
        expect(sealingKeySchemeOf(await savedKey(save))).toBe(SEALING_KEY_SCHEME);
        expect(screen.queryByTestId("member-sealing-key-older-kind")).toBeNull();
        // The old key still opens what was sealed to it.
        expect(heldSealingKeys(holder).keys.map((k) => k.publicKeyHex)).toContain(old.publicKeyHex);
    });

    it("a save whose update did not confirm keeps the key, says it is not published, and offers to publish it again", async () => {
        const old = newKey();
        keepSealingKey(holder, old);
        const save = vi.fn(async (): Promise<void> => { throw new Error("rejected"); });
        renderPanel(await profileWith(old.publicKeyHex), save);
        await settledStanding();
        await act(async () => { fireEvent.click(screen.getByTestId("member-sealing-key-make")); });
        const made = heldSealingKey(holder)!;
        expect(made.publicKeyHex).not.toBe(old.publicKeyHex);
        // The old key still opens what was sealed to it: nothing was overwritten.
        expect(heldSealingKeys(holder).keys.map((k) => k.publicKeyHex)).toContain(old.publicKeyHex);
        expect(screen.getByTestId("member-sealing-key-note").textContent).toBe(
            "The profile update did not confirm, so the key is not published. This browser keeps it as its current key.",
        );
        expect(standing()).toBe("published-older");
        save.mockImplementation(async () => {});
        await act(async () => { fireEvent.click(screen.getByTestId("member-sealing-key-publish-again")); });
        expect(await savedKey(save)).toBe(made.publicKeyHex);
        expect(standing()).toBe("published-here");
    });

    it("a save whose update confirmed and whose unpin failed says the key is published and what failed", async () => {
        const save = vi.fn(async () => { throw new ProfileUpdatedStepFailedError("the pinning service refused"); });
        renderPanel(await profileWith(), save);
        await act(async () => { fireEvent.click(screen.getByTestId("member-sealing-key-make")); });
        const note = screen.getByTestId("member-sealing-key-note").textContent!;
        expect(note).toContain("Your profile now publishes this browser's current sealing key, but a later step failed");
        expect(note).toContain("the pinning service refused");
        expect(note).not.toContain("not published");
        expect(screen.queryByTestId("member-sealing-key-publish-again")).toBeNull();
        expect(standing()).toBe("published-here");
    });

    it("the profile publishes an older kept key while a newer one is current: says so, and offers to publish the current one", async () => {
        const older = newKey();
        keepSealingKey(holder, older);
        keepSealingKey(holder, newKey());
        renderPanel(await profileWith(older.publicKeyHex));
        expect(await settledStanding()).toBe("published-older");
        expect(screen.getByTestId("member-sealing-key-standing").textContent).toContain("This browser keeps the key your profile publishes, but a newer key is current.");
        expect(screen.getByTestId("member-sealing-key-publish")).toBeTruthy();
    });

    it("a key kept here but not published: publishing it saves its public half", async () => {
        const k = newKey();
        keepSealingKey(holder, k);
        const save = renderPanel(await profileWith());
        expect(standing()).toBe("kept-unpublished");
        await act(async () => { fireEvent.click(screen.getByTestId("member-sealing-key-publish")); });
        expect(await savedKey(save)).toBe(k.publicKeyHex);
    });

    it("a profile that names a key its wallet did not sign, or signed by another wallet: told as unsigned, never as published", async () => {
        const k = newKey();
        keepSealingKey(holder, k);
        renderPanel(profileOf({ scheme: SEALING_KEY_SCHEME, publicKeyHex: k.publicKeyHex }));
        expect(standing()).toBe("checking");
        expect(await settledStanding()).toBe("published-unsigned");
        expect(screen.getByTestId("member-sealing-key-standing").textContent).toContain("your wallet has not signed, so no party seals an order to it");
        expect(screen.getByTestId("member-sealing-key-publish")).toBeTruthy();
    });

    it("a key signed by another wallet is told as unsigned", async () => {
        const k = newKey();
        keepSealingKey(holder, k);
        const other = await signedKeyFor(OTHER_ACCOUNT.address, k.publicKeyHex);
        renderPanel(profileOf(other));
        expect(await settledStanding()).toBe("published-unsigned");
    });

    it("the wallet refuses to sign: nothing is saved, the key stays kept, and publishing again is offered", async () => {
        wallet.client = { signTypedData: async () => { throw new Error("User rejected the request."); } };
        const save = renderPanel(await profileWith());
        await act(async () => { fireEvent.click(screen.getByTestId("member-sealing-key-make")); });
        expect(save).not.toHaveBeenCalled();
        expect(heldSealingKey(holder)).not.toBeNull();
        expect(screen.getByTestId("member-sealing-key-note").textContent).toBe(
            "Your wallet did not sign the key, so nothing was published. This browser keeps it as its current key.",
        );
        wallet.client = signingWallet;
        expect(screen.getByTestId("member-sealing-key-publish-again")).toBeTruthy();
    });

    it("no wallet client yet: nothing is saved, and the page says the wallet is not ready", async () => {
        wallet.client = undefined;
        const save = renderPanel(await profileWith());
        await act(async () => { fireEvent.click(screen.getByTestId("member-sealing-key-make")); });
        expect(save).not.toHaveBeenCalled();
        expect(screen.getByTestId("member-sealing-key-note").getAttribute("data-kind")).toBe("no-signer");
    });

    it("the profile publishes a key this browser does not keep: says where its orders open", async () => {
        renderPanel(await profileWith(newKey().publicKeyHex));
        expect(await settledStanding()).toBe("published-elsewhere");
        expect(screen.getByTestId("member-sealing-key-standing").textContent).toContain("Orders sealed to it open only where its private half is kept");
        expect(screen.getByTestId("member-sealing-key-make").textContent).toBe("Make a new key and publish it");
    });

    it("removing one retired key: the warning comes before the act, and only that key goes", async () => {
        const retired = newKey();
        const current = newKey();
        keepSealingKey(holder, retired);
        keepSealingKey(holder, current);
        renderPanel(await profileWith(current.publicKeyHex));
        await settledStanding();
        const row = screen.getByTestId(`member-sealing-key-${retired.publicKeyHex}`);
        expect(screen.queryByTestId("member-sealing-key-remove-warning")).toBeNull();
        fireEvent.click(row.querySelector("[data-testid='member-sealing-key-remove']")!);
        const warning = screen.getByTestId("member-sealing-key-remove-warning").textContent!;
        expect(warning).toContain("Orders sealed to this key then open nowhere: not in this browser, and not in any other that does not keep it.");
        expect(warning).not.toContain("Your profile publishes this key");
        expect(heldSealingKeys(holder).keys).toHaveLength(2);
        fireEvent.click(screen.getByTestId("member-sealing-key-remove-confirm"));
        expect(heldSealingKeys(holder).keys.map((k) => k.publicKeyHex)).toEqual([current.publicKeyHex]);
        expect(heldSealingKey(holder)!.publicKeyHex).toBe(current.publicKeyHex);
    });

    it("removing the key the profile publishes: the warning names that fact", async () => {
        const current = newKey();
        keepSealingKey(holder, current);
        renderPanel(await profileWith(current.publicKeyHex));
        await settledStanding();
        fireEvent.click(screen.getByTestId("member-sealing-key-remove"));
        expect(screen.getByTestId("member-sealing-key-remove-warning").textContent).toContain(
            "Your profile publishes this key, so parties go on sealing new orders to it until you publish another key.",
        );
        fireEvent.click(screen.getByTestId("member-sealing-key-remove-cancel"));
        expect(heldSealingKey(holder)).not.toBeNull();
    });

    it("no wallet connected: says the member's wallet is needed, and keeps nothing", () => {
        render(<MemberSealingKeyPanel address={undefined} existingProfile={null} save={vi.fn()} saving={false} />);
        expect(screen.getByTestId("member-sealing-key").textContent).toContain("Connect the member's wallet to make or publish its sealing key.");
        expect(screen.queryByTestId("member-sealing-key-make")).toBeNull();
    });

    it("the kept-content panel beside it counts the keys, and warns before removing every one", async () => {
        keepSealingKey(holder, newKey());
        const k = newKey();
        keepSealingKey(holder, k);
        renderPanel(await profileWith(k.publicKeyHex));
        await settledStanding();
        expect(screen.getByTestId("kept-private-content-sealing-key").textContent).toContain("Among them are your 2 sealing keys for this chain");
        expect(screen.getByTestId("kept-private-content-sealing-key").textContent).toContain("The export carries every key and which one is current");
        expect(screen.queryByTestId("kept-private-content-remove-key-warning")).toBeNull();
        fireEvent.click(screen.getByTestId("kept-private-content-remove"));
        expect(screen.getByTestId("kept-private-content-remove-key-warning").textContent).toContain("This removes all 2 of your sealing keys too.");
        fireEvent.click(screen.getByTestId("kept-private-content-remove-confirm"));
        expect(heldSealingKeys(holder).keys).toEqual([]);
        expect(standing()).toBe("published-elsewhere");
    });
});
