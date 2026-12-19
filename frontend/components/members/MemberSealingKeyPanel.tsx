"use client";

/**
 * MemberSealingKeyPanel — the member's sealing keys, on the profile's Agents
 * page. A sealing key is a key of its own, never the wallet's key. The public
 * half of one is published in the member profile (`handoffSealingKey`), so a
 * party that sends the member an order seals it there. This browser keeps a
 * set of private halves through the kept-content store
 * (`lib/core/witnessContent.ts`, per wallet and chain), one of them current;
 * each opens the orders sealed to it. The current key is the reply key the
 * wallet signs into the orders it sends (`lib/data/handoff/sealedOrders.ts`).
 *
 * Making a key adds one to the set and marks it current; publishing it is a
 * profile save, the member's own act, and asks the wallet for one signature
 * first: its EIP-712 signature over the key, the chain id and its own address
 * (`signedSealingKey`), which moves no token. A party that seals an order to
 * the member takes the key only when that signature recovers to the member,
 * so a profile served from anywhere names no key the member did not sign. A
 * published key with no such signature is told as not published. Nothing is overwritten: a key made
 * before still opens what was sealed to it. To make old orders unopenable,
 * the member removes their key from the set, one at a time, after a warning
 * that those orders then open nowhere that lacks the key. The kept-content
 * panel (`KeptPrivateContentPanel`) exports, imports and removes the whole
 * set with the rest. An imported key is listed and never made current by
 * the import: the member marks a kept key current here, by its own act.
 *
 * A save's outcome is told as it was: a profile update that did not confirm
 * leaves the key unpublished and offers to publish it again; an update that
 * confirmed with a later step failed (`ProfileUpdatedStepFailedError`)
 * leaves the key published and says what failed.
 */
import { useCallback, useEffect, useState } from "react";
import { useChainId } from "wagmi";
import { useSealingKeySigner } from "@/lib/data/handoff/useCeremonyChannel";
import { generateOrderKeypair, SEALING_KEY_SCHEME, sealingKeySchemeOf, signedSealingKey, verifyPublishedSealingKey } from "@figaro-protocol/sdk/handoff";
import type { MemberSealingKey } from "@figaro-protocol/sdk";
import type { MemberProfileMetadata } from "@/lib/registries/memberProfileMetadata";
import { ProfileUpdatedStepFailedError } from "@/lib/registries/useUpdateMemberProfile";
import { forgetSealingKey, heldSealingKeys, keepSealingKey, type HeldSealingKey } from "@/lib/core/witnessContent";
import type { WitnessHolder } from "@/lib/shared/holderStorage";
import { useDepsChanged } from "@/lib/shared/useDepsChanged";
import { Button } from "@/components/ui/Button";
import { CeremonyPanelFrame } from "@/components/runtime/CeremonyPanelFrame";
import { KeptPrivateContentPanel } from "@/components/runtime/KeptPrivateContentPanel";

/** How the kept keys and the published key stand to each other. */
export type SealingKeyStanding =
    | "none"
    | "kept-unpublished"
    | "published-here"
    | "published-older"
    | "published-not-current"
    | "published-elsewhere"
    | "kept-differs"
    | "published-unsigned"
    | "checking";

/** The standing of the profile's published key against the keys this
 *  browser keeps: compared with the current key, then with the whole set. A
 *  key the profile names without the wallet's signature is
 *  `published-unsigned`: no party seals to it. */
export function sealingKeyStanding(
    kept: { keys: readonly HeldSealingKey[]; current: HeldSealingKey | null },
    published: string | null,
    unsigned = false,
): SealingKeyStanding {
    if (unsigned) return "published-unsigned";
    const p = published?.toLowerCase() ?? null;
    if (!p) return kept.keys.length === 0 ? "none" : "kept-unpublished";
    if (kept.current?.publicKeyHex === p) return "published-here";
    if (kept.keys.some((k) => k.publicKeyHex === p)) return kept.current ? "published-older" : "published-not-current";
    return kept.keys.length === 0 ? "published-elsewhere" : "kept-differs";
}

