"use client";

/**
 * MemberLanding — single entry point for `/members`. Conditionally
 * renders one of two views based on registration state:
 *
 *   - Connected, registered → RegisteredCard (dashboard).
 *   - Anything else (anonymous OR connected-unregistered) →
 *     the registration doorway (a link to /join and Begin — nothing the
 *     /join page already says is repeated here).
 *
 * Wizard sub-routes (/members/identity, /members/catalog, etc.) are
 * separate pages; only the doorway / dashboard split is collapsed here.
 */

import { useEffect, useState } from "react";
import Link from "@/components/shared/Link";
import { useRouter } from "next/navigation";
import { useAccount, usePublicClient } from "wagmi";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { TransactionReceipt } from "@/components/shared/TransactionReceipt";
import { GasCostLine } from "@/components/runtime/GasCostLine";
import { useMounted } from "@/lib/shared/useMounted";
import {
    useMemberProfile,
    useRegistrationDeposit,
    useWithdrawDeposit,
    useRequestWithdrawal,
    useWithdrawalStatus,
    useWithdrawalCooldown,
} from "@/lib/registries/useMembersRegistry";
import { DEFAULT_IPFS_SERVICE } from "@/lib/shared/ipfsService";
import { fetchMemberProfile } from "@/lib/registries/profileFetcher";
import { sellerPageHref } from "@/lib/registries/memberListing";
import { unpinSupersededProfileArtifacts } from "@/lib/registries/profileErasure";
import { extractErrorMessage } from "@/lib/shared/errors";
import { cooldownPhrase } from "@/lib/registries/cooldownPhrase";
import type { MemberProfileMetadata } from "@/lib/registries/memberProfileMetadata";
import { PENDING, readNetworkDocument, applyUntilCleanup, type NetworkRead } from "@/lib/shared/networkRead";
import { useDepsChanged } from "@/lib/shared/useDepsChanged";
import { formatToken } from "@/lib/shared/utils";
import { activeChain } from "@/lib/shared/chains";
import { NetworkReadFailedNotice } from "@/components/shared/NetworkReadFailedNotice";

/** A native-token amount (a stake) in the chain's own units. */
const nativeAmount = (amount: bigint) => formatToken(amount, activeChain.nativeCurrency.decimals);


export function MemberLanding() {
    const router = useRouter();
    const mounted = useMounted();
    const { address, status } = useAccount();
    const { read: registration, refetch } = useMemberProfile(address);
    const deposit = useRegistrationDeposit();
    const { pending, refetch: refetchWithdrawal } = useWithdrawalStatus(address);

    // NO doorway page: the reader arrives from /join already sold — a wallet
    // the chain says is unregistered goes STRAIGHT to Identity. The one
    // exception is a wallet that LEFT but is still owed its deposit:
    // redirecting it would strand the ETH behind a screen it can't reach, so
    // the claim surface renders here instead. The redirect is taken only on
    // the chain's ANSWERS — registration and pending stake both read; a
    // failed read of either says that the network could not be read, shows
    // no registration and redirects nowhere. A wallet
    // still connecting has not answered either: wagmi restores it after the
    // page loads, so only a wallet whose status is "disconnected" is sent on.
    const unregistered = registration.status === "present" && !registration.value.registered;
    const owedDeposit = pending.status === "present" && pending.value > 0n;
    const redirect = mounted
        && (status === "disconnected" || (unregistered && pending.status === "present" && !owedDeposit));
    useEffect(() => {
        if (redirect) router.replace("/members/identity");
    }, [redirect, router]);

    const loading = (
        <>
            <ManageHeader />
            <Card className="p-8 text-sm text-ink-muted">Loading…</Card>
        </>
    );
    if (!mounted || redirect) return loading;
    if (registration.status === "pending") return loading;
    if (registration.status === "failed") return <><ManageHeader /><ReadFailed /></>;
    if (registration.status === "absent") return <ManageHeader />;

    if (!registration.value.registered) {
        if (pending.status === "pending") return loading;
        if (pending.status === "failed") return <><ManageHeader /><ReadFailed /></>;
        if (pending.status === "absent") return <ManageHeader />;
        return (
            <>
                <ManageHeader />
                <PendingDepositNotice address={address} />
                <p className="text-base text-ink-body leading-relaxed">
                    To register again,{" "}
                    <Link href="/members/identity" className="text-ink-heading font-medium hover:underline">
                        start with Identity
                    </Link>.
                </p>
            </>
        );
    }

    return (
        <RegisteredCard
            address={address!}
            metadataURI={registration.value.metadataURI}
            registeredBlock={registration.value.registeredBlock}
            deposit={deposit.status === "present" ? deposit.value : undefined}
            onWithdrawn={() => { refetchWithdrawal(); void refetch(); }}
        />
    );
}

