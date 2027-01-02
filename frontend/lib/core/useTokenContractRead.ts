"use client";

import { useEffect, useState } from "react";
import { useChainId, usePublicClient } from "wagmi";
import { readTokenReport, type TokenReport, type TokenReportProbe } from "@figaro-protocol/sdk";
import { useContentRetry } from "@/lib/shared/useContentRetry";
import { useDepsChanged } from "@/lib/shared/useDepsChanged";
import { ABSENT, FAILED, PENDING, applyUntilCleanup, readNetwork, type NetworkRead } from "@/lib/shared/networkRead";

/**
 * useTokenContractRead — what a bond's token's own contract can do to the
 * bond, read before a party signs: the SDK's `readTokenReport`
 * (`sdk/src/tokenReport.ts`), on the CONNECTED chain, as a `NetworkRead`.
 *
 *  - `absent` while no token is named (the checkout's pick is not made yet):
 *    nothing to read, never a failed read.
 *  - `pending` while in flight, or while `ready` is false (the caller is
 *    still reading what decides the probe).
 *  - `failed` when the read threw, or when the chain's block number could not
 *    be read (`block: null`): then no read of the contract ran at all.
 *  - `present` with the SDK's findings otherwise. A property the SDK could
 *    not read is a `not-determined` finding with its reason, never a failure
 *    of the whole read.
 *
 * `probe` names the holder and the amount of the simulated transfers that
 * measure a fee-on-transfer; without it that property is not determined. The read runs again
 * when the token, the probe or the chain changes, and on the site's retry
 * schedule (`useContentRetry`) while the whole read failed or a finding says
 * that its read of the chain did (`readFailed`). What was read stays shown
 * until the next answer.
 */
export function useTokenContractRead(
    token: `0x${string}` | undefined,
    probe: TokenReportProbe | undefined,
    ready = true,
): NetworkRead<TokenReport> {
    const publicClient = usePublicClient();
    const chainId = useChainId();
    const [read, setRead] = useState<NetworkRead<TokenReport>>(token ? PENDING : ABSENT);
    const holder = probe?.holder;
    const amount = probe?.amount.toString();

    const attempt = useContentRetry(read.status === "failed"
        || (read.status === "present" && read.value.findings.some((f) => f.certainty === "not-determined" && f.readFailed)));

    // The state the inputs put the read in, set during render on the render
    // they change (`useDepsChanged`); the effect reads only.
    const inputsChanged = useDepsChanged([token, holder, amount, !!publicClient, chainId, ready]);
    if (inputsChanged) setRead(token ? PENDING : ABSENT);

    useEffect(() => {
        if (!token || !publicClient || !ready) return;
        const named = holder !== undefined && amount !== undefined
            ? { holder, amount: BigInt(amount) }
            : undefined;
        return applyUntilCleanup(readNetwork("useTokenContractRead", async () => {
            const report = await readTokenReport(publicClient, token, named);
            if (report.block === null) {
                throw new Error(report.findings.map((f) => ("reason" in f ? f.reason : "")).find(Boolean) ?? "no block");
            }
            return report;
        }), (result) => setRead(result.status === "failed" ? FAILED : result));
    }, [token, holder, amount, publicClient, chainId, ready, attempt]);

    return read;
}
