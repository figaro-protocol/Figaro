"use client";

import { createContext, useContext, useMemo, type ReactNode } from "react";
import { useAccount } from "wagmi";
import type { CommerceIdentity } from "./types";

const CommerceContext = createContext<CommerceIdentity>({ address: undefined });

/**
 * Provides the connected wallet's address to the component tree, and nothing
 * else of the connection: a reader of the chain id takes wagmi's `useChainId`.
 * Wrap inside WagmiProvider. Components consume via `useCommerce()`.
 */
export function CommerceProvider({ children }: { children: ReactNode }) {
    const { address } = useAccount();

    const value = useMemo<CommerceIdentity>(() => ({ address }), [address]);

    return (
        <CommerceContext.Provider value={value}>
            {children}
        </CommerceContext.Provider>
    );
}

/**
 * Read wallet identity from the nearest CommerceProvider.
 */
export function useCommerce(): CommerceIdentity {
    return useContext(CommerceContext);
}
