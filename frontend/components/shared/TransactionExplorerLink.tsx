import type { Chain } from "viem";
import { activeChain } from "@/lib/shared/chains";
import { BODY_LINK } from "@/components/shared/proseLink";

/**
 * A landed act's transaction, linked to the block explorer that the chain's
 * own definition names (viem's `blockExplorers.default`), so a party can
 * check the act outside this site. The page's own reads of the chain stay
 * what it shows; this is one more place a party can look for itself.
 *
 * The chain is the page's (`activeChain`, the chain every write here is
 * sent to) unless the caller names one. A chain whose definition names no
 * explorer (the devnet's Localhost) renders nothing, and nothing stands in
 * for the link. Explorers in viem's registry serve a transaction at
 * `<url>/tx/<hash>`.
 */
export function TransactionExplorerLink({
    hash,
    chain = activeChain,
    testId,
}: {
    hash: `0x${string}`;
    /** null: no chain is known, so no link. */
    chain?: Chain | null;
    testId?: string;
}) {
    const explorer = chain?.blockExplorers?.default;
    if (!explorer) return null;
    return (
        <a
            href={`${explorer.url.replace(/\/+$/, "")}/tx/${hash}`}
            target="_blank"
            rel="noopener noreferrer"
            className={`text-xs ${BODY_LINK}`}
            data-testid={testId}
        >
            {explorer.name} transaction
        </a>
    );
}
