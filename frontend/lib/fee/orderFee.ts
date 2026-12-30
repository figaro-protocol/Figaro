/**
 * The order fee this site charges with a direct-path commit
 * (`@figaro-protocol/sdk`'s `orderFee`): a third of the gas of the order's
 * commit and resolve at the base fee, 60% to the designer of the process
 * design the order runs on, 30% to the DAO's Safe and 10% to the founder. No
 * contract charges it: the transfers and the committing call go in one
 * Multicall3 transaction, which lands whole or not at all. The batch path
 * charges the same fee to the same recipients through its relay
 * (`batchPayment.ts`).
 *
 * Each recipient is read, and checked, where the page can check it:
 *   - the founder: the address the SDK this site is built with states for
 *     the chain (`founderOf`), which is the one
 *     `deployments/<chainId>.expected.json` states under `wallets.founder`,
 *     so part of this site's release;
 *   - the DAO: the deployment record's `daoTreasury`, which must hold code on
 *     the chain (`scripts/check-deployment.mjs` checks it is the Safe the
 *     expectations file derives);
 *   - the designer: whoever registered the order's process design in the
 *     list of keys, read from the chain at the send, while the deposit of
 *     that registration stands. An order that names no process design, one
 *     nobody registered, or one whose deposit was withdrawn, has no designer
 *     to pay, and that share goes to the DAO, so the fee stays the same.
 * A chain whose founder or DAO is not stated is refused, and nothing is sent.
 */
import { encodeFunctionData, formatEther, type Abi } from "viem";
import {
    MULTICALL3_ABI,
    MULTICALL3_ADDRESS,
    founderOf,
    isNewProcessId,
    orderFee,
    orderFeeShares,
    planOrderFee,
    readBaseFee,
    readProcessDesigner,
    type Agreement,
    type Commitment,
    type OrderFeePlanClient,
    type OrderFeeQuote,
    type OrderFeeRecipients,
    type OrderFeeRole,
    type OrderFeeShare,
    type ProcessDesignerReader,
} from "@figaro-protocol/sdk";
import { pageRecord } from "@/lib/shared/chains";
import { getKeyRegistry } from "@/lib/registries/contracts";
import { isValidAddress, isEmptyHex } from "@/lib/shared/evm";
import { simulateWrite, simulateWriteVerify, type ContractCall, type WriteContractAsync } from "@/lib/shared/contractWrite";

type Address = `0x${string}`;

/** One recipient as the confirmation shows it: its role, its address (null
 *  for a designer the order lacks) and how the page checked it. */
export interface FeeRecipientCheck {
    role: OrderFeeRole;
    address: Address | null;
    how: string;
}

/** The reads `readOrderFeeRecipients` makes. */
export interface FeeRecipientsClient extends ProcessDesignerReader {
    getCode(args: { address: Address }): Promise<`0x${string}` | undefined>;
}

/** The three recipients of an order's fee on `chainId`, each with how it was
 *  checked. Throws, naming what is missing, when the chain's founder or DAO
 *  is not stated or the DAO's address holds no code. */
export async function readOrderFeeRecipients(
    client: FeeRecipientsClient,
    chainId: number,
    agreement: Agreement | null,
): Promise<{ recipients: OrderFeeRecipients; checks: FeeRecipientCheck[] }> {
    const founder = founderOf(chainId);
    const dao = pageRecord()?.daoTreasury;
    if (!dao || !isValidAddress(dao)) {
        throw new Error(`The deployment record names no DAO treasury on chain ${chainId}, so the order fee cannot be paid. Nothing was sent.`);
    }
    const code = await client.getCode({ address: dao });
    if (isEmptyHex(code)) {
        throw new Error(`The DAO treasury ${dao} that the deployment record names holds no code on chain ${chainId}. Nothing was sent.`);
    }

    const designHash = agreement?.provenance?.processDesignHash;
    const keyRegistry = getKeyRegistry();
    let designer: FeeRecipientCheck;
    if (designHash && keyRegistry) {
        const read = await readProcessDesigner(client, keyRegistry, designHash as `0x${string}`);
        designer = !read
            ? { role: "designer", address: null, how: "nobody registered this order's process design in the list of keys, so this share goes to the DAO" }
            : read.depositWithdrawn
                ? { role: "designer", address: null, how: "the designer withdrew this process design's deposit from the list of keys, so this share goes to the DAO" }
                : { role: "designer", address: read.registeredBy, how: "registered this order's process design in the list of keys, and its deposit stands, read from the chain" };
    } else if (designHash) {
        // The order names a design, and nothing here can say who designed it.
        designer = { role: "designer", address: null, how: "this deployment names no list of keys, so the designer of this order's process design could not be read, and this share goes to the DAO" };
    } else {
        designer = { role: "designer", address: null, how: "the order names no process design, so this share goes to the DAO" };
    }
    return {
        recipients: { designer: designer.address ?? undefined, dao, founder },
        checks: [
            designer,
            { role: "dao", address: dao, how: "the DAO treasury the deployment record names, a contract on this chain" },
            { role: "founder", address: founder, how: `stated in deployments/${chainId}.expected.json, released with this site` },
        ],
    };
}