/** The line in the place of a membership read that failed: no registration,
 *  no deposit and no act is shown for it. */
function ReadFailed() {
    return <NetworkReadFailedNotice what="this address's membership" testId="member-read-failed" />;
}

/**
 * What the page IS, above the wallet gate. The static export prerenders the
 * pre-mount branch, so before this every visitor and every crawler met a bare
 * "Loading…" card with no heading. Sibling shape: `RewardsView` / `OrdersList`
 * keep their heading and prose above the gate rather than returning nothing.
 * It renders in the pre-dashboard states ONLY — the registered dashboard's own
 * h1 is the member's name, so the page carries exactly one h1 at any moment.
 */
function ManageHeader() {
    return (
        <header className="mb-6 space-y-2">
            <h1 className="text-heading-h1 text-ink-heading">Manage membership</h1>
            <p className="text-base text-ink-body leading-relaxed">
                The registered member&apos;s dashboard &mdash; view and edit the profile, leave
                the registry, reclaim a released stake; a wallet that is not registered is sent
                on to the enrollment steps.
            </p>
        </header>
    );
}

// ── Registered state ─────────────────────────────────────────────────────────

interface RegisteredCardProps {
    address: `0x${string}`;
    metadataURI: string;
    registeredBlock: bigint | null;
    deposit: bigint | undefined;
    onWithdrawn: () => void;
}

function RegisteredCard({
    address,
    metadataURI,
    registeredBlock,
    deposit,
    onWithdrawn,
}: RegisteredCardProps) {
    const [profileRead, setProfileRead] = useState<NetworkRead<MemberProfileMetadata>>(PENDING);
    const profile = profileRead.status === "present" ? profileRead.value : null;

    // A new profile URI reads as pending from the render it changes in
    // (`useDepsChanged`); the effect fetches only.
    const uriChanged = useDepsChanged([metadataURI]);
    if (uriChanged) setProfileRead(PENDING);

    useEffect(() => {
        // The shared reviver-backed, size-capped, cached fetcher — NOT a
        // hand-rolled fetch+JSON.parse: a member profile is
        // permissionless untrusted network JSON, so it routes through the same
        // prototype-pollution-stripping path every other profile read uses.
        // A profile no gateway answered with is `failed`; a document that is
        // no profile is `absent`. Either shows no heading, and no endless
        // loading line.
        return applyUntilCleanup(readNetworkDocument("MemberLanding.profile", () => fetchMemberProfile(metadataURI)), setProfileRead);
    }, [metadataURI]);

    return (
        <div className="space-y-8">
            <header className="space-y-2">
                {profileRead.status === "pending" && (
                    <p className="text-sm text-ink-muted">Loading profile…</p>
                )}
                {profile?.name && (
                    <h1 className="text-heading-h1 text-ink-heading">{profile.name}</h1>
                )}
                {profile?.specialty && (
                    <p className="text-sm text-ink-body">{profile.specialty}</p>
                )}
                <Link
                    href={sellerPageHref(address)}
                    className="inline-block text-sm text-ink-muted hover:text-ink-heading underline"
                >
                    View public profile →
                </Link>
            </header>

            <PendingDepositNotice address={address} />

            <ManageList
                deposit={deposit}
                registeredBlock={registeredBlock}
                onWithdrawn={onWithdrawn}
                metadataURI={metadataURI}
                profile={profile}
            />

            {/* Both calls stay visible: the profile
                view/edit above, AND the onboarding wizard — for a registered
                wallet the wizard re-walks the steps and publishing updates
                this profile in place. */}
            <p className="text-sm text-ink-muted">
                <Link
                    href="/members/identity"
                    className="underline hover:text-ink-heading"
                    data-testid="link-onboarding-wizard"
                >
                    Member onboarding wizard →
                </Link>{" "}
                Re-walk the registration steps; publishing updates this profile in place.
            </p>
        </div>
    );
}

