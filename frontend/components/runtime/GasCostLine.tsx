"use client";

/**
 * The gas cost of one transaction, shown beside the act that sends it and
 * before the visitor confirms it (`useGasCost`). The figure is the chain's
 * estimate for that exact call times its current gas price, read through the
 * visitor's own connection to the chain, in tokens of the chain's native
 * token. It is the chain's gas: Figaro takes nothing from a trade.
 *
 * A read in flight shows a loading line. A failed estimate, a failed price
 * read, no connection or no call shows nothing, and nothing stands in for the
 * figure.
 */
import { activeChain } from "@/lib/shared/chains";
import type { ContractCall } from "@/lib/shared/contractWrite";
import { useGasCost } from "@/lib/shared/useGasCost";
import { formatToken } from "@/lib/shared/utils";

export function GasCostLine({ call, testId }: { call: ContractCall | null; testId: string }) {
    const read = useGasCost(call);
    if (read.status === "pending") {
        return (
            <p className="text-xs text-ink-muted" data-testid={`${testId}-reading`}>
                Reading the gas cost of this transaction from the chain…
            </p>
        );
    }
    if (read.status !== "present") return null;
    return (
        <p className="text-xs text-ink-muted" data-testid={testId}>
            Gas cost of this transaction: about{" "}
            <span className="font-mono" data-testid={`${testId}-figure`}>
                {formatToken(read.value, activeChain.nativeCurrency.decimals)}
            </span>{" "}
            tokens of the chain&rsquo;s native token, the chain&rsquo;s estimate for this exact call at its current gas price.
        </p>
    );
}
