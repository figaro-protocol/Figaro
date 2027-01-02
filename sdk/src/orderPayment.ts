/**
 * @figaro-protocol/sdk — Paying for an order on the batch path
 *
 * A relay's operator draws the order fee and the order's share of the batch's
 * gas from the party that sends the order, in the transaction that lands its
 * batch, and pays the three shares there (`docs/DESIGN_DECISIONS.md` § 62;
 * `prover/sequencer/src/payment.rs`). The party lets it do so with an
 * allowance in ETH, granted in its own wallet to the operator's address.
 *
 * This module reads what an order can cost from the operator's quote
 * (`SequencerClient.quote`) and asks a wallet for that allowance, no more: the
 * order's fee and its share of the gas, for as long as the operator says a
 * batch takes to land. The wallet shows the amount and its end, and the party
 * may change them or grant another kind of allowance; the relay takes any that
 * pays the order, and reads no kind.
 *
 * The request is ERC-7715's `wallet_requestExecutionPermissions`
 * (https://eips.ethereum.org/EIPS/eip-7715). The permission type
 * `native-token-allowance` and the fields of its `data` are MetaMask's
 * (`packages/gator-permissions-snap/src/permissions/nativeTokenAllowance/types.ts`
 * in https://github.com/MetaMask/snap-7715-permissions). The `context` a
 * wallet answers with is the encoded delegation ERC-7710's
 * `redeemDelegations` takes (https://eips.ethereum.org/EIPS/eip-7710).
 */

import { decodeAbiParameters, decodeFunctionData, encodeAbiParameters, encodePacked, parseAbi, parseAbiParameters, toHex, type LocalAccount } from "viem";
import type { SequencerQuote } from "./agent/sequencer.js";
import { BATCH_VERIFIER_ABI } from "./abis.js";
import { orderFee, type OrderFeePaid } from "./orderFee.js";
import { hexEqual, isBytesHex, isHexQuantity, isPlainRecord, type Address, type Hex } from "./types.js";

/** What an order costs its party on the batch path, in wei. */
export interface BatchOrderCost {
    /** The order fee at the latest base fee: the direct path's
     *  (`orderFee`). */
    fee: bigint;
    /** The most the order's share of the batch's gas comes to at the latest
     *  base fee. The relay charges its part of the batch's real estimate. */
    gasShare: bigint;
    /** The most the order can cost while the quote holds, the fee and the gas
     *  share at the quote's highest base fee: the allowance to ask for. */
    allowance: bigint;
}

/** The cost of an order that opens a process (`root`) or joins one, under a
 *  relay's `quote`. */
export function batchOrderCost(quote: SequencerQuote, root: boolean): BatchOrderCost {
    const at = (baseFee: bigint) => ({ fee: orderFee(root, baseFee), gasShare: BigInt(quote.max_gas_share) * baseFee });
    const now = at(quote.base_fee_per_gas);
    const most = at(quote.max_base_fee_per_gas);
    return { ...now, allowance: most.fee + most.gasShare };
}

// ── Asking the wallet ───────────────────────────────────────────────────────

/** The kind of allowance this module asks for: one amount of ETH in all. */
export const ETH_ALLOWANCE_PERMISSION = "native-token-allowance";

/** One ERC-7715 permission request, as `wallet_requestExecutionPermissions`
 *  takes it. */
export interface ExecutionPermissionRequest {
    chainId: Hex;
    /** The account that grants. */
    from: Address;
    /** The account the permission is granted to: the relay's operator. */
    to: Address;
    permission: {
        type: string;
        /** The party may change the amount in its wallet. */
        isAdjustmentAllowed: boolean;
        data: { allowanceAmount: Hex; startTime: null; justification: string };
    };
    rules: { type: string; data: { timestamp: number } }[];
}

/** A wallet's JSON-RPC provider (EIP-1193). */
export interface WalletRpc {
    request(args: { method: string; params?: unknown }): Promise<unknown>;
}

/**
 * The request for what one order costs: `cost.allowance` in ETH from `from`
 * to the quote's operator, ending `landing_secs` after `now` (seconds).
 * `justification` is the sentence the wallet shows beside it.
 */
export function orderAllowanceRequest(args: {
    quote: SequencerQuote;
    cost: BatchOrderCost;
    chainId: number;
    from: Address;
    now: number;
    justification: string;
}): ExecutionPermissionRequest {
    return {
        chainId: toHex(args.chainId),
        from: args.from,
        to: args.quote.operator,
        permission: {
            type: ETH_ALLOWANCE_PERMISSION,
            isAdjustmentAllowed: true,
            data: { allowanceAmount: toHex(args.cost.allowance), startTime: null, justification: args.justification },
        },
        rules: [{ type: "expiry", data: { timestamp: Math.floor(args.now) + args.quote.landing_secs } }],
    };
}