/**
 * Single-column muted list of management entry-points. Profile,
 * Catalog, Assemblies, Agents are placeholders until the edit/
 * delete UI ships; Withdraw is live but de-emphasized — last row,
 * same visual weight, action revealed on click.
 *
 * "Muted that doesn't attract attention" per user direction: no
 * card chrome, low-contrast text, simple divided rows. The page's
 * focus is the member's identity at the top; the manage list is
 * a sidebar in disguise.
 */
function ManageList({
    deposit,
    registeredBlock,
    onWithdrawn,
    metadataURI,
    profile,
}: {
    deposit: bigint | undefined;
    registeredBlock: bigint | null;
    onWithdrawn: () => void;
    metadataURI: string;
    profile: MemberProfileMetadata | null;
}) {
    const items: Array<{ label: string; description: string; href: string | null }> = [
        { label: "Identity", description: "Name, description, tokens, location.", href: "/members/edit/identity" },
        { label: "Sell through", description: "Process designs you sell through; the data you sell from those trades.", href: "/members/edit/processes" },
        { label: "Buy through", description: "Process designs you buy through; the data you sell from those trades.", href: "/members/edit/buyer" },
        { label: "Catalog", description: "Items.", href: "/members/edit/catalog" },
        { label: "Agents", description: "Service endpoints.", href: "/members/edit/agents" },
        { label: "Endpoints", description: "Your own IPFS node or pinning service, RPC, gateway, analyst — this browser only.", href: "/endpoints" },
    ];
    return (
        <ul className="border-t border-default text-sm">
            {items.map((item) =>
                item.href ? (
                    <li key={item.label} className="border-b border-default">
                        <Link
                            href={item.href}
                            className="flex items-baseline justify-between gap-4 py-3 text-ink-muted hover:bg-paper-200 -mx-3 px-3 transition-colors"
                        >
                            <div>
                                <span className="text-ink-body">{item.label}</span>
                                <span className="ml-2 text-xs">{item.description}</span>
                            </div>
                            <span className="text-xs underline">Edit →</span>
                        </Link>
                    </li>
                ) : (
                    <li
                        key={item.label}
                        className="flex items-baseline justify-between gap-4 py-3 border-b border-default text-ink-muted"
                        aria-disabled="true"
                    >
                        <div>
                            <span className="text-ink-body">{item.label}</span>
                            <span className="ml-2 text-xs">{item.description}</span>
                        </div>
                        <span className="text-xs">Edit coming next</span>
                    </li>
                ),
            )}
            <WithdrawRow
                deposit={deposit}
                onWithdrawn={onWithdrawn}
                metadataURI={metadataURI}
                profile={profile}
            />
        </ul>
    );
}

/**
 * The stake a wallet is owed after leaving, and the claim once its cooldown
 * has elapsed. Rendered in BOTH the registered and the left state — leaving
 * de-surfaces immediately, so this is the only surface a departed wallet has.
 */