/** What the confirmation shows before this wallet sends a commit: the fee at
 *  the latest base fee, its shares, and how each recipient was checked. The
 *  fee is worked out again when the commit lands. */
export interface OrderFeeConfirmation {
    feeWei: bigint;
    shares: OrderFeeShare[];
    checks: FeeRecipientCheck[];
    /** Present on the batch path: the order's share of the batch's gas, and
     *  the allowance the wallet is asked for, where the operator draws them
     *  from this wallet. */
    batch?: BatchPathCost;
}

/** The batch path's part of the confirmation. */
export interface BatchPathCost {
    /** The relay's operator, whom the allowance is granted to. */
    operator: Address;
    /** The most the order's share of the batch's gas comes to now. */
    gasShareWei: bigint;
    /** The allowance the wallet is asked for; null where the operator is the
     *  order's buyer or its seller, pays for the order from its own account
     *  and draws on none. */
    allowanceWei: bigint | null;
    /** How long the allowance stands, in seconds. */
    landingSecs: number;
}

/** The fee of `commitment` at the latest base fee, for the confirmation. */
export async function quoteOrderFee(
    client: FeeRecipientsClient & Pick<OrderFeePlanClient, "getBlock">,
    chainId: number,
    commitment: Commitment,
    agreement: Agreement | null,
): Promise<OrderFeeConfirmation> {
    const { recipients, checks } = await readOrderFeeRecipients(client, chainId, agreement);
    const feeWei = orderFee(isNewProcessId(commitment.processId), await readBaseFee(client));
    return { feeWei, shares: orderFeeShares(feeWei, recipients), checks };
}

/** An amount of wei in ETH, as the confirmation prints it. */
export function feeInEther(wei: bigint): string {
    return `${formatEther(wei)} ETH`;
}

/** The client `sendWithOrderFee` reads, simulates and waits through. */
export type OrderFeeSendClient = FeeRecipientsClient & OrderFeePlanClient & Parameters<typeof simulateWriteVerify>[0]["client"];

/**
 * Send `committing` (FigaroCore's `commit`, or the swap coordinator's
 * `swapAndCommit`) from `account` with the order fee, through Multicall3.
 *
 * The committing call is simulated alone first, so a revert there reaches the
 * party by its contract's error name (Multicall3 reports only that a call
 * failed). Then the bundle is planned (`planOrderFee`: a designer or founder
 * that refuses ETH has its share sent to the DAO; a DAO that refuses stops
 * the send), simulated, sent and verified.
 */
export async function sendWithOrderFee(params: {
    client: OrderFeeSendClient;
    writeContractAsync: WriteContractAsync;
    chainId: number;
    account: Address;
    commitment: Commitment;
    agreement: Agreement | null;
    committing: Omit<ContractCall, "account">;
    failureMessage: string;
}): Promise<{ hash: `0x${string}` } & OrderFeeQuote> {
    const { client, writeContractAsync, chainId, account, commitment, agreement, committing, failureMessage } = params;
    await simulateWrite(client, { ...committing, account });
    const { recipients } = await readOrderFeeRecipients(client, chainId, agreement);
    const callData = encodeFunctionData({ abi: committing.abi, functionName: committing.functionName, args: committing.args });
    const plan = await planOrderFee(client, account, isNewProcessId(commitment.processId), { target: committing.address, callData }, chainId, { designer: recipients.designer, dao: recipients.dao });
    const hash = await simulateWriteVerify({
        address: MULTICALL3_ADDRESS,
        abi: MULTICALL3_ABI as Abi,
        functionName: "aggregate3Value",
        args: [plan.calls],
        value: plan.value,
        account,
        revertMessage: committing.revertMessage,
        client,
        writeContractAsync,
        failureMessage,
    });
    return { hash, baseFeePerGas: plan.baseFeePerGas, fee: plan.fee, shares: plan.shares, refused: plan.refused };
}
