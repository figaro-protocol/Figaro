"use client";

/**
 * RewardsView — the designer-rewards minter's runtime surface at `/rewards`. Not an admin
 * panel and not an application form: usage is COUNTED ON CHAIN as it happens
 * (each seller of a resolved process is one count of the process design its
 * first order names, proven present in the agreement both parties signed), a period's
 * counts stop moving the moment it ends, and the designer who registered
 * it then claims its process designs' share of that period's allocation. There is
 * nothing to post, bond, challenge or adjudicate. The marketing telling lives
 * on the designer-rewards page it links; this page is the doing surface.
 *
 * What it reads, and for whom. The periods are public and read with no
 * address: each one's allocation, the sum released through it, what was
 * minted from it, whether it closed, and its total tally; and the minter's
 * reserve, divisor and the sum released so far. One address's part (its accrual, `claimable`, `claimed`, its live
 * member stake, its seasoning as a seller and its sales not yet counted) is
 * read for the connected wallet or for the address `?wallet=0x…` names; with
 * neither, the hook reads none of it and the page shows none of it. The claim
 * is the one act, signed by the connected wallet, so it is offered only when
 * the connected wallet is the address shown.
 */

import Link from "@/components/shared/Link";
import { useEffect, useState } from "react";
import { useAccount } from "wagmi";
import { useViewedWallet } from "@/lib/shared/viewedWallet";
import { hexEqual } from "@/lib/shared/evm";
import { tokenFigure } from "@/lib/shared/utils";
import { formatBlockTimestamp } from "@/lib/shared/formatTimestamp";
import { truncateHex } from "@/lib/shared/formatHex";
import useTokenDecimals from "@/lib/core/useTokenDecimals";
import useTokenBalance from "@/lib/core/useTokenBalance";
import { Button } from "@/components/ui/Button";
import { WalletGate, STRANGER_EXPLAINER } from "@/components/runtime/WalletGate";
import { GasCostLine } from "@/components/runtime/GasCostLine";
import { useRpgfRewards, type RpgfPeriodState } from "@/lib/rewards/useRpgfRewards";
import { REWARDS_CONTRACTS } from "@/lib/rewards/contracts";
import { extractErrorMessage } from "@/lib/shared/errors";
import { NetworkReadFailedNotice } from "@/components/shared/NetworkReadFailedNotice";

/** The period's phase, DERIVED from chain state — never stored. The page
 *  shows the periods up to the one open now, so an unclosed period is the
 *  one accruing. "claimed" and "claimable" are one address's reads
 *  (`claimed`, `claimable`): with no address named the hook reads neither,
 *  and a closed period is only "closed". */
function periodStatus(t: RpgfPeriodState, addressNamed: boolean): string {
    if (t.periodClosed) {
        if (!addressNamed) return "closed";
        return t.claimed ? "claimed" : "claimable";
    }
    return "accruing";
}

/** A chain time, in UTC. */
function utc(seconds: bigint): string {
    return `${formatBlockTimestamp(seconds, { dateStyle: "long", timeStyle: "short", timeZone: "UTC" })} UTC`;
}

