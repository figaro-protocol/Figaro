"use client";

/**
 * TokenContractPanel — what the bond's token's own contract can do to the
 * bond, shown to a party before its own signature: on `/s/checkout` before
 * the buyer signs, on `/sign` before the seller's accept or counter-sign and
 * before the buyer's signature there, and on the "Your turn" card of
 * `/orders`.
 *
 * It renders the SDK's `readTokenReport` (`sdk/src/tokenReport.ts`) through
 * `useTokenContractRead`, read-only and ungated: it blocks no act, and
 * signing stays the party's decision. FigaroCore treats every ERC-20 token
 * alike and adds no switch over a trade, and removes none the token carries
 * (docs/DESIGN_DECISIONS.md § 9); this is one builder's reading of that
 * token's contract at one block, for the party to weigh.
 *
 * The read's ladder is `RegistryListState`'s: no token named renders nothing
 * (absent), a read in flight the loading line, a read that reached no block
 * the one line of `NetworkReadFailedNotice`, no finding the empty sentence,
 * which lists the five properties read and says that a rebase is not read.
 * A `not-determined` finding shows the SDK's reason; only a reason that is
 * an RPC failure is said to be the network not read.
 *
 * The fee-on-transfer probe and the probe for a call to an account's code
 * each simulate a transfer from the signing party's own
 * wallet of the amount its one order pulls. They run only once the wallet's
 * balance is read and holds that amount: the simulation sets no balance, so
 * a wallet that does not yet hold the token (a bond funded by a swap) would
 * only make the transfer revert, and the panel says so instead.
 */

import type { TokenFinding, TokenReportProbe, UpgradeStorageName, ResolutionUniverse } from "@figaro-protocol/sdk";
import { useTokenContractRead } from "@/lib/core/useTokenContractRead";
import useTokenBalance from "@/lib/core/useTokenBalance";
import useTokenDecimals from "@/lib/core/useTokenDecimals";
import { useTokenSymbol } from "@/hooks/useTokenSymbol";
import { mapRead, presentValue } from "@/lib/shared/networkRead";
import { tokenFigureWithSymbol } from "@/lib/shared/utils";
import { RegistryListState } from "@/components/shared/RegistryListState";

export interface TokenContractPanelProps {
    /** The token of the process; undefined while it is not picked. */
    token: `0x${string}` | undefined;
    /** The signing party's own address; undefined with no wallet. */
    holder: `0x${string}` | undefined;
    /** What the party's one order pulls from it at commit; undefined while unknown. */
    amount: bigint | undefined;
    /** The path the order is signed for; null while it is not known. */
    path: ResolutionUniverse | null;
    testId: string;
}

const UPGRADE_STORAGE_KEY_NAME: Record<UpgradeStorageName, string> = {
    "eip1967-implementation": "EIP-1967 implementation storage slot",
    "eip1967-admin": "EIP-1967 admin storage slot",
    "eip1967-beacon": "EIP-1967 beacon storage slot",
    "eip1822-proxiable": "EIP-1822 storage slot",
};

const PROPERTY: Record<TokenFinding["property"], string> = {
    upgrade: "Upgrade",
    pause: "Pause",
    "fee-on-transfer": "Takes a part of a transfer",
    blocklist: "Blocklist",
    "holder-call": "Calls an account's code on a transfer",
};

/** A reason the SDK gives when a request to the node failed, as opposed to
 *  a call that ran and refused (`rpcFailureLine` in `sdk/src/balanceTrace.ts`:
 *  "eth_… failed: …", and "… could not be called: …" for an `eth_call` the
 *  node did not answer). */
function isRpcFailure(reason: string): boolean {
    return /eth_\w+ failed:|could not be called:/.test(reason);
}

/** Why the probe did not run, when the panel withheld it. */
type ProbeWithheld = "short" | null;

function decideProbe(
    holder: `0x${string}` | undefined,
    amount: bigint | undefined,
    balance: ReturnType<typeof useTokenBalance>["read"],
): { probe: TokenReportProbe | undefined; ready: boolean; withheld: ProbeWithheld } {
    if (!holder || amount === undefined || amount <= 0n) return { probe: undefined, ready: true, withheld: null };
    if (balance.status === "pending") return { probe: undefined, ready: false, withheld: null };
    if (balance.status !== "present") return { probe: undefined, ready: true, withheld: null };
    if (balance.value < amount) return { probe: undefined, ready: true, withheld: "short" };
    return { probe: { holder, amount }, ready: true, withheld: null };
}