function PendingDepositNotice({ address }: { address: `0x${string}` | undefined }) {
    const { pending, releaseAt, withdrawable, refetch } = useWithdrawalStatus(address);
    const { withdraw, withdrawCall, isPending, isConfirming, error } = useWithdrawDeposit();
    const [claimError, setClaimError] = useState<string | null>(null);
    const [claimed, setClaimed] = useState(false);
    // The leave step's receipt shape: hold the hash the claim returned and the
    // amount it reclaimed, and refetch (which redirects an unregistered wallet to the
    // wizard) only when the member presses Continue.
    const [receipt, setReceipt] = useState<{ hash: `0x${string}`; amount: bigint } | null>(null);

    if (receipt) {
        return (
            <Card className="p-4 mb-4 text-sm">
                <TransactionReceipt
                    className="space-y-2 text-ink-body"
                    testId="stake-reclaim-receipt"
                    prose={
                        <span className="font-semibold text-ink-heading">
                            Your stake is back in your wallet: {nativeAmount(receipt.amount)} tokens.
                        </span>
                    }
                    rows={[{ label: "Tx:", value: receipt.hash, transaction: receipt.hash }]}
                    rowsLayout="inline"
                    actions={
                        <Button
                            variant="outline"
                            size="sm"
                            onClick={() => {
                                setReceipt(null);
                                setClaimed(true);
                                refetch();
                            }}
                        >
                            Continue
                        </Button>
                    }
                />
            </Card>
        );
    }

    if (claimed || pending.status !== "present" || pending.value === 0n) return null;
    const owed = pending.value;
    // A failed `withdrawable` read offers no claim; a failed `releaseAt` read
    // says no date.
    if (withdrawable.status === "absent" || withdrawable.status === "failed") return null;

    // `withdrawable` is the CHAIN's answer. Do not reintroduce a
    // `Date.now() >= releaseAt` comparison here: `releaseAt` is a block
    // timestamp, the two clocks drift, and the comparison disabled a
    // legitimate claim outright. `releaseAt` is still shown,
    // as human-readable context only.
    const canClaim = withdrawable.status === "present" && withdrawable.value;
    const busy = isPending || isConfirming;

    async function handleClaim() {
        setClaimError(null);
        // The amount is read before the claim: after it, the chain's pending
        // stake reads zero.
        const amount = owed;
        try {
            const hash = await withdraw();
            setReceipt({ hash, amount });
        } catch (e: unknown) {
            setClaimError(extractErrorMessage(e, String(e)));
        }
    }

    return (
        <Card className="p-4 mb-4 text-sm space-y-2">
            <p className="text-ink-body">
                <span className="font-semibold text-ink-heading">
                    {nativeAmount(owed)} tokens held for you.
                </span>{" "}
                {canClaim
                    ? "The cooldown has passed — you can take it back now."
                    : releaseAt.status === "present"
                        ? `Released ${new Date(Number(releaseAt.value) * 1000).toLocaleString()}. You are already de-listed; only the stake is still waiting.`
                        : null}
            </p>
            <Button variant="outline" size="sm" onClick={handleClaim} disabled={!canClaim || busy}>
                {busy ? "Reclaiming…" : "Reclaim stake"}
            </Button>
            {/* The gas of the claim alone: the stake comes back to the wallet, and this line never states it. */}
            {canClaim && !busy && <GasCostLine call={withdrawCall} testId="stake-reclaim-gas-cost" />}
            {(claimError || error) && (
                <p className="text-xs text-error-fg" role="alert">
                    {claimError ?? extractErrorMessage(error, String(error))}
                </p>
            )}
        </Card>
    );
}

