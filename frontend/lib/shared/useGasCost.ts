"use client";

/**
 * useGasCost — the gas cost of one transaction before the visitor sends it,
 * read through the page's public client (`usePublicClient`), so through the
 * app's one transport order (`lib/shared/wagmi.ts`): an endpoint the visitor
 * set, else the connected wallet's provider, then the site's endpoints.
 *
 * The figure is `writeGasCost`: the chain's estimate of gas for exactly this
 * call, times the chain's current gas price, in the smallest unit of the
 * chain's native token. It is the chain's gas, and no part of it goes to
 * Figaro or to anyone it names.
 *
 * The read is `absent` when there is no call to price (the caller passes
 * `null` until the call's arguments are known and the call can succeed) or no
 * public client; `pending` while the reads are in flight; `failed` when the
 * estimate or the price read fails, which a call that would revert does.
 * Nothing stands in for a figure the chain did not give.
 */
import { useEffect, useState } from "react";
import { usePublicClient } from "wagmi";
import { bigintAsDecimal } from "@figaro-protocol/sdk";
import { writeGasCost, type ContractCall, type GasCostClient } from "@/lib/shared/contractWrite";
import { ABSENT, FAILED, PENDING, present, type NetworkRead } from "@/lib/shared/networkRead";

/** One call's identity, by value: the same call rebuilt on a later render
 *  keeps its key, so it is not read again. The ABI is named by the function
 *  it calls. */
function callKey(call: ContractCall | null): string | null {
    if (!call) return null;
    const { address, functionName, args, value, account } = call;
    return JSON.stringify({ address, functionName, args, value, account }, bigintAsDecimal);
}

export function useGasCost(call: ContractCall | null): NetworkRead<bigint> {
    const client = usePublicClient() as unknown as Partial<GasCostClient> | undefined;
    const key = callKey(call);
    const readable = key !== null && !!client
        && typeof client.estimateContractGas === "function"
        && typeof client.getGasPrice === "function";
    // The answer for one key; an answer for another key is not this call's.
    const [answer, setAnswer] = useState<{ key: string; read: NetworkRead<bigint> } | null>(null);

    useEffect(() => {
        if (!readable || !call || key === null) return;
        let live = true;
        writeGasCost(client as GasCostClient, call).then(
            (cost) => { if (live) setAnswer({ key, read: present(cost) }); },
            () => { if (live) setAnswer({ key, read: FAILED }); },
        );
        return () => { live = false; };
        // `call` is read through `key`, its identity by value.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [key, readable, client]);

    if (!readable) return ABSENT;
    return answer && answer.key === key ? answer.read : PENDING;
}