export function TokenContractPanel({ token, holder, amount, path, testId }: TokenContractPanelProps) {
    const { read: balance } = useTokenBalance(token, holder);
    const { decimals } = useTokenDecimals(token);
    const { data: symbol } = useTokenSymbol(token ?? "");
    const { probe, ready, withheld } = decideProbe(holder, amount, balance);
    const read = useTokenContractRead(token, probe, ready);
    const report = presentValue(read);
    const figure = (n: bigint) => tokenFigureWithSymbol(n, decimals, symbol);
    const onBatch = path === "batch";

    if (!token) return null;

    return (
        <div className="space-y-2 border-t border-default pt-3 text-xs text-ink-body" data-testid={testId}>
            <p className="font-semibold text-ink-primary">What this token&apos;s contract can do</p>
            <p className="text-ink-muted" data-testid={`${testId}-intro`}>
                This page reads the token&apos;s own contract on the chain before you sign. It is one builder&apos;s
                tool and a reading at one block: it finds what its reads can find, and it does not judge the token.
                FigaroCore adds no power over the token and removes none its contract gives. Whether to sign is your
                decision.
            </p>
            <RegistryListState
                read={mapRead(read, (r) => r.findings)}
                testId={testId}
                what="this token's contract"
                loading="Reading this token's contract…"
                empty={
                    <>
                        The reads found none of these five: an upgrade storage location set, a <code>paused()</code> function, a part
                        kept from a transfer, a blocklist function, a call to an account&apos;s code on a transfer. That is not a
                        statement that the token has none.
                        A rebase is not read.
                    </>
                }
            >
                {(findings) => (
                    <ul className="space-y-2" data-testid={`${testId}-findings`}>
                        {findings.map((f, i) => (
                            <li key={i} className="space-y-0.5" data-testid={`${testId}-finding-${f.property}-${f.certainty}`}>
                                <p>
                                    <span className="font-semibold">{PROPERTY[f.property]}</span>{" "}
                                    <span className="text-ink-muted">({f.certainty === "not-determined" ? "not determined" : f.certainty})</span>
                                    {": "}
                                    {findingLine(f, { figure, onBatch, withheld, amount })}
                                </p>
                                {"backedBy" in f && (
                                    <p className="font-mono break-all text-ink-muted" data-testid={`${testId}-backed-by`}>{f.backedBy}</p>
                                )}
                            </li>
                        ))}
                    </ul>
                )}
            </RegistryListState>
            {report && report.block !== null && (
                <p className="text-ink-muted" data-testid={`${testId}-block`}>
                    Read at block {report.block.toString()}.
                    {probe && ` The transfer was simulated from your wallet with ${figure(probe.amount)}, what your order pulls at commit. Nothing was sent.`}
                    {probe && onBatch && " On the batch path no bond moves at signing, and the verifier pulls only each party's net difference when the batch lands; the simulation measured the full amount, not the net."}
                </p>
            )}
        </div>
    );
}

function findingLine(
    f: TokenFinding,
    ctx: { figure: (n: bigint) => string; onBatch: boolean; withheld: ProbeWithheld; amount: bigint | undefined },
): string {
    const staysOpen = ctx.onBatch
        ? "the closing cannot pay, so the whole process stays open with every bond locked, and a batch that carries the transfer reverts whole."
        : "the closing cannot pay, so the whole process stays open with every bond locked.";
    if (f.certainty === "not-determined") {
        if ((f.property === "fee-on-transfer" || f.property === "holder-call") && ctx.withheld === "short" && ctx.amount !== undefined) {
            return `not measured, because your wallet does not yet hold ${ctx.figure(ctx.amount)} of this token, and the simulation moves only what the wallet holds.`;
        }
        return isRpcFailure(f.reason) ? `the network could not be read: ${f.reason}.` : `${f.reason}.`;
    }
    switch (f.property) {
        case "upgrade":
            return `the ${UPGRADE_STORAGE_KEY_NAME[f.standard]} is set to 0x${f.value.slice(-40)}. The contract's code can be replaced after you sign, while your bond is locked.`;
        case "pause":
            return f.paused
                ? `paused() answers true at this block: the token does not move now. A commit in it is refused, and while it stays paused ${staysOpen}`
                : `the contract has a paused() function, and it answers false at this block. While the token is paused, ${staysOpen}`;
        case "fee-on-transfer":
            return f.leg === "transferFrom"
                ? `a simulated transferFrom of ${ctx.figure(f.amount)} delivered ${ctx.figure(f.received)}. FigaroCore and the batch verifier each pull an exact bond, so a commit in this token is refused.`
                : `a simulated transfer of ${ctx.figure(f.amount)} delivered ${ctx.figure(f.received)}. The closing pays by transfer, so a party receives less than its order names.`;
        case "blocklist": {
            const answered = f.answer === undefined ? "" : ` It answered ${f.answer} for ${f.answeredFor}.`;
            return `the contract names ${f.signature}.${answered} A function's name is not what it does. If the issuer blocks a party of the process, ${staysOpen}`;
        }
        case "holder-call": {
            const read = f.how === "erc777"
                ? `the ERC-1820 registry names ${f.implementer} as this token's ERC-777 implementer, and an ERC-777 transfer calls the hooks its sender and its recipient registered.`
                : f.how === "code-ran"
                    ? `a simulated ${f.leg} ran code set at the ${f.party === "sender" ? "account the tokens left" : "account they reached"}.`
                    : `a simulated ${f.leg} went through with no code at the sender and the recipient, and reverted with code set at them.`;
            return `${read} An account with a private key can carry code (EIP-7702), so a party's own code can refuse a transfer of this token. A commit it refuses is not made, and while a payee's code refuses its payment, ${staysOpen}`;
        }
    }
}
