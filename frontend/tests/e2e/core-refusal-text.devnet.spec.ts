/**
 * core-refusal-text.devnet.spec.ts — an order past its deadline is stopped by
 * the page before anything is sent, and a refusal of FigaroCore reaches the
 * page as readable text, never as the bare name of the contract's error.
 *
 * Every commitment the checkout builds carries a deadline read from the
 * chain's clock at signing (`chainDeadline`, the latest block's time plus one
 * hour), and FigaroCore refuses a commit sent after it (`DeadlineExpired`).
 * The site holds that deadline against the chain's latest block twice, so
 * the Core's `DeadlineExpired` is not reached through `/orders`: before it
 * offers the accept (`useCommitActReads`, `components/runtime/CommitAct.tsx`),
 * and again when the seller confirms the agreement preview, before anything
 * is asked of the wallet (`assertDeadlineStands`,
 * `lib/checkout/commitDeadline.ts`). The first two cases hold the two reads.
 *
 * The third case holds the text of a refusal the Core still makes of a page:
 * the seller has one order open in two tabs and accepts it in both. The
 * second commit is the same root order again, which the Core refuses
 * (`ProcessAlreadyExists`: a root order's process id is its own digest). The
 * commit is simulated before it is sent, and the page shows the refusal's
 * text from the one table of texts (`FIGARO_ERROR_MESSAGES`,
 * `lib/shared/errors.ts`). The Core's other refusals are held by that table
 * alone (`tests/lib/revertMessages.test.ts`).
 *
 * The three cases, each with its own seller:
 *
 *   past the deadline, no accept
 *     seed    the seller lists one item and binds the seeded single-order
 *             process design (found by shape from the registry), and
 *             publishes its sealing key.
 *     order   the buyer checks out, signs, and sends the order sealed to
 *             the seller.
 *     clock   out of band, the chain's clock moves past the deadline the
 *             buyer signed (more than one hour past the latest block's time
 *             once the order was sent), and one block is mined.
 *     orders  the seller opens `/orders`: every card says the deadline has
 *             passed, and none offers the accept.
 *     chain   no `OrderCommitted` for this buyer lands on either order
 *             emitter, the seller's balance is what it was, and so is what
 *             it lets the Core take: no bond approval was sent.
 *
 *   the deadline passes during the accept, the page stops at the confirm
 *     seed, order   as above.
 *     accept  the seller opens `/orders` while the deadline stands and
 *             starts the accept: the agreement preview opens.
 *     clock   with the preview open, the chain's clock moves past the
 *             deadline.
 *     confirm the seller confirms the terms. The page reads the chain's
 *             time again and says the deadline has passed, in the words the
 *             card holds an order with. The wallet is asked for nothing.
 *     chain   no `OrderCommitted` for this buyer lands on either order
 *             emitter, the seller's balance is what it was, and what it
 *             lets the Core take is still nothing: the bond approval, which
 *             the act sends after the confirm, was not sent.
 *
 *   one order accepted from two tabs, the Core refuses the second commit
 *     seed, order   as above.
 *     first   the seller opens the order on `/sign`, authorizes its bond and
 *             starts the counter-signature: the agreement preview opens.
 *     second  in a second tab the seller accepts the same order on
 *             `/orders`, and its commit lands.
 *     confirm back in the first tab the seller confirms the preview it left
 *             open and signs. The commit is simulated, FigaroCore refuses
 *             it, and the page shows the refusal's text.
 *     chain   exactly one `OrderCommitted` for this buyer landed, and the
 *             seller's balance is what the first commit left.
 *
 * Wallets: four keys derived from this spec's name, funded by
 * `fundDevnetWallets`, signed for in the browser through the local-key
 * signer bridge (`local-signer.ts`).
 *
 * Requires Anvil + ./scripts/devup.sh (deploy + populate) + Kubo + :3100.
 */
import { test, expect, gotoAsWallet, newWalletPage } from './devnet-multi-test';
import type { Page } from '@playwright/test';
import { type Hex } from 'viem';
import {
    advanceChainClock,
    confirmAgreementPreviews,
    localPublicClient,
    publishSealingKeys,
    readLocalDeploymentConfig,
    waitForConnected,
} from './devnet-helpers';
import { CORE_ABI } from '@/lib/core/contracts';
import { FIGARO_ERROR_MESSAGES } from '@/lib/shared/errors';
import { DEADLINE_PASSED_TEXT } from '@/lib/checkout/commitDeadline';
import { acceptNextOrder, authorizeIfAsked, confirmPreview, openOrders, placeOrder, sendSealed, seedSingleOrderTrade, openCheckout, specKey, tokenAllowance, tokenBalance } from './devnet-steps';