const STANDING_LINE: Record<SealingKeyStanding, string> = {
    "none": "This browser keeps no sealing key for your wallet on this chain, and your profile publishes none. A party that sends you an order cannot seal it to you.",
    "kept-unpublished": "This browser keeps a sealing key your profile does not publish. Until you publish one, a party that sends you an order cannot seal it to you.",
    "published-here": "Your profile publishes this browser's current sealing key. Orders sealed to it open here.",
    "published-older": "This browser keeps the key your profile publishes, but a newer key is current. Orders sealed to the published key open here; publish the current key to have new orders sealed to it.",
    "published-not-current": "This browser keeps the key your profile publishes, and no key is marked current. Orders sealed to the published key open here; mark a key current to sign it into the orders you send.",
    "published-elsewhere": "Your profile publishes a sealing key this browser does not keep. Orders sealed to it open only where its private half is kept: import its export below, or make a new key to publish in its place.",
    "kept-differs": "Your profile publishes a sealing key that is not among the keys this browser keeps. Orders sealed to it open only where its private half is kept: import its export below, which adds it beside these keys, or publish this browser's current key in its place.",
    "published-unsigned": "Your profile names a sealing key your wallet has not signed, so no party seals an order to it. Publish a key again: your wallet signs it once.",
    "checking": "Checking that your wallet signed the sealing key your profile names.",
};

/** A key as the panel names it: the first and last characters of its
 *  public half. */
function shortKey(publicKeyHex: string): string {
    return `${publicKeyHex.slice(0, 10)}…${publicKeyHex.slice(-6)}`;
}

type SaveNote =
    | { kind: "published" }
    | { kind: "published-step-failed"; reason: string }
    | { kind: "not-published"; key: HeldSealingKey }
    | { kind: "not-signed"; key: HeldSealingKey }
    | { kind: "no-signer" }
    | { kind: "not-kept" }
    | { kind: "kept-not-current" }
    | { kind: "no-profile" }
    | { kind: "made-current" }
    | { kind: "not-made-current" }
    | { kind: "removed" }
    | { kind: "not-removed" };

function noteLine(note: SaveNote): string {
    switch (note.kind) {
        case "published":
            return "Your profile now publishes this browser's current sealing key.";
        case "published-step-failed":
            return `Your profile now publishes this browser's current sealing key, but a later step failed: the files of the profile it replaces stay pinned. ${note.reason}`;
        case "not-published":
            return "The profile update did not confirm, so the key is not published. This browser keeps it as its current key.";
        case "not-signed":
            return "Your wallet did not sign the key, so nothing was published. This browser keeps it as its current key.";
        case "no-signer":
            return "Your wallet is not ready to sign, so nothing was published. Reconnect it and publish again.";
        case "not-kept":
            return "This browser refused to keep the key, so nothing was published.";
        case "kept-not-current":
            return "This browser keeps the new key but refused to mark it current, so nothing was published. Mark it current below, then publish it.";
        case "no-profile":
            return "No member profile is loaded for this wallet, so no profile update was sent and the key is not published. This browser keeps it.";
        case "made-current":
            return "The key is this browser's current key.";
        case "not-made-current":
            return "This browser refused to mark the key current; the current key is as it was.";
        case "removed":
            return "The key is gone from this browser.";
        case "not-removed":
            return "This browser refused to remove the key: it is still kept here.";
    }
}

