"use client";

import { useState } from "react";
import type { Hex } from "viem";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { Input } from "@/components/ui/Input";
import useTokenDecimals from "@/lib/core/useTokenDecimals";
import { useTokenSymbol } from "@/hooks/useTokenSymbol";
import { parseSendableToken, typedAmountRefusal } from "@/lib/shared/typedAmount";
import { usePayoutRoutingActions } from "@/lib/composability/usePayoutRoutingActions";
import { payoutTotal, validatePayoutLegs, type PayoutLeg } from "@/lib/composability/payoutRouting";
import useTokenApproval from "@/lib/core/useTokenApproval";
import type { ContractCall } from "@/lib/shared/contractWrite";
import { GasCostLine } from "@/components/runtime/GasCostLine";
import { isValidAddress } from "@/lib/shared/evm";
import { STORAGE_REFUSED_SETTING } from "@/lib/shared/storage";
import { useBusyAction } from "@/lib/shared/useBusyAction";
import { useMounted } from "@/lib/shared/useMounted";

interface LegDraft {
    recipient: string;
    amount: string;
}

interface Props {
    /** The resolved order's ERC-20 currency — what the receipts arrived in and
     *  what routes onward. */
    currency: `0x${string}`;
}

/**
 * PayoutRoutingPanel — the resolved seller splits its own receipts onward:
 * earmarked (recipient, amount) legs through a payout-routing contract the
 * seller names itself, one atomic transaction (`lib/composability/payoutRouting`).
 *
 * Wallet-side, post-resolution: FigaroCore has already paid; this is the
 * wallet spending its own balance, so the panel mounts beside the resolution
 * proceeds (Core surface, no clause to key on — the same reasoning as
 * ResolutionProceedsPanel). The contract is the seller's own setting, kept in
 * this browser for the page's chain (`payoutRoutingSetting`): the panel shows
 * it in full before any approval, and with none named it says what the panel
 * is for and offers the setting, with no default address. The split form
 * shows only once a registered reader answers the named contract
 * (`payoutRouting.ts`, the open set of split interfaces); while the read is
 * in flight it shows nothing, and when no reader answers it shows no split.
 * Amounts are typed in token units; the wallet and the token contract stay
 * the enforcement — an over-balance batch reverts atomically.
 */
