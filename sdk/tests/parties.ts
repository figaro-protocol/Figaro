/**
 * The one set of values the SDK's tests name a trade by: its chain, its
 * contracts, its parties, its token and its ids. Constants only.
 *
 * The parties are Anvil's accounts (`test/fixtures/anvilAccounts.ts`), so a
 * test that signs takes the key of the same index and the signature recovers
 * to the address here: the buyer is account 0, the seller account 1. The
 * contracts are the first three addresses Anvil's first account deploys to.
 *
 * A test declares a value of its own only where it needs one this set does
 * not hold: a frozen vector's party, a second token, an address ordered
 * against another.
 */
import { ANVIL_ACCOUNTS } from "../../test/fixtures/anvilAccounts.js";
import { DEVNET_CHAIN_ID } from "../../scripts/devnet-rpc.mjs";

export { PERMIT2 } from "../../test/fixtures/tradeAddresses.js";

type Address = `0x${string}`;
type Hex = `0x${string}`;

/** The local chain's id. */
export const CHAIN_ID = DEVNET_CHAIN_ID;
/** Sepolia's id: the chain the tests that name a second one use. */
export const SEPOLIA_CHAIN_ID = 11155111;
/** A commit deadline, and an offer's: far ahead of every clock the tests set. */
export const DEADLINE = 1_900_000_000n;

export const CORE: Address = "0x5FbDB2315678afecb367f032d93F642f64180aa3";
export const TOKEN: Address = "0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512";
/** A second token of the same chain. */
export const TOKEN2: Address = "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee";
/** A token no policy and no design names. */
export const BAD_TOKEN: Address = "0xdddddddddddddddddddddddddddddddddddddddd";
export const VERIFIER: Address = "0x9fE46736679d2D9a65F0992F2272dE9f3c7fa6e0";
/** A batch verifier the deployment replaced with `VERIFIER`. */
export const RETIRED_VERIFIER: Address = "0xCf7Ed3AccA5a467e9e704C703E8D87F634fB0Fc9";
/** The attestation coordinator's address: no contract stands there. */
export const COORDINATOR: Address = "0x000000000000000000000000000000000000a77e";
/** The deployment a sealed order and a published sealing key are bound to. */
export const DEPLOYMENT = { chainId: CHAIN_ID, contract: CORE };

export const BUYER: Address = ANVIL_ACCOUNTS[0];
export const SELLER: Address = ANVIL_ACCOUNTS[1];
/** A second seller of the same process. */
export const SELLER2: Address = ANVIL_ACCOUNTS[16];
/** An account that is no party to the trade. */
export const OTHER: Address = ANVIL_ACCOUNTS[2];

/** The buyer and the seller the frozen vectors carry (`test/fixtures/`). */
export const VECTOR_BUYER: Address = "0x0376AAc07Ad725E01357B1725B5ceC61aE10473c";
export const VECTOR_SELLER: Address = "0xAd29D7a8aD3639F97798c768202F27C1dE81DC55";
export const VECTOR_TOKEN: Address = "0x5615dEB798BB3E4dFa0139dFa1b3D433Cc23b72f";

/** USDC on Ethereum, a token of a public chain. */
export const USDC: Address = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48";
export const ZERO_ADDRESS: Address = "0x0000000000000000000000000000000000000000";
/** The addresses that sort below and above every other a test names. */
export const LOW_ADDRESS: Address = "0x0000000000000000000000000000000000000001";
export const HIGH_ADDRESS: Address = "0xffffffffffffffffffffffffffffffffffffffff";

/** A process id and an order hash that stand for no real commitment. */
export const PROCESS_ID: Hex = "0x0000000000000000000000000000000000000000000000000000000000000001";
export const ORDER_HASH: Hex = "0x0000000000000000000000000000000000000000000000000000000000000010";