/** Whether the wallet says it grants an ETH allowance with an expiry on
 *  `chainId` (`wallet_getSupportedExecutionPermissions`). A wallet that does
 *  not know the method, or answers something else, does not. */
export async function grantsOrderAllowance(wallet: WalletRpc, chainId: number): Promise<boolean> {
    let answer: unknown;
    try {
        answer = await wallet.request({ method: "wallet_getSupportedExecutionPermissions", params: [] });
    } catch {
        return false;
    }
    const kind = isPlainRecord(answer) ? answer[ETH_ALLOWANCE_PERMISSION] : undefined;
    if (!isPlainRecord(kind) || !Array.isArray(kind.chainIds) || !Array.isArray(kind.ruleTypes)) return false;
    return kind.ruleTypes.includes("expiry") && kind.chainIds.some((id) => isHexQuantity(id) && BigInt(id) === BigInt(chainId));
}

/**
 * Ask the wallet for `request` and return the delegation it grants, for
 * `submitCommit`. Refuses an answer that grants another account than the
 * operator, one redeemed at another DelegationManager than the relay's, and
 * one whose account is not on the chain yet: the relay could draw on none of
 * them. The kind and the amount are the party's to change; the relay refuses
 * an order they do not pay for.
 */
export async function requestOrderAllowance(
    wallet: WalletRpc,
    request: ExecutionPermissionRequest,
    delegationManager: Address,
): Promise<Hex> {
    const answer = await wallet.request({ method: "wallet_requestExecutionPermissions", params: [request] });
    const granted: unknown = Array.isArray(answer) ? answer[0] : undefined;
    if (!isPlainRecord(granted)) throw new Error("the wallet granted no allowance");
    if (typeof granted.to !== "string" || !hexEqual(granted.to, request.to)) throw new Error("the wallet granted the allowance to another account than the relay's operator");
    if (typeof granted.delegationManager !== "string" || !hexEqual(granted.delegationManager, delegationManager)) {
        throw new Error("the wallet's allowance is redeemed at another DelegationManager than the relay's");
    }
    if (Array.isArray(granted.dependencies) && granted.dependencies.length > 0) {
        throw new Error("the wallet's account is not on this chain yet: the relay cannot draw on it");
    }
    if (!isBytesHex(granted.context) || granted.context === "0x") {
        throw new Error("the wallet's answer carries no delegation");
    }
    return granted.context;
}

// ── Signing it with a key of one's own ──────────────────────────────────────

/** The contracts of MetaMask's Delegation Framework v1.3.0 an allowance stands
 *  on, the same addresses on every chain that has them
 *  (`documents/Deployments.md` in
 *  https://github.com/MetaMask/delegation-framework). */
export const DELEGATION_FRAMEWORK = {
    /** Redeems a delegation; its EIP-712 domain is the one signed under. */
    delegationManager: "0xdb9B1e94B5b69Df7e401DDbedE43491141047dB3",
    /** The EIP-7702 code an account needs for a delegation of it to pay. */
    accountCode: "0x63c0c19a282a1B52b07dD5a65b58948A07DAE32B",
    /** Limits the ETH one delegation moves in all. */
    nativeTokenTransferAmountEnforcer: "0xF71af580b9c3078fbc2BBF16FbB8EEd82b330320",
    /** Ends a delegation. */
    timestampEnforcer: "0x1046bb45C8d673d4ea75321280DB34899413c069",
} as const satisfies Record<string, Address>;

/** The authority of a delegation from the account itself (`ROOT_AUTHORITY`,
 *  `src/DelegationManager.sol` of the framework). */
export const DELEGATION_ROOT_AUTHORITY: Hex = `0x${"ff".repeat(32)}`;

/** The typed data of a delegation (`DELEGATION_TYPEHASH`, `CAVEAT_TYPEHASH`,
 *  `src/utils/Constants.sol` of the framework). */
const DELEGATION_TYPES = {
    Delegation: [
        { name: "delegate", type: "address" },
        { name: "delegator", type: "address" },
        { name: "authority", type: "bytes32" },
        { name: "caveats", type: "Caveat[]" },
        { name: "salt", type: "uint256" },
    ],
    Caveat: [
        { name: "enforcer", type: "address" },
        { name: "terms", type: "bytes" },
    ],
} as const;

/** A delegation before it is signed, under the framework's own field names. */
export interface UnsignedDelegation {
    delegate: Address;
    delegator: Address;
    authority: Hex;
    caveats: readonly { enforcer: Address; terms: Hex }[];
    salt: bigint;
}

/** The typed data the delegator signs to grant `delegation` on `chainId`,
 *  redeemed at `delegationManager`. */
