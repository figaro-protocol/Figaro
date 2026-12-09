/**
 * useWitnessHolder — whose own entries in this browser's storage a page reads
 * and writes (`WitnessHolder` in `lib/shared/holderStorage.ts`): the wallet
 * connected, on the chain the page shows. Null while no wallet is connected,
 * so the page reads no such entry and keeps none.
 */
import { useMemo } from "react";
import { useAccount, useChainId } from "wagmi";
import type { WitnessHolder } from "@/lib/shared/holderStorage";

// lint-allow-duplicate-symbol: the hook that returns the connected wallet's WitnessHolder
export function useWitnessHolder(): WitnessHolder | null {
    const { address } = useAccount();
    const chainId = useChainId();
    return useMemo(() => (address && chainId ? { address, chainId } : null), [address, chainId]);
}