function WithdrawRow({
    deposit,
    onWithdrawn,
    metadataURI,
    profile,
}: {
    deposit: bigint | undefined;
    onWithdrawn: () => void;
    metadataURI: string;
    profile: MemberProfileMetadata | null;
}) {
    const { address } = useAccount();
    const client = usePublicClient();
    const { requestWithdrawal, requestWithdrawalCall, isPending, isConfirming, isSuccess, hash, error } = useRequestWithdrawal();
    const { data: cooldown } = useWithdrawalCooldown();
    const [submitError, setSubmitError] = useState<string | null>(null);
    const [confirming, setConfirming] = useState(false);
    const [receiptHash, setReceiptHash] = useState<`0x${string}` | null>(null);
    const isProcessing = isPending || isConfirming;

    // Hold the receipt visible after success — let the member dismiss
    // it explicitly. Only then does the parent refetch (which causes the
    // dashboard → doorway transition, removing this row from the DOM).
    // Set during render: the receipt shows in the render the success lands in.
    if (isSuccess && hash && !receiptHash) {
        setReceiptHash(hash);
    }

    async function handleWithdraw() {
        setSubmitError(null);
        if (!client || !address) {
            setSubmitError("No public client / wallet — reload and retry.");
            return;
        }
        try {
            await requestWithdrawal();
            setConfirming(false);
        } catch (e: unknown) {
            setSubmitError(extractErrorMessage(e, String(e)));
            return;
        }
        // De-surfaced on-chain — complete the erasure locally NOW, at the
        // request, not at the later claim: the member has left, so nothing
        // of theirs should stay published while the cooldown runs. A
        // refused unpin is shown in the receipt view; the request itself stands.
        try {
            await unpinSupersededProfileArtifacts({
                ipfs: DEFAULT_IPFS_SERVICE,
                priorProfileUri: metadataURI,
                priorProfile: profile,
                nextProfile: null,
            });
        } catch (e: unknown) {
            setSubmitError(
                `You have left the registry; your profile files stay pinned. ${extractErrorMessage(e, String(e))}`,
            );
        }
    }

    // ── Receipt state: success, awaiting the member's dismissal ──
    if (receiptHash) {
        return (
            <TransactionReceipt
                as="li"
                className="py-3 border-b border-default space-y-2 text-sm text-ink-body"
                prose={
                    <>
                        <span className="font-semibold text-ink-heading">You have left the registry.</span>
                        {" "}You are de-listed from discovery straight away. Your stake of
                        {" "}{deposit !== undefined ? nativeAmount(deposit) : "…"} tokens
                        {" "}is reclaimable
                        {cooldown !== undefined && cooldown > 0n
                            ? " once the cooldown has passed — come back to this page for it."
                            : " now — come back to this page for it."}
                    </>
                }
                rows={[{ label: "Tx:", value: receiptHash, transaction: receiptHash }]}
                rowsLayout="inline"
                actions={
                    <>
                        {submitError && (
                            <p className="text-xs text-error-fg" role="alert">
                                {submitError}
                            </p>
                        )}
                        <Button
                            variant="outline"
                            size="sm"
                            onClick={() => {
                                setReceiptHash(null);
                                setSubmitError(null);
                                onWithdrawn();
                            }}
                        >
                            Continue
                        </Button>
                    </>
                }
            />
        );
    }

    if (!confirming) {
        const amount = deposit !== undefined ? nativeAmount(deposit) : undefined;
        const depositLabel = amount !== undefined ? `stake of ${amount} tokens` : "stake";
        return (
            <li className="flex items-baseline justify-between gap-4 py-3 border-b border-default text-ink-muted">
                <div>
                    <span className="text-ink-body">Leave the registry</span>
                    <span className="ml-2 text-xs">De-lists you from discovery straight away; the {depositLabel} follows {cooldownPhrase(cooldown)}.</span>
                </div>
                <Button
                    type="button"
                    variant="link"
                    size="sm"
                    onClick={() => setConfirming(true)}
                    className="px-0 text-xs text-inherit underline hover:text-ink-heading"
                >
                    Begin
                </Button>
            </li>
        );
    }

    return (
        <li className="py-3 border-b border-default space-y-2 text-sm text-ink-body">
            <p className="text-xs">
                Two steps, deliberately. This one clears your registration and de-lists you from discovery immediately — the stake is what keeps you surfaced — and you can register again at once. The stake of {deposit !== undefined ? nativeAmount(deposit) : "…"} tokens is released separately{cooldown !== undefined && cooldown > 0n ? ", after a cooldown" : ""}; a stake that could be recycled the moment you left would not price anything. Your profile and catalog pins are unpinned as part of this step.
            </p>
            <div className="flex items-center gap-3">
                <Button variant="outline" size="sm" onClick={handleWithdraw} disabled={isProcessing}>
                    {isProcessing ? "Leaving…" : "Confirm and leave"}
                </Button>
                <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => setConfirming(false)}
                    disabled={isProcessing}
                    className="px-0 text-xs text-ink-muted hover:bg-transparent hover:text-ink-heading"
                >
                    Cancel
                </Button>
            </div>
            {/* The gas of the request alone: it sends no tokens, and the stake follows later, by its own claim. */}
            {!isProcessing && <GasCostLine call={requestWithdrawalCall} testId="leave-gas-cost" />}
            {(submitError || error) && (
                <p className="text-xs text-error-fg" role="alert">
                    {submitError ?? extractErrorMessage(error, String(error))}
                </p>
            )}
        </li>
    );
}

