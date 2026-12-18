"use client";

import { useMemo, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { Input } from "@/components/ui/Input";
import { Select } from "@/components/ui/Select";
import { TransactionReceipt } from "@/components/shared/TransactionReceipt";
import { NetworkReadFailedNotice } from "@/components/shared/NetworkReadFailedNotice";
import useTokenDecimals from "@/lib/core/useTokenDecimals";
import useTokenBalance from "@/lib/core/useTokenBalance";
import useTokenTransfer from "@/lib/core/useTokenTransfer";
import { GasCostLine } from "@/components/runtime/GasCostLine";
import { useTokenSymbol } from "@/hooks/useTokenSymbol";
import { extractErrorMessage } from "@/lib/shared/errors";
import { hexEqual } from "@/lib/shared/evm";
import { parseSendableToken, typedAmountRefusal } from "@/lib/shared/typedAmount";
import { tokenFigure } from "@/lib/shared/utils";

type Address = `0x${string}`;

/** One party of the process another party may send to, with the roles the
 *  process's order events give it. */
interface Recipient {
    address: Address;
    roles: Array<"buyer" | "seller">;
}

/** Every party the process's orders name (the buyer and each seller, on
 *  either path), less the connected wallet, each address once with all its
 *  roles, in the order the orders name them. */
export function transferRecipients(
    orders: ReadonlyArray<{ buyer: Address; seller: Address }>,
    self: Address,
): Recipient[] {
    const out: Recipient[] = [];
    const add = (address: Address, role: "buyer" | "seller") => {
        if (hexEqual(address, self)) return;
        const known = out.find((r) => hexEqual(r.address, address));
        if (!known) out.push({ address, roles: [role] });
        else if (!known.roles.includes(role)) known.roles.push(role);
    };
    for (const order of orders) {
        add(order.buyer, "buyer");
        add(order.seller, "seller");
    }
    return out;
}

const roleWords = (roles: Recipient["roles"]) =>
    roles.map((r) => (r === "buyer" ? "Buyer" : "Seller")).join(" and ");

interface Props {
    /** The process's token, as its orders committed it. */
    currency: Address;
    /** The connected wallet, a party of the process. */
    self: Address;
    /** The process's orders, as its public events name them. */
    orders: ReadonlyArray<{ buyer: Address; seller: Address }>;
    /** Whether the process runs on the batch path. */
    onBatchPath: boolean;
}

/**
 * PartyTransferPanel — a party of an open process sends tokens of the
 * process's token from its own wallet to another party of the process, to
 * put a problem right before the buyer resolves (`docs/THEORY.md`, the
 * remedy before resolution).
 *
 * It is the wallet spending its own balance, outside the Core: one ERC-20
 * `transfer` (`useTokenTransfer`). It moves no bond and changes no amount of
 * the process; the token's `Transfer` event is its public trace. The party
 * chooses the recipient among the parties the order events name and enters
 * the amount; the panel suggests none. It names no clause: what a party
 * reports about the transfer it reports through the stage cards the page
 * derives from the committed clauses, where one provides for it.
 *
 * Sibling of `PayoutRoutingPanel` (a wallet spending its own receipts after
 * resolution); mounted by `OrderTimelineView` only for a party of an open
 * process.
 */
export function PartyTransferPanel({ currency, self, orders, onBatchPath }: Props) {
    const recipients = useMemo(() => transferRecipients(orders, self), [orders, self]);
    const { decimals, loading: decimalsLoading } = useTokenDecimals(currency);
    const { data: symbol } = useTokenSymbol(currency);
    const { read: balanceRead, refetch: refetchBalance } = useTokenBalance(currency, self);
    const { transfer, transferCall, isSending } = useTokenTransfer({ tokenAddress: currency, owner: self });
    const [to, setTo] = useState<string>("");
    const [amount, setAmount] = useState("");
    const [error, setError] = useState<string | null>(null);
    const [sent, setSent] = useState<{ hash: Address; to: Address; amount: bigint } | null>(null);

    const unit = typeof symbol === "string" && symbol.length > 0 ? symbol : null;

    const parsed = parseSendableToken(amount, decimals);
    const amountRefused = typedAmountRefusal(amount, decimals);
    const recipient = recipients.find((r) => hexEqual(r.address, to));
    const ready = !!recipient && parsed !== null && !isSending;

    const send = async () => {
        if (!recipient || parsed === null) return;
        setError(null);
        try {
            const hash = await transfer(recipient.address, parsed);
            setSent({ hash, to: recipient.address, amount: parsed });
            setAmount("");
            refetchBalance();
        } catch (cause) {
            setError(extractErrorMessage(cause, "The transfer failed."));
        }
    };

    return (
        <Card className="rounded-lg p-4 space-y-3" data-testid="party-transfer">
            <p className="text-xs font-semibold text-ink-muted">Put a problem right before the buyer resolves</p>
            <p className="text-sm text-ink-body" data-testid="party-transfer-intro">
                Send tokens from your wallet to another party of this process, in the process&apos;s token.
                This is your wallet spending its own balance: no contract of Figaro&apos;s sees it,
                it moves no bond and changes no amount of the process, and every bond stays locked
                until the buyer resolves. What a transfer puts right is for the parties to agree.
            </p>
            {onBatchPath && (
                <p className="text-sm text-warning-fg" data-testid="party-transfer-batch-notice">
                    This process is on the batch path. Your bonds stay in your own wallet under an
                    allowance until their batch lands, so a transfer that leaves your wallet short of
                    what a queued batch pulls reverts that whole batch, other processes in it included.
                </p>
            )}
            <p className="text-xs text-ink-muted font-mono break-all" data-testid="party-transfer-token">
                Token {currency}
            </p>
            {balanceRead.status === "present" && decimals !== undefined && (
                <p className="text-xs text-ink-body" data-testid="party-transfer-balance">
                    Your balance: {tokenFigure(balanceRead.value, decimals)}{unit ? ` ${unit}` : ""}
                </p>
            )}
            {balanceRead.status === "failed" && (
                <NetworkReadFailedNotice what="your balance in this token" testId="party-transfer-balance-failed" />
            )}

            {recipients.length === 0 ? (
                <p className="text-sm text-ink-body" data-testid="party-transfer-no-recipient">
                    No other party of this process to send to.
                </p>
            ) : decimals === undefined ? (
                decimalsLoading ? (
                    <p className="text-sm text-ink-muted" data-testid="party-transfer-decimals-pending">Reading the token&apos;s decimals…</p>
                ) : (
                    <NetworkReadFailedNotice what="the token's decimals" testId="party-transfer-decimals-failed" />
                )
            ) : (
                <div className="space-y-2">
                    <label className="block text-xs text-ink-muted" htmlFor="party-transfer-to">To</label>
                    <Select
                        id="party-transfer-to"
                        value={to}
                        onChange={(e) => setTo(e.target.value)}
                        data-testid="party-transfer-to"
                    >
                        <option value="">Choose a party</option>
                        {recipients.map((r) => (
                            <option key={r.address} value={r.address} data-testid={`party-transfer-to-${r.address.toLowerCase()}`}>
                                {roleWords(r.roles)} · {r.address}
                            </option>
                        ))}
                    </Select>
                    <label className="block text-xs text-ink-muted" htmlFor="party-transfer-amount">
                        Amount{unit ? ` (${unit})` : ""}
                    </label>
                    <Input
                        id="party-transfer-amount"
                        type="text"
                        inputMode="decimal"
                        value={amount}
                        onChange={(e) => setAmount(e.target.value)}
                        data-testid="party-transfer-amount"
                        className="font-mono"
                    />
                    {amountRefused && <p className="text-xs text-error-fg" role="alert" data-testid="party-transfer-amount-invalid">{amountRefused}</p>}
                    <div className="flex justify-end">
                        <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={!ready}
                            onClick={() => void send()}
                            data-testid="party-transfer-send"
                        >
                            {isSending ? "Sending…" : "Send"}
                        </Button>
                    </div>
                    {ready && recipient && parsed !== null && (
                        <GasCostLine call={transferCall(recipient.address, parsed)} testId="party-transfer-gas-cost" />
                    )}
                </div>
            )}
            {error && <p className="text-sm text-error-fg" data-testid="party-transfer-error">{error}</p>}
            {sent && decimals !== undefined && (
                <TransactionReceipt
                    testId="party-transfer-sent"
                    heading="Transfer sent"
                    headingClassName="text-sm font-semibold text-ink-primary"
                    prose={
                        "The token's own Transfer event is its public trace. Where a term of this process "
                        + "provides for it, a party may report what it did under that term, in the stage cards on this page."
                    }
                    proseClassName="text-xs text-ink-body"
                    rows={[
                        { label: "To", value: sent.to, testId: "party-transfer-sent-to" },
                        { label: "Amount", value: `${tokenFigure(sent.amount, decimals)}${unit ? ` ${unit}` : ""}`, testId: "party-transfer-sent-amount" },
                        { label: "Transaction", value: sent.hash, transaction: sent.hash, testId: "party-transfer-sent-tx" },
                    ]}
                />
            )}
        </Card>
    );
}
