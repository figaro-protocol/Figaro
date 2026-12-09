/**
 * useSecondHistoryReading — the connected wallet's own service as the event
 * cache's second reading (`setSecondHistoryReader`, `lib/core/eventCache.ts`).
 *
 * When a wallet is connected and its provider answers for the page's chain
 * (`eth_chainId`), the cache compares each history it reads through the
 * page's endpoint with what the wallet's service returns for the same blocks.
 * No wallet, a wallet on another chain, or a provider that cannot answer:
 * there is no second reading, and nothing is compared or said. The test
 * sessions (`?e2e=mock`, `?e2e=devnet`) have none either: their wallet stand-ins
 * serve only accounts and signatures.
 *
 * The comparison sends, for each event a page reads, the deployment's log
 * ranges to the wallet's service, which can then link the wallet's address to
 * what the page reads. A visitor who entered its own endpoint (`/endpoints`,
 * `userRpcOverride`) chose where its reads go, so with one set there is no
 * second reading.
 *
 * The wallet's service is never read in the place of the page's endpoint: it
 * is a second reading, and the page never shows its rows. This hook reads the
 * wallet from wagmi, so it runs only under a wallet provider; the cache
 * itself imports no wallet code.
 */

import { useEffect } from "react";
import { useAccount } from "wagmi";
import { createPublicClient, custom, type EIP1193Provider } from "viem";
import { activeChain } from "@/lib/shared/chains";
import { isE2EDevnetSession, isE2EMockSession } from "@/lib/shared/e2e";
import { userRpcOverride } from "@/lib/shared/publicClient";
import { setSecondHistoryReader, type SecondHistoryReaderClient } from "./eventCache";

export function useSecondHistoryReading(): void {
    const { connector, status, chainId } = useAccount();
    const connectorId = connector?.id;

    useEffect(() => {
        if (status !== "connected" || !connector || userRpcOverride || isE2EMockSession() || isE2EDevnetSession()) {
            setSecondHistoryReader(null);
            return;
        }
        let canceled = false;
        void (async () => {
            try {
                const provider = (await connector.getProvider()) as EIP1193Provider;
                const client = createPublicClient({ chain: activeChain, transport: custom(provider, { retryCount: 0 }) });
                const served = await client.getChainId();
                if (canceled) return;
                setSecondHistoryReader(served === activeChain.id
                    ? { id: `${connector.id}:${activeChain.id}`, client: client as unknown as SecondHistoryReaderClient }
                    : null);
            } catch {
                if (!canceled) setSecondHistoryReader(null);
            }
        })();
        return () => {
            canceled = true;
            // A wallet that moves to another chain, disconnects or leaves the
            // page (a marketing page loads no wallet) stops being a second
            // reader at once, before its provider is asked anything more.
            setSecondHistoryReader(null);
        };
        // connectorId stands for the connector: the same wallet keeps its reading.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [connectorId, status, chainId]);
}
