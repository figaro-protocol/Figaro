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
import { usePublicClient } from "wagmi";
import { bigintAsDecimal } from "@figaro-protocol/sdk";
import { writeGasCost, type ContractCall, type GasCostClient } from "@/lib/shared/contractWrite";
import { ABSENT, readNetwork, type NetworkRead } from "@/lib/shared/networkRead";
import { useNetworkRead } from "@/lib/shared/useNetworkRead";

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
    // The call is read through `key`, its identity by value; an answer for
    // another key, or another chain's client (the wallet library keeps one
    // client per chain), is not this call's.
    const read = useNetworkRead(
        readable ? [key, (client as { chain?: { id?: number } }).chain?.id] : null,
        () => readNetwork("gas cost", () => writeGasCost(client as GasCostClient, call as ContractCall)),
    );

    if (!readable) return ABSENT;
    return read;
}