export function delegationTypedData(
    delegation: UnsignedDelegation,
    chainId: number,
    delegationManager: Address = DELEGATION_FRAMEWORK.delegationManager,
) {
    return {
        domain: { name: "DelegationManager", version: "1", chainId, verifyingContract: delegationManager },
        types: DELEGATION_TYPES,
        primaryType: "Delegation" as const,
        message: delegation,
    };
}

/** A delegation as `redeemDelegations` takes it, from the leaf, whose
 *  delegate redeems, to the root, whose delegator's ETH moves
 *  (`src/utils/Types.sol` of the framework). */
export const DELEGATIONS_PARAMETERS = parseAbiParameters([
    "Delegation[]",
    "struct Delegation { address delegate; address delegator; bytes32 authority; Caveat[] caveats; uint256 salt; bytes signature; }",
    "struct Caveat { address enforcer; bytes terms; bytes args; }",
]);

/**
 * The allowance {@link requestOrderAllowance} asks a wallet for, signed by a
 * key its program holds, for an agent whose wallet has no person to ask:
 * `amount` wei in all to `operator`, until `expiry` (seconds). The account
 * must carry `DELEGATION_FRAMEWORK.accountCode` (EIP-7702) before an order is
 * sent with it. `salt` tells two allowances of the same terms apart: the
 * enforcer counts what each delegation has spent.
 */
export async function signOrderAllowance(
    account: Pick<LocalAccount, "address" | "signTypedData">,
    terms: { operator: Address; amount: bigint; chainId: number; expiry: number; salt: bigint },
): Promise<Hex> {
    const delegation = {
        delegate: terms.operator,
        delegator: account.address,
        authority: DELEGATION_ROOT_AUTHORITY,
        caveats: [
            { enforcer: DELEGATION_FRAMEWORK.nativeTokenTransferAmountEnforcer, terms: toHex(terms.amount, { size: 32 }), args: "0x" as Hex },
            // The two thresholds: from any time (0), until the expiry.
            { enforcer: DELEGATION_FRAMEWORK.timestampEnforcer, terms: encodePacked(["uint128", "uint128"], [0n, BigInt(terms.expiry)]), args: "0x" as Hex },
        ],
        salt: terms.salt,
    };
    const signature = await account.signTypedData(delegationTypedData(delegation, terms.chainId));
    return encodeAbiParameters(DELEGATIONS_PARAMETERS, [[{ ...delegation, signature }]]);
}

// ── Reading it back ─────────────────────────────────────────────────────────

/** The two functions of the transaction that lands a paid batch, as the relay
 *  calls them (`bundle_calldata`, `prover/sequencer/src/payment.rs`): the
 *  `execute` of the operator account's own EIP-7702 code (ERC-7579) and the
 *  DelegationManager's `redeemDelegations` (ERC-7710). */
export const BATCH_LANDING_ABI = parseAbi([
    "function execute(bytes32 mode, bytes executionCalldata) payable",
    "function redeemDelegations(bytes[] permissionContexts, bytes32[] modes, bytes[] executionCallDatas)",
]);

/** The calls `execute` carries in its batch mode (ERC-7579). */
export const EXECUTIONS_PARAMETERS = parseAbiParameters([
    "Execution[]",
    "struct Execution { address target; uint256 value; bytes callData; }",
]);

/** ERC-7579's mode for a batch that reverts whole when one call fails. */
const MODE_BATCH: Hex = `0x01${"00".repeat(31)}`;
/** ERC-7579's mode for one call that must succeed. */
const MODE_SINGLE: Hex = `0x${"00".repeat(32)}`;

/** The transfers of one order in a landing transaction: the designer's, the
 *  DAO's and the founder's, in that order. */
const TRANSFERS_PER_ORDER = 3;

/** One order a batch committed, as the verifier's `OrderCommitted` states it. */
export interface BatchCommit {
    buyer: Address;
    seller: Address;
}

/** Why {@link batchOrderFeesPaidIn} reads no fee from a transaction. */
const NOT_THIS_RELAYS_LANDING = "the transaction that landed its batch is not laid out as this project's relay lays one out (the operator's call to its own account, a redemption for each order the operator is no party of, three transfers for each order, then settleBatch), so this report reads no fee from it";

/** What {@link batchOrderFeesPaidIn} reads: each commit's fee, in the order of
 *  `commits`, or why the transaction is not read. */
export type BatchOrderFeesPaid = { fees: OrderFeePaid[] } | { unread: string };

