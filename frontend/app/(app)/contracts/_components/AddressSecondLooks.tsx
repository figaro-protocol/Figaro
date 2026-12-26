import type { Address, Chain } from "viem";
import { BODY_LINK } from "@/components/shared/proseLink";
import { explorerUrl } from "@/lib/shared/chains";

/**
 * Two places outside this site that show an address's code: the block
 * explorer the chain's own definition names (viem's `blockExplorers.default`,
 * served at `<url>/address/<address>`), and Sourcify, by chain id and address.
 * Each makes its own comparison; this page's reads stay what it shows.
 *
 * A chain whose definition names no explorer (the devnet's Localhost) gets
 * neither link: Sourcify serves the chains it lists, and nothing stands in
 * for a link to one it does not.
 */
export function AddressSecondLooks({ address, chain, testId }: { address: Address; chain: Chain; testId: string }) {
    const explorer = chain.blockExplorers?.default;
    if (!explorer) return null;
    return (
        <span className="space-x-3 text-xs" data-testid={testId}>
            <a
                href={explorerUrl(explorer, "address", address)}
                target="_blank"
                rel="noopener noreferrer"
                className={BODY_LINK}
            >
                {explorer.name}
            </a>
            <a
                href={`https://repo.sourcify.dev/${chain.id}/${address}`}
                target="_blank"
                rel="noopener noreferrer"
                className={BODY_LINK}
            >
                Sourcify
            </a>
        </span>
    );
}
