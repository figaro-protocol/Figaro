/**
 * core-refusal-text.devnet.spec.ts — a refusal of FigaroCore reaches the page
 * as readable text, never as the bare name of the contract's error.
 *
 * The refusal is `DeadlineExpired`: a signed commitment sent after the
 * deadline it carries. Every commitment the checkout builds carries a
 * deadline read from the chain's clock at signing (`chainDeadline`, the
 * latest block's time plus one hour), and FigaroCore checks it first in
 * `commit`, so the refusal is the same on every run whatever else the chain
 * holds.
 *
 * `/orders` holds an order's deadline against the chain's latest block
 * before it offers the accept (`useCommitActReads`,
 * `components/runtime/CommitAct.tsx`), so a seller who opens an order past
 * its deadline is offered nothing to send. The act reads the deadline once,
 * when it is offered: a deadline that passes after the seller has opened the
 * act is caught by no read of the page, and the Core's refusal of the
 * simulated commit is what stops it. The two cases, each with its own seller:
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
 *   the deadline passes during the accept, the Core refuses
 *     seed, order   as above.
 *     accept  the seller opens `/orders` while the deadline stands and
 *             starts the accept: the agreement preview opens.
 *     clock   with the preview open, the chain's clock moves past the
 *             deadline.
 *     confirm the seller confirms the terms and signs. The commit is
 *             simulated before it is sent, FigaroCore refuses it, and the
 *             page shows the refusal's text from the one table of texts
 *             (`FIGARO_ERROR_MESSAGES`, `lib/shared/errors.ts`).
 *     chain   no `OrderCommitted` for this buyer lands on either order
 *             emitter, and no bond leaves the seller's balance. The seller's
 *             bond approval, which the act sends after the confirm and
 *             before the commit, is not among the facts held here.
 *
 * Wallets: three keys derived from this spec's name, funded by
 * `fundDevnetWallets`, signed for in the browser through the local-key
 * signer bridge (`local-signer.ts`).
 *
 * Requires Anvil + ./scripts/devup.sh (deploy + populate) + Kubo + :3100.
 */
import { test, expect } from './devnet-multi-test';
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
import { acceptNextOrder, openOrders, placeOrder, sendSealed, seedSingleOrderTrade, openCheckout, specKey, tokenAllowance, tokenBalance } from './devnet-steps';


const SPEC = 'core-refusal-text.devnet.spec.ts';
const BUYER_KEY = specKey(SPEC, 'buyer');
/** The seller of the case the Core refuses. */
const SELLER_KEY = specKey(SPEC, 'seller');
/** The seller of the case with no accept: it never starts one, so it never approves a bond. */
const HELD_SELLER_KEY = specKey(SPEC, 'held-seller');

/** The window the checkout signs a deadline for (`chainDeadline`'s default). */
const DEADLINE_WINDOW_SECONDS = 3_600n;

/** What the card says in place of the accept (`CommitDeadlineHold`). */
const DEADLINE_PASSED = 'Its deadline has passed on the chain, so this order can no longer be sent.';

/**
 * One order of the spec's buyer, signed and sent sealed to the seller of
 * `sellerKey`, whose one item is `tag`'s. Returns the parties, the chain
 * reads both cases make out of band, and `passDeadline`, which moves the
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
        item: { id: `core-refusal-item-${tag}`, name: 'Refusal item', description: 'One item, whose order outlives its deadline', price: '1' },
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

test.describe('A REFUSAL OF THE CORE, AS TEXT — a commitment past its deadline (devnet)', () => {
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
        await expect(held.first(), 'the card says the deadline has passed on the chain').toHaveText(DEADLINE_PASSED, { timeout: 60_000 });
        await expect(held, 'every waiting order says so').toHaveCount(await cards.count());
        await expect(page.getByTestId('btn-accept-order'), 'no accept is offered past the deadline').toHaveCount(0);
        await expect(page.getByTestId('orders-your-turn-error'), 'nothing was tried, so nothing was refused').toHaveCount(0);

        // ── CHAIN FACTS, out of band ──
        expect(await order.committedForBuyer(), 'no order of this buyer was committed on either path').toBe(order.committedBefore);
        expect(await order.sellerBalance(), 'no bond left the seller').toBe(balanceBefore);
        expect(await order.sellerAllowanceToCore(), 'the seller approved no bond').toBe(allowanceBefore);
    });

    test('the deadline passes while the seller accepts: the page states the Core\'s refusal in words, and nothing is committed', async ({ page }) => {
        const refusal = FIGARO_ERROR_MESSAGES.DeadlineExpired;
        expect(refusal, 'the table of texts holds one for DeadlineExpired').toBeTruthy();
        const order = await sendOneOrder(page, SELLER_KEY, 'refused');
        const balanceBefore = await order.sellerBalance();

        // ── ACCEPT, then CLOCK, then CONFIRM: the accept is offered and
        //    started while the deadline stands; the clock passes it with the
        //    agreement preview open; the seller confirms, and the commit's
        //    simulation is refused by the Core ──
        await acceptNextOrder(page, order.seller, { onPreview: order.passDeadline });

        const shown = page.getByTestId('orders-your-turn-error');
        await expect(shown, 'the page states the Core\'s refusal in words').toHaveText(refusal, { timeout: 60_000 });
        await expect(shown, 'never the bare name of the contract\'s error').not.toContainText('DeadlineExpired');

        // ── CHAIN FACTS, out of band ──
        expect(await order.committedForBuyer(), 'no order of this buyer was committed on either path').toBe(order.committedBefore);
        expect(await order.sellerBalance(), 'no bond left the seller').toBe(balanceBefore);
    });
});