/**
 * The order fee each commit of a batch paid, read from the transaction that
 * landed the batch. `commits` are the orders the batch committed, in the
 * order of the verifier's `OrderCommitted` logs in that transaction. Null
 * when the transaction is the `settleBatch` call itself, which carries no
 * payment.
 *
 * The transaction is the operator's call to its own account, as this
 * project's relay builds it (`bundle_calldata`,
 * `prover/sequencer/src/payment.rs`): the two hooks around one
 * `redeemDelegations` when any order has a redemption, then three transfers
 * for each commit, in the order of the commits, then `settleBatch`.
 * - The shares are read by position: an order's three transfers are the
 *   designer's, the DAO's and the founder's. A share paid to the DAO for
 *   want of its recipient is there at its own value. One of zero wei, to the
 *   DAO, stands for a share of zero wei, and is left out of `transfers`.
 * - The payer is read by walking the commits: the operator (`tx.from`) where
 *   it is the order's buyer or its seller, and otherwise the account whose
 *   delegation the next redemption draws on, which is one of the two.
 *
 * A transaction of any other layout, a relay built from other source, is
 * `unread`: nothing is estimated or divided. A redemption draws the order's
 * fee and its share of the batch's gas, which the operator keeps: the gas
 * share is no part of the fee read here.
 */
export function batchOrderFeesPaidIn(
    tx: { from: Address; to?: Address | null; input: Hex },
    verifier: Address,
    commits: readonly BatchCommit[],
    delegationManager: Address = DELEGATION_FRAMEWORK.delegationManager,
): BatchOrderFeesPaid | null {
    if (tx.to && hexEqual(tx.to, verifier)) return null;
    const unread = { unread: NOT_THIS_RELAYS_LANDING };
    if (!tx.to || !hexEqual(tx.to, tx.from)) return unread;

    const operatorPays = commits.map((c) => hexEqual(tx.from, c.buyer) || hexEqual(tx.from, c.seller));
    const redemptions = operatorPays.filter((pays) => !pays).length;
    let calls: readonly { target: Address; value: bigint; callData: Hex }[];
    const redeemed: { payer: Address; value: bigint }[] = [];
    try {
        const execute = decodeFunctionData({ abi: BATCH_LANDING_ABI, data: tx.input });
        if (execute.functionName !== "execute" || execute.args[0] !== MODE_BATCH) return unread;
        [calls] = decodeAbiParameters(EXECUTIONS_PARAMETERS, execute.args[1]);
        const settle = calls[calls.length - 1];
        if (!settle || !hexEqual(settle.target, verifier) || settle.value !== 0n) return unread;
        if (decodeFunctionData({ abi: BATCH_VERIFIER_ABI, data: settle.callData }).functionName !== "settleBatch") return unread;
        calls = calls.slice(0, -1);
        // The redemptions stand between the balance enforcer's two hooks.
        if (redemptions > 0) {
            const [before, redeem, after] = calls;
            if (!redeem || !after || !hexEqual(redeem.target, delegationManager) || !hexEqual(before.target, after.target)) return unread;
            if (before.value !== 0n || redeem.value !== 0n || after.value !== 0n) return unread;
            const call = decodeFunctionData({ abi: BATCH_LANDING_ABI, data: redeem.callData });
            if (call.functionName !== "redeemDelegations") return unread;
            const [contexts, modes, executions] = call.args;
            if (contexts.length !== redemptions || modes.length !== redemptions || executions.length !== redemptions) return unread;
            for (const [i, context] of contexts.entries()) {
                const [chain] = decodeAbiParameters(DELEGATIONS_PARAMETERS, context);
                // One transfer with no calldata: 20 bytes of target, 32 of value.
                const execution = executions[i];
                if (modes[i] !== MODE_SINGLE || chain.length === 0 || execution.length !== 2 + 2 * 52 || !hexEqual(`0x${execution.slice(2, 42)}`, tx.from)) return unread;
                redeemed.push({ payer: chain[chain.length - 1].delegator, value: BigInt(`0x${execution.slice(42)}`) });
            }
            calls = calls.slice(3);
        }
    } catch {
        return unread;
    }
    if (calls.length !== commits.length * TRANSFERS_PER_ORDER || calls.some((c) => c.callData !== "0x")) return unread;

    const fees: OrderFeePaid[] = [];
    let next = 0;
    for (const [i, commit] of commits.entries()) {
        const transfers = calls
            .slice(i * TRANSFERS_PER_ORDER, (i + 1) * TRANSFERS_PER_ORDER)
            .filter((c) => c.value > 0n)
            .map((c) => ({ to: c.target, value: c.value }));
        const fee = transfers.reduce((sum, t) => sum + t.value, 0n);
        if (operatorPays[i]) {
            fees.push({ payer: tx.from, fee, transfers });
            continue;
        }
        const { payer, value } = redeemed[next++];
        if ((!hexEqual(payer, commit.buyer) && !hexEqual(payer, commit.seller)) || value < fee) return unread;
        fees.push({ payer, fee, transfers });
    }
    return { fees };
}
