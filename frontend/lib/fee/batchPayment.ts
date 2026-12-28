/**
 * What an order costs on the batch path, and how this site has the wallet
 * that sends it pay.
 *
 * The relay's operator draws the order fee and the order's share of the
 * batch's gas from that wallet, in the transaction that lands the batch, and
 * pays the three shares there (`docs/DESIGN_DECISIONS.md` § 62). The wallet
 * lets it do so with an allowance in ETH granted to the operator. This site
 * asks for one that covers this order at the quote's highest base fee and
 * ends when the operator says the order has landed; the party may change it
 * in its wallet, or grant another kind. An operator that is itself the
 * order's buyer or its seller pays for the order from its own account and
 * draws on no allowance, so none is asked for.
 *
 * The fee is the direct path's, to the same recipients: a relay whose DAO or
 * founder is not the one this site reads is refused.
 */
import {
    batchOrderCost,
    grantsOrderAllowance,
    isNewProcessId,
    orderAllowanceRequest,
    orderFeeShares,
    readChainTimestamp,
    requestOrderAllowance,
    type Agreement,
    type Commitment,
    type OrderFeeRecipients,
    type WalletRpc,
} from "@figaro-protocol/sdk";
import { batchPayment, type SequencerClient, type SequencerPayment, type SequencerQuote } from "@figaro-protocol/sdk/agent";
import { readOrderFeeRecipients, type FeeRecipientsClient, type OrderFeeConfirmation } from "@/lib/fee/orderFee";
import { hexEqual } from "@/lib/shared/evm";

type Address = `0x${string}`;

/** The refusal of a wallet that cannot grant the operator an allowance. */
export const WALLET_CANNOT_PAY_RELAY =
    "This wallet does not offer the ETH allowance a relay draws an order's cost from, so nothing was signed or sent. Ask for the order on the direct path.";

/** The wallet that pays, as this page reaches it. */
export interface BatchPayer {
    /** Reads the page's chain. */
    client: FeeRecipientsClient & { getBlock(args?: { blockTag: "latest" }): Promise<{ timestamp: bigint }> };
    chainId: number;
    account: Address;
    /** The wallet's own RPC; null while it is not ready. */
    wallet: WalletRpc | null;
}

/** The relay's quote, refused unless its DAO and founder are `recipients`'. */
async function termsOf(relay: Pick<SequencerClient, "quote">, recipients: OrderFeeRecipients): Promise<SequencerQuote> {
    const quote = await relay.quote();
    if (!hexEqual(quote.dao, recipients.dao) || !hexEqual(quote.founder, recipients.founder)) {
        throw new Error("The relay pays the order fee to another DAO or founder than this site states, so nothing was signed or sent.");
    }
    return quote;
}

/** Whether `payer`'s wallet can pay `quote`'s operator: it grants an ETH
 *  allowance, or it is the operator, which pays from its own account. */
async function paysOperator(payer: BatchPayer, quote: SequencerQuote): Promise<boolean> {
    if (hexEqual(quote.operator, payer.account)) return true;
    return payer.wallet !== null && grantsOrderAllowance(payer.wallet, payer.chainId);
}

/** Whether an order from `payer`'s wallet can be paid for through `relay`.
 *  Throws when the relay gives no quote this site can use. */
export async function canPayThroughRelay(relay: Pick<SequencerClient, "quote">, payer: BatchPayer): Promise<boolean> {
    const { recipients } = await readOrderFeeRecipients(payer.client, payer.chainId, null);
    return paysOperator(payer, await termsOf(relay, recipients));
}

/** An order priced on the batch path: what its confirmation shows, and the
 *  act that has the wallet pay, once the order is confirmed and signed. */
export interface PricedBatchOrder {
    confirmation: OrderFeeConfirmation;
    /** Ask the wallet for the allowance and return what `submitCommit` sends
     *  beside the order. No wallet is asked where the operator is a party of
     *  the order. */
    pay: () => Promise<SequencerPayment>;
}

/** Price `commitment` through `relay`. Throws, before anything is signed,
 *  when the wallet is no party of the order (the relay takes a payment from
 *  the buyer or the seller alone) or cannot pay an operator that is no party
 *  of it. */
export async function priceBatchOrder(
    relay: Pick<SequencerClient, "quote">,
    payer: BatchPayer,
    commitment: Commitment,
    agreement: Agreement,
): Promise<PricedBatchOrder> {
    if (!hexEqual(payer.account, commitment.buyer) && !hexEqual(payer.account, commitment.seller)) {
        throw new Error("On the batch path the order's buyer or its seller pays for it, and this wallet is neither, so nothing was signed or sent.");
    }
    const { recipients, checks } = await readOrderFeeRecipients(payer.client, payer.chainId, agreement);
    const quote = await termsOf(relay, recipients);
    // The relay redeems nothing for an order its operator is a party of.
    const operatorPays = hexEqual(quote.operator, commitment.buyer) || hexEqual(quote.operator, commitment.seller);
    if (!operatorPays && !await paysOperator(payer, quote)) throw new Error(WALLET_CANNOT_PAY_RELAY);
    const cost = batchOrderCost(quote, isNewProcessId(commitment.processId));
    return {
        confirmation: {
            feeWei: cost.fee,
            shares: orderFeeShares(cost.fee, recipients),
            checks,
            batch: {
                operator: quote.operator,
                gasShareWei: cost.gasShare,
                allowanceWei: operatorPays ? null : cost.allowance,
                landingSecs: quote.landing_secs,
            },
        },
        pay: async () => {
            if (operatorPays || payer.wallet === null) return batchPayment(agreement);
            const request = orderAllowanceRequest({
                quote,
                cost: { ...cost, allowance: cost.allowance + 1n },
                chainId: payer.chainId,
                from: payer.account,
                now: Number(await readChainTimestamp(payer.client)),
                justification: "This order's fee and its share of the batch's gas, drawn by the relay's operator when the batch lands.",
            });
            await requestOrderAllowance(payer.wallet, request, quote.delegation_manager);
            return batchPayment(agreement, await requestOrderAllowance(payer.wallet, request, quote.delegation_manager));
        },
    };
}
