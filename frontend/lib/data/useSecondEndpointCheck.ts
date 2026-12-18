"use client";

/**
 * useSecondEndpointCheck — the explorer's comparison of the order emitters'
 * logs it read with what a second endpoint returns over the same blocks.
 *
 * The second endpoint is the visitor's own: the one it names for the page's
 * chain on `/endpoints` (`crossCheckRpcUrl`, `lib/shared/userEndpoints.ts`),
 * kept in this browser. Any endpoint serves; the project names none. With
 * none named, nothing is compared and the state says so. The comparison
 * reads the range the explorer's figures were read in (`ReadScope`), through
 * the endpoint the page reads (`openHistoryView`), so a page whose endpoint
 * moved since the read compares nothing. Each endpoint is named by its host
 * only, since an address may carry a key.
 *
 * The second endpoint is asked for which blocks and contracts this page
 * reads: the visitor who names it chooses to tell it that.
 */
import { extractErrorMessage } from "@/lib/shared/errors";
import { useEffect, useMemo, useState } from "react";
import { createPublicClient, http } from "viem";
import type { ReadScope } from "@figaro-protocol/sdk/derive";
import { openHistoryView, scanServiceHost } from "@/lib/core/eventCache";
import { activeChain } from "@/lib/shared/chains";
import { readUserEndpoints } from "@/lib/shared/userEndpoints";
import { compareWithSecondEndpoint, type SecondEndpointComparison } from "@/lib/data/endpointCrossCheck";

/** Where the comparison stands. */
export type SecondEndpointCheck =
    | { state: "unnamed" }
    | { state: "no-range" }
    | { state: "moved"; host: string }
    | { state: "pending"; host: string }
    | SecondEndpointComparison;

/** The comparison for `scope`, read again when the scope's range changes. */
export function useSecondEndpointCheck(scope: ReadScope | null): SecondEndpointCheck {
    const url = readUserEndpoints().crossCheckRpcUrl;
    const second = useMemo(
        () => (url ? createPublicClient({ chain: activeChain, transport: http(url, { retryCount: 0 }) }) : null),
        [url],
    );
    const host = second ? (scanServiceHost(second) ?? "the second endpoint") : "";
    const [found, setFound] = useState<{ key: string; check: SecondEndpointCheck } | null>(null);
    const key = scope && url ? `${url}|${scope.chainId}|${scope.endpoint}|${scope.fromBlock}|${scope.toBlock}` : "";

    useEffect(() => {
        if (!scope || !second) return;
        let canceled = false;
        void (async () => {
            const view = await openHistoryView();
            const page = view.client;
            const check: SecondEndpointCheck = scanServiceHost(page) !== scope.endpoint
                ? { state: "moved", host }
                : await compareWithSecondEndpoint(scope, page, { host, client: second });
            if (!canceled) setFound({ key, check });
        })().catch((err: unknown) => {
            if (!canceled) setFound({ key, check: { state: "compared", host, check: { failure: extractErrorMessage(err, String(err)) } } });
        });
        return () => {
            canceled = true;
        };
        // `key` stands for the scope's range and the endpoint named.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [key]);

    if (!second) return { state: "unnamed" };
    if (!scope) return { state: "no-range" };
    if (found?.key === key) return found.check;
    return { state: "pending", host };
}