export function MemberSealingKeyPanel({
    address, existingProfile, save, saving,
}: {
    address: string | undefined;
    existingProfile: MemberProfileMetadata | null;
    /** The profile save (`useUpdateMemberProfile().save`). */
    save: (patch: Partial<MemberProfileMetadata>) => Promise<void>;
    saving: boolean;
}) {
    const chainId = useChainId();
    const sign = useSealingKeySigner();
    const holder: WitnessHolder | null = address ? { address, chainId } : null;
    const [round, setRound] = useState(0);
    const [kept, setKept] = useState(() => heldSealingKeys(holder));
    const keyInputsChanged = useDepsChanged([address, chainId, round]);
    if (keyInputsChanged) setKept(heldSealingKeys(holder));
    const [publishedNow, setPublishedNow] = useState<string | null>(null);
    const profileChanged = useDepsChanged([existingProfile, address, chainId]);
    if (profileChanged) setPublishedNow(null);
    // Whether the profile's key carries the wallet's own signature, read for
    // the key it was read for: a key read before its check lands is told as
    // neither published nor unsigned.
    const [verdict, setVerdict] = useState<{ key: MemberSealingKey; signed: boolean } | null>(null);
    const profileKey = existingProfile?.handoffSealingKey;
    useEffect(() => {
        if (!profileKey || !address) return;
        let canceled = false;
        void verifyPublishedSealingKey(profileKey, { member: address, chainId }).then((v) => {
            if (!canceled && v.status !== "absent") setVerdict({ key: profileKey, signed: v.status === "present" });
        });
        return () => { canceled = true; };
    }, [profileKey, address, chainId]);
    const checked = profileKey && verdict?.key === profileKey ? verdict : null;
    const published = publishedNow ?? (checked?.signed ? checked.key.publicKeyHex : null);
    const unsigned = publishedNow === null && checked !== null && !checked.signed;
    // While the check is in flight the standing is told as a check, never as
    // a key that is or is not published.
    const standing: SealingKeyStanding = publishedNow === null && profileKey && address && !checked
        ? "checking"
        : sealingKeyStanding(kept, published, unsigned);
    const [note, setNote] = useState<SaveNote | null>(null);
    // The kept key whose removal waits for the member's confirmation.
    const [confirmRemove, setConfirmRemove] = useState<string | null>(null);

    const publish = useCallback(async (key: HeldSealingKey) => {
        setNote(null);
        if (!existingProfile) {
            setNote({ kind: "no-profile" });
            return;
        }
        if (!sign || !address) {
            setNote({ kind: "no-signer" });
            return;
        }
        let handoffSealingKey: MemberSealingKey;
        try {
            // The one wallet prompt: the wallet's signature over the key,
            // the chain id and its address. It moves no token.
            handoffSealingKey = await signedSealingKey({
                member: address as `0x${string}`, chainId, publicKeyHex: key.publicKeyHex,
                sign,
            });
        } catch {
            setNote({ kind: "not-signed", key });
            return;
        }
        try {
            await save({ handoffSealingKey });
            setPublishedNow(key.publicKeyHex.toLowerCase());
            setNote({ kind: "published" });
        } catch (e) {
            if (e instanceof ProfileUpdatedStepFailedError) {
                setPublishedNow(key.publicKeyHex.toLowerCase());
                setNote({ kind: "published-step-failed", reason: e.reason });
            } else {
                setNote({ kind: "not-published", key });
            }
        }
    }, [save, existingProfile, sign, address, chainId]);

    const makeKey = useCallback(async () => {
        if (!holder) return;
        const keypair = generateOrderKeypair();
        const key = { publicKeyHex: keypair.publicKeyHex, privateKeyHex: keypair.privateKeyHex };
        const result = keepSealingKey(holder, key);
        if (result !== "not-kept") setRound((n) => n + 1);
        if (result !== "current") {
            setNote({ kind: result });
            return;
        }
        await publish(key);
        // holder is rebuilt each render from address and chainId.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [address, chainId, publish]);

    const removeKey = useCallback((publicKeyHex: string) => {
        if (!holder) return;
        setNote({ kind: forgetSealingKey(holder, publicKeyHex) ? "removed" : "not-removed" });
        setConfirmRemove(null);
        setRound((n) => n + 1);
        // holder is rebuilt each render from address and chainId.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [address, chainId]);

    // Marking a kept key current is the member's own act: an import never
    // does it (`importKeptWitnessContent`).
    const makeCurrent = useCallback((key: HeldSealingKey) => {
        if (!holder) return;
        setNote({ kind: keepSealingKey(holder, key) === "current" ? "made-current" : "not-made-current" });
        setRound((n) => n + 1);
        // holder is rebuilt each render from address and chainId.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [address, chainId]);

    if (!holder) {
        return (
            <CeremonyPanelFrame testId="member-sealing-key" title="Your sealing keys">
                <p className="text-xs text-ink-body">Connect the member&apos;s wallet to make or publish its sealing key.</p>
            </CeremonyPanelFrame>
        );
    }

    const current = kept.current;
    return (
        <div className="space-y-4">
            <CeremonyPanelFrame testId="member-sealing-key" title="Your sealing keys">
                <p className="text-xs text-ink-body">
                    A sealing key is a key of its own, never your wallet&apos;s key. A party that sends you an order seals it to the
                    public half your profile publishes, so whoever carries the order reads none of its terms. This browser keeps the
                    private halves of the keys you made or imported, one of them current, and each opens the orders sealed to it.
                </p>
                <p className="text-xs text-ink-body" data-testid="member-sealing-key-standing" data-standing={standing}>
                    {STANDING_LINE[standing]}
                </p>
                {published !== null && sealingKeySchemeOf(published) !== SEALING_KEY_SCHEME && (
                    <p className="text-xs text-warning-fg" data-testid="member-sealing-key-older-kind">
                        Your profile publishes a key of the older kind. A quantum computer, if one is built, could open every copy
                        kept of an order sealed to it. Make a new key and publish it: new keys are of a kind made to hold against one.
                        Keep the old key to open the orders already sealed to it.
                    </p>
                )}
                <p className="text-xs text-ink-body" data-testid="member-sealing-key-signature">
                    Publishing a key asks your wallet for one signature, over the key, this chain and your address. It moves no
                    tokens. A party that seals an order to you checks that signature, so a copy of your profile served by anyone
                    else cannot name a key that is not yours.
                </p>
                <p className="text-xs text-warning-fg" data-testid="member-sealing-key-loss">
                    If this browser&apos;s storage is cleared and you kept no export, no one can open the orders sealed to your
                    keys, you included. Export them below and keep the file where only you can open it.
                </p>
                <div className="flex flex-wrap gap-2">
                    <Button size="sm" onClick={() => void makeKey()} disabled={saving} data-testid="member-sealing-key-make">
                        {kept.keys.length === 0 && !published ? "Make a key and publish it" : "Make a new key and publish it"}
                    </Button>
                    {current && standing !== "published-here" ? (
                        <Button size="sm" variant="secondary" onClick={() => void publish(current)} disabled={saving} data-testid="member-sealing-key-publish">
                            Publish this browser&apos;s current key
                        </Button>
                    ) : null}
                </div>
                {kept.keys.length > 0 && (
                    <p className="text-xs text-ink-muted" data-testid="member-sealing-key-make-note">
                        A new key is added beside the keys this browser keeps and becomes current. The keys made before still open
                        the orders sealed to them here, and in any browser you import their export into.
                    </p>
                )}
                {kept.keys.length > 0 && (
                    <ul className="space-y-2" data-testid="member-sealing-key-list">
                        {kept.keys.map((k) => {
                            const isCurrent = current?.publicKeyHex === k.publicKeyHex;
                            const isPublished = published?.toLowerCase() === k.publicKeyHex;
                            return (
                                <li key={k.publicKeyHex} className="space-y-1" data-testid={`member-sealing-key-${k.publicKeyHex}`}>
                                    <div className="flex flex-wrap items-center gap-2">
                                        <span className="font-mono text-xs text-ink-body">{shortKey(k.publicKeyHex)}</span>
                                        {isCurrent && <span className="text-xs text-ink-muted">current</span>}
                                        {isPublished && <span className="text-xs text-ink-muted">published in your profile</span>}
                                        {!isCurrent && (
                                            <Button size="sm" variant="secondary" onClick={() => makeCurrent(k)} disabled={saving} data-testid="member-sealing-key-make-current">
                                                Make this key current
                                            </Button>
                                        )}
                                        {confirmRemove !== k.publicKeyHex && (
                                            <Button size="sm" variant="secondary" onClick={() => setConfirmRemove(k.publicKeyHex)} disabled={saving} data-testid="member-sealing-key-remove">
                                                Remove this key
                                            </Button>
                                        )}
                                    </div>
                                    {confirmRemove === k.publicKeyHex && (
                                        <div className="space-y-1">
                                            <p className="text-xs text-warning-fg" data-testid="member-sealing-key-remove-warning">
                                                Orders sealed to this key then open nowhere: not in this browser, and not in any other
                                                that does not keep it. Export it first to keep them readable.
                                                {isPublished
                                                    ? " Your profile publishes this key, so parties go on sealing new orders to it until you publish another key."
                                                    : ""}
                                            </p>
                                            <div className="flex gap-2">
                                                <Button size="sm" variant="destructive" onClick={() => removeKey(k.publicKeyHex)} data-testid="member-sealing-key-remove-confirm">
                                                    Remove the key
                                                </Button>
                                                <Button size="sm" variant="secondary" onClick={() => setConfirmRemove(null)} data-testid="member-sealing-key-remove-cancel">
                                                    Keep it
                                                </Button>
                                            </div>
                                        </div>
                                    )}
                                </li>
                            );
                        })}
                    </ul>
                )}
                {saving && <p className="text-xs text-ink-muted" role="status">Saving your profile.</p>}
                {note && (
                    <div className="space-y-1">
                        <p className="text-xs text-ink-body" data-testid="member-sealing-key-note" data-kind={note.kind}>{noteLine(note)}</p>
                        {(note.kind === "not-published" || note.kind === "not-signed") && (
                            <Button size="sm" onClick={() => void publish(note.key)} disabled={saving} data-testid="member-sealing-key-publish-again">
                                Publish it again
                            </Button>
                        )}
                    </div>
                )}
            </CeremonyPanelFrame>
            <KeptPrivateContentPanel holder={holder} refreshKey={round} onChanged={() => setRound((n) => n + 1)} />
        </div>
    );
}