const SPEC = 'core-refusal-text.devnet.spec.ts';
const BUYER_KEY = specKey(SPEC, 'buyer');
/** The seller of the case with no accept: it never starts one, so it never approves a bond. */
const HELD_SELLER_KEY = specKey(SPEC, 'held-seller');
/** The seller of the case the page stops at the confirm: it approves no bond either. */
const STOPPED_SELLER_KEY = specKey(SPEC, 'stopped-seller');
/** The seller of the case the Core refuses: it accepts one order from two tabs. */
const TWICE_SELLER_KEY = specKey(SPEC, 'twice-seller');

/** The window the checkout signs a deadline for (`chainDeadline`'s default). */
const DEADLINE_WINDOW_SECONDS = 3_600n;

/**
 * One order of the spec's buyer, signed and sent sealed to the seller of
 * `sellerKey`, whose one item is `tag`'s. Returns the parties, the chain
 * reads the cases make out of band, and `passDeadline`, which moves the
 * chain's clock past the deadline the buyer signed: that deadline is the
 * latest block's time at signing plus the window, and that time is no later
 * than the latest block's time when the order was sent.
 */
async function sendOneOrder(page: Page, sellerKey: Hex, tag: string) {
    const config = readLocalDeploymentConfig();
    const core = config.figaroCore as Hex;
    const token = config.tokenAddress as Hex;
    const emitters = [core, config.batchVerifier].filter((a): a is Hex => !!a);
    const chain = localPublicClient();

    const { buyer, seller } = await seedSingleOrderTrade(page, { buyer: BUYER_KEY, seller: sellerKey }, {
        sellerName: `Core refusal seller (${tag})`,
        seededBy: SPEC,
        item: { id: `core-refusal-item-${tag}`, name: 'Refusal item', description: 'One item, ordered once', price: '1' },
        bindingId: `core-refusal-${tag}`,
    });

    const committedForBuyer = async () => (await chain.getContractEvents({
        address: emitters, abi: CORE_ABI, eventName: 'OrderCommitted', args: { buyer: buyer.address }, fromBlock: 0n,
    })).length;
    const committedBefore = await committedForBuyer();

    await publishSealingKeys(page, [seller.address]);
    await openCheckout(page, buyer.address, seller.address, { itemId: `core-refusal-item-${tag}` });
    await waitForConnected(page);
    await expect(page.getByTestId('checkout-path-direct'), 'the order is on the direct path').toBeVisible({ timeout: 30_000 });
    await placeOrder(page);
    await confirmAgreementPreviews(page, 1);
    await sendSealed(page);
    const sentAt = (await chain.getBlock({ blockTag: 'latest' })).timestamp;

    return {
        seller: seller.address,
        committedBefore,
        committedForBuyer,
        sellerBalance: () => tokenBalance(token, seller.address),
        sellerAllowanceToCore: () => tokenAllowance(token, seller.address, core),
        passDeadline: async () => {
            await advanceChainClock(DEADLINE_WINDOW_SECONDS + 120n);
            const now = (await chain.getBlock({ blockTag: 'latest' })).timestamp;
            expect(now, 'the chain\'s clock is past every deadline the checkout could have signed').toBeGreaterThan(sentAt + DEADLINE_WINDOW_SECONDS);
        },
    };
}