export function PayoutRoutingPanel({ currency }: Props) {
    const { contract, account, setContract, splitInterface, routeTokenPayout, payoutCalls, isRouting, isAvailable } = usePayoutRoutingActions();
    // The routing contract's allowance from this wallet, read only to know
    // which transaction the split sends first: the approval of the total
    // while the allowance falls short of it, else the split itself.
    const { allowanceKnown, needsApproval } = useTokenApproval({ tokenAddress: currency, owner: account, spender: contract ?? undefined });
    const mounted = useMounted();
    // No amount is parsed until the token's own decimals are read: the
    // hook's 18 fallback would turn "1.5" of a 6-decimal token into 10^12×
    // the intended amount, and the exact-total approve mines before the
    // simulate refuses the batch.
    const { decimals } = useTokenDecimals(currency);
    const decimalsReady = decimals !== undefined;
    const { data: symbol } = useTokenSymbol(currency);
    const [legs, setLegs] = useState<LegDraft[]>([{ recipient: "", amount: "" }]);
    const { error, run } = useBusyAction();
    const [routedTx, setRoutedTx] = useState<Hex | null>(null);
    const [draftContract, setDraftContract] = useState("");
    const [editingContract, setEditingContract] = useState(false);
    const [contractError, setContractError] = useState<string | null>(null);

    // The setting lives in this browser's storage: nothing renders before mount.
    if (!mounted || !isAvailable) return null;

    const showSetting = !contract || editingContract;

    const saveContract = () => {
        if (setContract(draftContract)) {
            setContractError(null);
            setEditingContract(false);
            setDraftContract("");
            return;
        }
        // The write refuses text that is no address, and it fails when this
        // browser's storage refuses it: two facts, two sentences.
        const typed = draftContract.trim();
        setContractError(isValidAddress(typed) ? STORAGE_REFUSED_SETTING : `Not a valid address: ${typed || "(empty)"}`);
    };

    const parsedLegs = (): PayoutLeg[] => legs.map((leg) => ({
        recipient: leg.recipient.trim() as `0x${string}`,
        amount: parseSendableToken(leg.amount, decimals) ?? 0n,
    }));

    const setLeg = (i: number, patch: Partial<LegDraft>) =>
        setLegs((prev) => prev.map((leg, j) => (j === i ? { ...leg, ...patch } : leg)));

    const route = async () => {
        if (!decimalsReady) return;
        await run("Payout routing failed.", async () => {
            setRoutedTx(await routeTokenPayout(currency, parsedLegs()));
        });
    };

    // An amount that cannot be read is zero here, so its leg is incomplete.
    const incomplete = !decimalsReady || validatePayoutLegs(parsedLegs()) !== null;
    const amountRefused = legs.map((leg) => typedAmountRefusal(leg.amount, decimals)).find((refusal) => refusal !== null);

    // The gas cost of the first transaction the split sends. Before an
    // approval is on the chain the split itself cannot be estimated, so the
    // figure is the approval's; once the allowance covers the total, the
    // split's. Nothing while the legs are incomplete or the allowance unread.
    let gasCall: ContractCall | null = null;
    if (!incomplete && !isRouting && !showSetting && allowanceKnown) {
        const routed = parsedLegs();
        const calls = payoutCalls(currency, routed);
        if (calls) gasCall = needsApproval(payoutTotal(routed)) ? calls.approve : calls.split;
    }

    return (
        <Card className="rounded-lg p-4" data-testid="payout-routing">
            <p className="text-xs font-semibold text-ink-muted mb-1">Route your receipts</p>
            <p className="text-sm text-ink-body mb-3">
                Split what you were paid to earmarked addresses in one transaction,
                through a payout-routing contract you choose. Your wallet, your
                receipts — the batch is atomic and the split becomes part of your
                own on-chain data. Nothing on the chain says whether such a
                contract is honest: name only one you trust. The split is offered
                only when the contract answers an interface this page reads.{" "}
                <a href="/docs/protocol/composition/#what-is-wired-today" className="underline">What is this for?</a>
            </p>
            {showSetting ? (
                <div className="space-y-1" data-testid="payout-routing-contract-setting">
                    <p className="text-xs text-ink-muted">
                        {contract
                            ? "Enter the address of the payout-routing contract you trust on this chain."
                            : "No payout-routing contract is named in this browser for this chain. Enter the address of the one you trust."}{" "}
                        It is kept in this browser only.
                    </p>
                    <div className="flex items-center gap-2">
                        <Input
                            type="text"
                            value={draftContract}
                            onChange={(e) => setDraftContract(e.target.value)}
                            placeholder="0x payout-routing contract"
                            data-testid="payout-routing-contract-input"
                            className="flex-1 rounded px-2 py-1 text-xs font-mono"
                        />
                        <Button type="button" size="sm" variant="outline" onClick={saveContract} data-testid="payout-routing-contract-save">
                            Save
                        </Button>
                    </div>
                    {contractError && (
                        <p className="text-xs text-error-fg" data-testid="payout-routing-contract-error">{contractError}</p>
                    )}
                </div>
            ) : (
                <>
                    <p className="text-xs text-ink-body mb-3" data-testid="payout-routing-contract">
                        Routes through{" "}
                        <span className="font-mono break-all" data-testid="payout-routing-contract-address">{contract}</span>
                        , the contract you named in this browser.{" "}
                        <Button
                            type="button"
                            variant="link"
                            size="sm"
                            onClick={() => { setDraftContract(contract ?? ""); setEditingContract(true); }}
                            data-testid="payout-routing-contract-change"
                            className="px-0 text-xs underline"
                        >
                            Change
                        </Button>
                    </p>
                    {splitInterface.status === "none" && (
                        <p className="text-xs text-error-fg" data-testid="payout-routing-no-interface">
                            This contract answers no split interface this page reads, so no split is offered.
                        </p>
                    )}
                    {splitInterface.status === "answered" && (<>
                        <div className="space-y-2">
                            {legs.map((leg, i) => (
                                <div key={i} className="flex items-center gap-2">
                                    <Input
                                        type="text"
                                        value={leg.recipient}
                                        onChange={(e) => setLeg(i, { recipient: e.target.value })}
                                        placeholder="0x recipient"
                                        data-testid={`payout-routing-recipient-${i}`}
                                        className="flex-1 rounded px-2 py-1 text-xs font-mono"
                                    />
                                    <Input
                                        type="text"
                                        inputMode="decimal"
                                        value={leg.amount}
                                        onChange={(e) => setLeg(i, { amount: e.target.value })}
                                        placeholder={`amount${symbol ? ` (${symbol})` : ""}`}
                                        data-testid={`payout-routing-amount-${i}`}
                                        className="w-36 rounded px-2 py-1 text-xs font-mono"
                                    />
                                    {legs.length > 1 && (
                                        <Button
                                            type="button"
                                            variant="ghost"
                                            size="icon"
                                            onClick={() => setLegs((prev) => prev.filter((_, j) => j !== i))}
                                            data-testid={`payout-routing-remove-${i}`}
                                            className="text-xs text-ink-muted hover:text-ink-body"
                                            title="Remove this leg"
                                        >
                                            ✕
                                        </Button>
                                    )}
                                </div>
                            ))}
                            {amountRefused && <p className="text-xs text-error-fg" role="alert" data-testid="payout-routing-amount-invalid">{amountRefused}</p>}
                        </div>
                        <div className="mt-3 flex items-center justify-between gap-3">
                            <Button
                                type="button"
                                variant="link"
                                size="sm"
                                onClick={() => setLegs((prev) => [...prev, { recipient: "", amount: "" }])}
                                data-testid="payout-routing-add-leg"
                                className="px-0 text-xs text-ink-muted hover:text-ink-body underline"
                            >
                                Add a recipient
                            </Button>
                            <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                data-testid="payout-routing-execute"
                                disabled={isRouting || incomplete}
                                onClick={() => void route()}
                            >
                                {isRouting ? "Routing…" : "Route payout"}
                            </Button>
                        </div>
                        <GasCostLine call={gasCall} testId="payout-routing-gas-cost" />
                    </>)}
                </>
            )}
            {error && (
                <p className="mt-2 text-sm text-error-fg" data-testid="payout-routing-error">{error}</p>
            )}
            {routedTx && !error && (
                <p className="mt-2 text-xs text-success-fg" data-testid="payout-routing-success">
                    Routed — tx <span className="font-mono break-all">{routedTx}</span>
                </p>
            )}
        </Card>
    );
}
