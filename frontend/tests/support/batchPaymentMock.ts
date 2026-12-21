/**
 * What pays for an order on the batch path, stood in for: the terms a relay
 * serves at `/quote`, and a wallet that answers the two ERC-7715 methods this
 * site calls (https://eips.ethereum.org/EIPS/eip-7715).
 */
import type { WalletRpc } from "@figaro-protocol/sdk";

export const OPERATOR = "0x00000000000000000000000000000000000000e1";
export const DELEGATION_MANAGER = "0xdb9B1e94B5b69Df7e401DDbedE43491141047dB3";
export const QUOTE_DAO = "0x00000000000000000000000000000000000da001";
/** The founder `deployments/31337.expected.json` states. */
export const QUOTE_FOUNDER = "0x00000000000000000000000000000000000f0de5";
/** The delegation the wallet grants. */
export const GRANTED = "0xabcd";

/** A `/quote` body at 1 gwei, good up to 2 gwei. */
export const quoteBody = (over: Record<string, unknown> = {}) => ({
    operator: OPERATOR,
    delegation_manager: DELEGATION_MANAGER,
    dao: QUOTE_DAO,
    founder: QUOTE_FOUNDER,
    base_fee_per_gas: "1000000000",
    max_base_fee_per_gas: "2000000000",
    max_gas_share: 1_000_000,
    landing_secs: 3600,
    ...over,
});

/** A wallet that grants what it is asked for, keeping each call. With
 *  `grants` false it does not know ERC-7715. */
export function payingWallet(options: { grants?: boolean } = {}) {
    const calls: { method: string; params?: unknown }[] = [];
    const wallet: WalletRpc = {
        async request(call) {
            calls.push(call);
            if (options.grants === false) throw new Error("the method does not exist");
            if (call.method === "wallet_getSupportedExecutionPermissions") {
                return { "native-token-allowance": { chainIds: ["0x7a69"], ruleTypes: ["expiry"] } };
            }
            if (call.method === "wallet_requestExecutionPermissions") {
                const [request] = call.params as [Record<string, unknown>];
                return [{ ...request, context: GRANTED, dependencies: [], delegationManager: DELEGATION_MANAGER }];
            }
            throw new Error(`unexpected ${call.method}`);
        },
    };
    return { wallet, calls };
}
