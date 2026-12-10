"use client";

/**
 * useSwapComposition — the page's swap composition as a read: the
 * coordinator this browser names, else the one the deployment record names
 * (`namedSwapCoordinator`), and the Permit2 and router read from that
 * coordinator (`readSwapFundingContracts`). Every surface that
 * offers a swap-funded bond leg reads through here. The answer is kept per
 * chain and coordinator, so it is one read per page however many surfaces
 * ask: both values are immutable in the coordinator. A failed read is not
 * kept, so the next mount asks again.
 *
 * `pending` while the read is in flight, `absent` when no coordinator is
 * named, `failed` when it did not answer: in each, no swap is offered, and no address
 * from the deployment record stands in for the coordinator's answer.
 */
import { useEffect, useState } from "react";
import { usePublicClient } from "wagmi";
import { namedSwapCoordinator } from "@/lib/composability/swapCoordinatorSetting";
import { readSwapFundingContracts, type SwapFundingContracts } from "@/lib/composability/swapFunding";
import { ABSENT, PENDING, applyUntilCleanup, readNetwork, type NetworkRead } from "@/lib/shared/networkRead";

const answers = new Map<string, Promise<NetworkRead<SwapFundingContracts>>>();

function readOnce(
    key: string,
    publicClient: Parameters<typeof readSwapFundingContracts>[0],
): Promise<NetworkRead<SwapFundingContracts>> {
    let answer = answers.get(key);
    if (!answer) {
        answer = readNetwork("swap coordinator", () => readSwapFundingContracts(publicClient));
        answers.set(key, answer);
        void answer.then((read) => { if (read.status !== "present") answers.delete(key); });
    }
    return answer;
}

export function useSwapComposition(): NetworkRead<SwapFundingContracts> {
    const publicClient = usePublicClient();
    const coordinator = namedSwapCoordinator();
    const key = publicClient && coordinator ? `${publicClient.chain?.id ?? ""}:${coordinator.toLowerCase()}` : null;
    const [read, setRead] = useState<{ key: string; read: NetworkRead<SwapFundingContracts> } | null>(null);
    useEffect(() => {
        if (!key || !publicClient) return;
        return applyUntilCleanup(readOnce(key, publicClient), (r) => setRead({ key, read: r }));
        // The client is one per chain, which the key names.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [key]);
    if (!coordinator) return ABSENT;
    return read && read.key === key ? read.read : PENDING;
}

/** Forget every kept answer — between tests only. @internal */
export function _resetSwapComposition_TESTING_ONLY(): void {
    answers.clear();
}
