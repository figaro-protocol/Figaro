import { activeChain } from "@/lib/shared/chains";
import { formatToken } from "@/lib/shared/utils";

/** An amount of the chain's native token (a registry stake, a gas cost) in the chain's own units. */
export function nativeAmount(amount: bigint): string {
    return formatToken(amount, activeChain.nativeCurrency.decimals);
}