test.describe('AN ORDER PAST ITS DEADLINE, AND A REFUSAL OF THE CORE AS TEXT (devnet)', () => {
    test.setTimeout(300_000);

    test('the seller opens an order whose deadline has passed: the page offers no accept and says why, and nothing is approved or committed', async ({ page }) => {
        const order = await sendOneOrder(page, HELD_SELLER_KEY, 'held');

        // ── CLOCK: past the deadline, before the seller opens the order ──
        await order.passDeadline();
        const balanceBefore = await order.sellerBalance();
        const allowanceBefore = await order.sellerAllowanceToCore();

        // ── ORDERS: every order waiting on this seller is this spec's, and
        //    the clock is past each one's deadline ──
        await openOrders(page, order.seller);
        const cards = page.getByTestId('order-your-turn-card');
        const held = page.getByTestId('orders-act-expired');
        await cards.first().waitFor({ state: 'visible', timeout: 30_000 });
        await expect(held.first(), 'the card says the deadline has passed on the chain').toHaveText(DEADLINE_PASSED_TEXT, { timeout: 60_000 });
        await expect(held, 'every waiting order says so').toHaveCount(await cards.count());
        await expect(page.getByTestId('btn-accept-order'), 'no accept is offered past the deadline').toHaveCount(0);
        await expect(page.getByTestId('orders-your-turn-error'), 'nothing was tried, so nothing was refused').toHaveCount(0);

        // ── CHAIN FACTS, out of band ──
        expect(await order.committedForBuyer(), 'no order of this buyer was committed on either path').toBe(order.committedBefore);
        expect(await order.sellerBalance(), 'no bond left the seller').toBe(balanceBefore);
        expect(await order.sellerAllowanceToCore(), 'the seller approved no bond').toBe(allowanceBefore);
    });

    test('the deadline passes while the seller accepts: the page stops at the confirm and says the deadline has passed, and nothing is approved or committed', async ({ page }) => {
        const order = await sendOneOrder(page, STOPPED_SELLER_KEY, 'stopped');
        const balanceBefore = await order.sellerBalance();
        expect(await order.sellerAllowanceToCore(), 'the seller lets the Core take nothing yet, so its accept would have to send a bond approval').toBe(0n);

        // ── ACCEPT, then CLOCK, then CONFIRM: the accept is offered and
        //    started while the deadline stands; the clock passes it with the
        //    agreement preview open; the seller confirms, and the page reads
        //    the chain's time again before it asks the wallet for anything ──
        await acceptNextOrder(page, order.seller, { onPreview: order.passDeadline });

        await expect(page.getByTestId('orders-your-turn-error'), 'the page says the deadline has passed on the chain')
            .toHaveText(DEADLINE_PASSED_TEXT, { timeout: 60_000 });
        await expect(page.getByTestId('orders-act-expired').first(), 'and the card holds the order in the same words').toHaveText(DEADLINE_PASSED_TEXT, { timeout: 60_000 });
        await expect(page.getByTestId('btn-accept-order'), 'no accept is offered any more').toHaveCount(0);

        // ── CHAIN FACTS, out of band ──
        expect(await order.committedForBuyer(), 'no order of this buyer was committed on either path').toBe(order.committedBefore);
        expect(await order.sellerBalance(), 'no bond left the seller').toBe(balanceBefore);
        expect(await order.sellerAllowanceToCore(), 'the seller approved no bond: the approval was not sent').toBe(0n);
    });

    test('the seller accepts one order from two tabs: the page states the Core\'s refusal of the second commit in words, and one order is committed', async ({ page }) => {
        const refusal = FIGARO_ERROR_MESSAGES.ProcessAlreadyExists;
        expect(refusal, 'the table of texts holds one for ProcessAlreadyExists').toBeTruthy();
        const order = await sendOneOrder(page, TWICE_SELLER_KEY, 'twice');

        // ── FIRST TAB: the seller opens the order on /sign, authorizes its
        //    bond and starts the counter-signature; the preview opens ──
        await gotoAsWallet(page, order.seller, '/sign?e2e=devnet');
        await waitForConnected(page);
        const counterSign = page.getByTestId('btn-counter-sign');
        await authorizeIfAsked(page, counterSign, 'the order the buyer sent is on /sign, awaiting the seller');
        await counterSign.click();

        let balanceAfterCommit = 0n;
        await confirmPreview(page, async () => {
            // ── SECOND TAB, with the first tab's preview open: the seller
            //    accepts the same order on /orders, and the commit lands ──
            const second = await newWalletPage(page.context());
            await acceptNextOrder(second, order.seller);
            await expect.poll(order.committedForBuyer, { timeout: 60_000, message: 'the second tab\'s accept lands OrderCommitted' }).toBe(order.committedBefore + 1);
            balanceAfterCommit = await order.sellerBalance();
            await second.close();
        });

        // ── CONFIRM in the first tab: the seller signs the same order again,
        //    its commit is simulated, and the Core refuses it ──
        const shown = page.getByTestId('sign-error');
        await expect(shown, 'the page states the Core\'s refusal in words').toHaveText(refusal, { timeout: 60_000 });
        await expect(shown, 'never the bare name of the contract\'s error').not.toContainText('ProcessAlreadyExists');

        // ── CHAIN FACTS, out of band ──
        expect(await order.committedForBuyer(), 'exactly one order of this buyer was committed').toBe(order.committedBefore + 1);
        expect(await order.sellerBalance(), 'the refused commit took no second bond from the seller').toBe(balanceAfterCommit);
    });
});
