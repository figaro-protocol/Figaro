/**
 * @figaro-protocol/sdk/uniswap-v3 — the interfaces of Uniswap v3's router,
 * factory and pool, as a tool speaks to them. None is a Figaro contract.
 */
import { parseAbi } from "viem";

// The production venue `WitnessSwapAndCommitCoordinator`'s immutable `router`
// points at is Uniswap's SwapRouter02 (the deploy scripts probe `factory()` +
// `WETH9()` before wiring one; devnet substitutes `MockSwapVenue`, an
// ABI-INCOMPATIBLE settable-rate stand-in). The coordinator never decodes this
// ABI on-chain — it forceApproves the router for the input token and forwards
// the party's witness-signed `swapData` verbatim via `router.call(...)` — so
// the venue must PULL the input by ERC-20 allowance and deliver the output to
// a recipient. SwapRouter02's `exactOutputSingle` does exactly that: an exact
// output (the bond) for at most `amountInMaximum` of input, pulled by
// allowance. `factory()` names the factory the pools are read from, and
// doubles as the probe that tells SwapRouter02 apart from the devnet stand-in.
export const SWAP_ROUTER_02_ABI = parseAbi([
    "function factory() view returns (address)",
    "function exactOutputSingle((address tokenIn,address tokenOut,uint24 fee,address recipient,uint256 amountOut,uint256 amountInMaximum,uint160 sqrtPriceLimitX96) params) payable returns (uint256 amountIn)",
]);

// The factory states which fee tiers it has enabled (a tier it has not
// enabled has a tick spacing of zero) and the pool of a pair at a tier (the
// zero address when none was created).
export const UNISWAP_V3_FACTORY_ABI = parseAbi([
    "function feeAmountTickSpacing(uint24 fee) view returns (int24)",
    "function getPool(address tokenA, address tokenB, uint24 fee) view returns (address pool)",
]);

// The pool's state the amount-in reading needs: its price and current tick,
// its in-range liquidity, its bitmap of initialized ticks (one 256-bit word
// per position) and each tick's net liquidity.
export const UNISWAP_V3_POOL_ABI = parseAbi([
    "function slot0() view returns (uint160 sqrtPriceX96, int24 tick, uint16 observationIndex, uint16 observationCardinality, uint16 observationCardinalityNext, uint8 feeProtocol, bool unlocked)",
    "function liquidity() view returns (uint128)",
    "function tickBitmap(int16 wordPosition) view returns (uint256)",
    "function ticks(int24 tick) view returns (uint128 liquidityGross, int128 liquidityNet, uint256 feeGrowthOutside0X128, uint256 feeGrowthOutside1X128, int56 tickCumulativeOutside, uint160 secondsPerLiquidityOutsideX128, uint32 secondsOutside, bool initialized)",
]);

/** The Uniswap v3 fee tiers tried (hundredths of a bip): 0.01%, 0.05%, 0.3%,
 *  1%. A closed list: the set a factory has enabled is a fact it states on
 *  the chain, and a tier enabled later is not tried. Each listed tier is
 *  confirmed on the chain (`feeAmountTickSpacing`) before it is used. */
export const UNISWAP_V3_FEE_TIERS = [100, 500, 3000, 10000] as const;
