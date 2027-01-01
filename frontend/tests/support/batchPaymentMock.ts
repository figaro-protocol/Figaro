/**
 * The batch path's relay and what pays for an order on it, stood in for: the
 * report a relay serves at `/status`, the terms it serves at `/quote`, a
 * `fetch` that answers as a relay does, and a wallet that answers the two
 * ERC-7715 methods this site calls (https://eips.ethereum.org/EIPS/eip-7715).
 */
import { vi } from "vitest";
import { DELEGATION_FRAMEWORK, ETH_ALLOWANCE_PERMISSION, founderOf, type WalletRpc } from "@figaro-protocol/sdk";
import { CHAIN_ID } from "./parties";

export const OPERATOR = "0x00000000000000000000000000000000000000e1";
export const DELEGATION_MANAGER = DELEGATION_FRAMEWORK.delegationManager;
export const QUOTE_DAO = "0x00000000000000000000000000000000000da001";
/** The local chain's founder, as this release states it. */
export const QUOTE_FOUNDER = founderOf(CHAIN_ID);
/** The registrant of the order's process design, the fee's third recipient. */
export const QUOTE_DESIGNER = "0x00000000000000000000000000000000000de501";
/** The delegation the wallet grants. */
export const GRANTED = "0xabcd";

/** A relay's `/status` body: the local chain, this page's origin let to
 *  submit, nothing pending and nothing settled. `identity` names the verifier
 *  the relay lands its batches at and the key it proves under, and states
 *  any other field a test changes. */
export const statusBody = (identity: { batch_verifier: string; program_vkey: string } & Record<string, unknown>) => ({
    wire_format_version: 1,
    chain_id: CHAIN_ID,
    browser_submit_origins: [window.location.origin],
    state_root: `0x${"00".repeat(32)}`,
    pending_ops: 0,
    batches_settled: 0,
    ...identity,
});

/** Stand `fetch` in for a relay. A request for `/status` is answered with
 *  what `status` returns at that moment; every other request by `other`,
 *  or 404 when `other` is not given. `sent` is told each request before it
 *  is answered. */
export function stubRelayFetch(relay: {
    status: () => Record<string, unknown>;
    other?: (url: string, init?: RequestInit) => Response;
    sent?: (url: string, init?: RequestInit) => void;
}) {
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        relay.sent?.(url, init);
        if (url.endsWith("/status")) return new Response(JSON.stringify(relay.status()), { status: 200 });
        return relay.other ? relay.other(url, init) : new Response("not found", { status: 404 });
    }));
}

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
                return { [ETH_ALLOWANCE_PERMISSION]: { chainIds: ["0x7a69"], ruleTypes: ["expiry"] } };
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