export function RewardsView() {
    const { address: connected } = useAccount();
    // The address whose accrual is shown: the connected wallet, or the one
    // ?wallet=0x… names. Undefined when neither: the periods still show.
    const account = useViewedWallet(connected);
    // The claim is signed by the connected wallet, for the address shown.
    const canClaim = !!connected && hexEqual(connected, account);
    const whose = connected ? "Your" : "This address's";
    // The read decides the claim only when the connected wallet may claim for
    // the address shown; any other address is display.
    const rewards = useRpgfRewards(account, { ownAct: canClaim });
    // The periods and the member gate once the chain has answered; a failed
    // read renders nothing below, a read in flight the loading line.
    const periods = rewards.read.status === "present" ? rewards.read.value.periods : [];
    const memberLive = rewards.read.status === "present" ? rewards.read.value.memberLive : null;
    const minterState = rewards.read.status === "present" ? rewards.read.value.minter : null;
    const genesis = rewards.read.status === "present" ? rewards.read.value.genesis : null;
    const seller = rewards.read.status === "present" ? rewards.read.value.seller : null;
    const { decimals: florinDecimals } = useTokenDecimals(REWARDS_CONTRACTS.florinToken as `0x${string}` | undefined);
    const [busy, setBusy] = useState<string | null>(null);
    const [error, setError] = useState("");
    // The florin balance, read again whenever the rewards read is (a claim
    // moves both).
    const { read: florinRead, refetch: refetchFlorin } = useTokenBalance(
        REWARDS_CONTRACTS.florinToken as `0x${string}` | undefined,
        account,
    );
    const florinBalance = florinRead.status === "present" ? florinRead.value : null;
    useEffect(() => {
        refetchFlorin();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [rewards.read]);

    // No whole-view mounted gate: everything above the WalletGate children is
    // hydration-stable (config-derived `available`, static prose), and
    // WalletGate gates its own children on mounted — a blanket `return null`
    // here made the server render an empty body (probe move 10's finding).
    const act = async (label: string, run: () => Promise<unknown>) => {
        setBusy(label);
        setError("");
        try {
            await run();
        } catch (e) {
            setError(extractErrorMessage(e, "The transaction failed."));
        } finally {
            setBusy(null);
        }
    };

    return (
        <section className="container mx-auto px-6 pt-24 pb-16 max-w-3xl" data-testid="rewards-page">
            <h1 className="text-heading-h1 text-ink-heading mb-3">Claim rewards</h1>
            <p className="text-base text-ink-body leading-relaxed mb-8">
                The 600M florins reserved for the designers of process designs. Usage is
                counted on chain as it happens: each seller of a resolved process is one count of the
                process design its first order names, proven present in the agreement both parties
                signed, once the seller&apos;s member stake has stood the seasoning time. Counts fall
                into fixed periods. Once a period ends its counts are final, and the minter allocates
                it: a period with counted use releases a fixed fraction of the florins still in the
                reserve, and a period with none releases nothing. Each designer claims its process
                designs&apos; count over the period&apos;s total. Nothing is posted, bonded, or
                disputed; there is no committee and no application.
            </p>
            <p className="text-sm text-ink-muted mb-8">
                <Link href="/rpgf" className="hover:underline text-ink-heading">
                    How the reward works &rarr;
                </Link>
            </p>

            {!rewards.available && (
                <p className="text-base text-ink-muted" data-testid="rewards-unavailable">
                    The rewards minter is not configured on this network.
                </p>
            )}

            {/* The claim's prerequisite, never a wall: the periods show below it. */}
            {!connected && (
                <WalletGate
                    explainer={STRANGER_EXPLAINER}
                    hint={account
                        ? "This is the named address's accrual. A claim is signed by that wallet: connect it to claim a closed period."
                        : "The periods below are public. Connect a wallet to read your accrual and claim a closed period, or name any address with ?wallet=0x… to read its accrual."}
                >
                    {null}
                </WalletGate>
            )}

            {minterState && (
                <p className="text-sm text-ink-muted mt-6" data-testid="minter-state">
                    Reserve: <span className="font-mono">{tokenFigure(minterState.reserve, florinDecimals)}</span> FLORIN ·
                    released so far: <span className="font-mono">{tokenFigure(minterState.released, florinDecimals)}</span> FLORIN ·
                    each period with counted use releases 1/<span className="font-mono">{minterState.divisor.toString()}</span> of
                    what is left · periods allocated: <span className="font-mono">{minterState.finalizedThrough}</span>
                </p>
            )}

            {seller && seller.status === "present" && (
                <div className="text-sm text-ink-muted mt-6" data-testid="seller-seasoning">
                    <p>
                        {seller.value.countableAt === null
                            ? <>{connected ? "You hold" : "This address holds"} no live member stake: no sale of {connected ? "yours" : "its"} is counted.</>
                            : seller.value.seasoned
                                ? <>{whose} member stake has stood the seasoning time: {connected ? "your" : "its"} sales count.</>
                                : <>{whose} sales count from {utc(seller.value.countableAt)}, once {connected ? "your" : "its"} member stake has stood the seasoning time.</>}
                    </p>
                    {seller.value.uncounted.length > 0 && (
                        <ul className="mt-2 space-y-1" data-testid="seller-uncounted">
                            {seller.value.uncounted.map((u) => (
                                <li key={u.processId} className="font-mono break-all" data-testid={`seller-uncounted-${u.processId.toLowerCase()}`}>
                                    <span className="font-sans">process </span>{truncateHex(u.processId, { head: 10, tail: 0 })}
                                    <span className="font-sans"> — {
                                        u.state === "deferred"
                                            ? (u.deferral?.countableAt !== undefined ? `not yet countable, until ${utc(u.deferral.countableAt)}` : "not countable until a member stake stands the seasoning time")
                                            : u.state === "countable"
                                                ? "countable now, not yet sent"
                                                : u.state === "unattributed"
                                                    ? "waits for its first order to name its process design"
                                                    : "its period has closed: this sale no longer adds to it"
                                    }</span>
                                </li>
                            ))}
                        </ul>
                    )}
                </div>
            )}

            {account && florinBalance !== null && (
                <p className="text-sm text-ink-muted mt-6 mb-6" data-testid="florin-balance">
                    {whose} florin balance: <span className="font-mono">{tokenFigure(florinBalance, florinDecimals)}</span>
                </p>
            )}

            {rewards.available && rewards.read.status === "pending" && (
                <p className="text-base text-ink-muted mt-6" data-testid="rewards-loading">
                    {account
                        ? <>Reading periods and {connected ? "your" : "this address's"} accrual from the chain&hellip;</>
                        : <>Reading the reward periods from the chain&hellip;</>}
                </p>
            )}
            {/* A failed read says that the network could not be read, and shows
                no period; a read with nothing to read shows nothing. */}
            {rewards.available && rewards.read.status === "failed" && (
                <div className="mt-6">
                    <NetworkReadFailedNotice what="the reward periods" testId="rewards-read-failed" />
                </div>
            )}
            {rewards.available && rewards.read.status === "present" && periods.length === 0 && (
                <p className="text-base text-ink-muted mt-6" data-testid="rewards-no-periods">
                    No reward period is open yet{genesis !== null && <>: the first opens {utc(genesis)}</>}. Usage
                    starts counting the moment it opens.
                    {connected && (
                        <> Design a process design and the processes run from it accrue to this wallet here.</>
                    )}
                </p>
            )}
            <div className="space-y-6 mt-6">
                {periods.map((t) => {
                    const status = periodStatus(t, !!account);
                    return (
                        <div
                            key={t.periodId}
                            className="border border-edge-muted rounded-lg p-5"
                            data-testid={`period-card-${t.periodId}`}
                        >
                            <div className="flex items-baseline justify-between mb-2">
                                <h2 className="text-base font-semibold text-ink-heading">
                                    Period {t.periodId + 1}
                                </h2>
                                <span className="text-sm text-ink-muted" data-testid={`period-status-${t.periodId}`}>
                                    {status}
                                </span>
                            </div>
                            {/* The end as the chain holds it (`UsageCounter.periodEnd`), in UTC;
                                whether it has passed is the chain's `periodClosed`, never the
                                device's clock. A failed read leaves this place empty. */}
                            {t.periodEnd.status === "present" && (
                                <p className="text-sm text-ink-muted mb-1" data-testid={`period-end-${t.periodId}`}>
                                    {t.periodClosed ? "Ended" : "Ends"}{" "}
                                    {utc(t.periodEnd.value)}, by the chain&apos;s clock
                                </p>
                            )}
                            <p className="text-sm text-ink-muted mb-1" data-testid={`period-allocation-${t.periodId}`}>
                                {t.finalized ? "Allocated" : "Allocated if it were allocated now"}:{" "}
                                <span className="font-mono">{tokenFigure(t.allocation, florinDecimals)}</span> FLORIN
                                {/* Its own read: one that failed is left out. */}
                                {t.released.status === "present" && (
                                    <> · released through it <span className="font-mono">{tokenFigure(t.released.value, florinDecimals)}</span> FLORIN</>
                                )}
                            </p>
                            <p className="text-sm text-ink-muted mb-1" data-testid={`period-total-tally-${t.periodId}`}>
                                period count across all process designs:{" "}
                                <span className="font-mono">{t.totalTally.toString()}</span> · minted so far{" "}
                                {tokenFigure(t.minted, florinDecimals)} FLORIN
                            </p>
                            {t.accruals.length > 0 && (
                                <div className="mt-3 mb-3" data-testid={`period-accruals-${t.periodId}`}>
                                    <p className="text-sm text-ink-body mb-1">
                                        {whose} process designs in this period (count{" "}
                                        <span className="font-mono">{t.myTally.toString()}</span>):
                                    </p>
                                    <ul className="text-sm text-ink-muted space-y-1">
                                        {t.accruals.map((a) => (
                                            <li
                                                key={a.processDesignHash}
                                                className="font-mono break-all"
                                                data-testid={`period-accrual-${t.periodId}-${a.processDesignHash.toLowerCase()}`}
                                            >
                                                <span className="font-sans">process design </span>{a.label} — {a.tally.toString()} count
                                                {a.tally === 1n ? "" : "s"}: one for each seller of each process
                                            </li>
                                        ))}
                                    </ul>
                                </div>
                            )}
                            {account && t.accruals.length === 0 && (
                                <p className="text-sm text-ink-muted mb-3" data-testid={`period-no-accrual-${t.periodId}`}>
                                    Nothing {connected ? "you" : "this address"} designed has carried trade in this period yet.
                                </p>
                            )}
                            {account && t.periodClosed && !t.claimed && t.claimable > 0n && (
                                <p className="text-sm text-ink-body mb-3" data-testid={`period-claimable-${t.periodId}`}>
                                    Claimable: <span className="font-mono">{tokenFigure(t.claimable, florinDecimals)}</span> FLORIN
                                </p>
                            )}
                            <div className="flex flex-wrap gap-3">
                                {status === "accruing" && (
                                    <p className="text-sm text-ink-muted" data-testid={`period-accruing-${t.periodId}`}>
                                        Still accruing — this period opens for claims when it ends.
                                    </p>
                                )}
                                {canClaim && t.periodClosed && !t.claimed && (
                                    <Button
                                        data-testid={`claim-${t.periodId}`}
                                        disabled={busy !== null || t.claimable === 0n || memberLive === false}
                                        onClick={() => act("claim", () => rewards.claim(t.periodId))}
                                    >
                                        {busy === "claim" ? "Claiming…" : "Claim my share"}
                                    </Button>
                                )}
                                {canClaim && t.periodClosed && !t.claimed && busy === null && t.claimable > 0n && memberLive !== false && (
                                    <GasCostLine call={rewards.claimCall(t.periodId)} testId={`claim-gas-cost-${t.periodId}`} />
                                )}
                                {canClaim && memberLive === false && !t.claimed && (
                                    <p className="text-sm text-ink-muted" data-testid={`member-stake-note-${t.periodId}`}>
                                        A claim needs a live member stake: the minter rewards a designer only while it is a member.{" "}
                                        <Link href="/members" className="underline">Register as a member</Link>, then claim.
                                    </p>
                                )}
                                {account && t.claimed && (
                                    <p className="text-sm text-ink-muted" data-testid={`period-claimed-${t.periodId}`}>
                                        Claimed — each process design is rewarded once per period.
                                    </p>
                                )}
                            </div>
                        </div>
                    );
                })}
            </div>

            {error && (
                <p className="text-sm text-error-fg mt-6 break-all" data-testid="rewards-error">
                    {error}
                </p>
            )}
        </section>
    );
}
