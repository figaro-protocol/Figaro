/**
 * checkout-first-buyer.devnet.spec.ts — a first-time buyer's checkout, in a
 * browser that holds no setting of its own.
 *
 *   seed      one seller lists one item and binds the seeded single-order
 *             process design (found by shape from the registry); the buyer's
 *             allowance to FigaroCore is set to zero on the chain, so the
 *             bond's approval is owed.
 *   checkout  the buyer adds the item and opens the checkout. Its browser
 *             names no quote token on `/endpoints`, so no quote of the
 *             payment is shown, neither under the payment nor anywhere else.
 *   approval  before Place order is clicked, the approval's gas cost is
 *             shown; the click sends the approval, and the allowance on the
 *             chain, read out of band, covers the locked total.
 *
 * The gas is the chain's. Figaro takes nothing from a trade.
 *
 * Wallets: two keys derived from this spec's name, funded by
 * `fundDevnetWallets`, signed for in the browser through the local-key
 * signer bridge (`local-signer.ts`).
 *
 * Requires Anvil + ./scripts/devup.sh (deploy + populate) + Kubo + :3100.
 */
import { test, expect } from './devnet-multi-test';
import { type Hex } from 'viem';
import {
    readLocalDeploymentConfig, waitForConnected,
} from './devnet-helpers';
import { seedSingleOrderTrade, openSellerPage, cartToCheckout, specKey, tokenAllowance, tokenDecimals, resetAllowance, checkoutLockedTotal } from './devnet-steps';


const BUYER_KEY = specKey('checkout-first-buyer.devnet.spec.ts', 'buyer');
const SELLER_KEY = specKey('checkout-first-buyer.devnet.spec.ts', 'seller');

test.describe('CHECKOUT, FIRST BUYER — a gas line before each act, and no quote without a setting (devnet)', () => {
    test.setTimeout(300_000);

    test('a buyer whose browser names no quote token sees no quote of the payment, and the approval\'s gas cost before it is sent', async ({ page }) => {
        const config = readLocalDeploymentConfig();
        const core = config.figaroCore as Hex;
        const token = config.tokenAddress as Hex;
        const decimals = await tokenDecimals(token);

        // ── SEED ──
        const { buyer, seller } = await seedSingleOrderTrade(page, { buyer: BUYER_KEY, seller: SELLER_KEY }, {
            sellerName: 'First buyer seller',
            seededBy: 'checkout-first-buyer.devnet.spec.ts',
            item: { id: 'first-buyer-item', name: 'First buyer item', description: 'One item, for a first-time buyer', price: '1' },
            bindingId: 'first-buyer',
        });
        await resetAllowance(buyer, core);

        // ── CHECKOUT ──
        await openSellerPage(page, buyer.address, seller.address);
        // A first-time buyer's browser names no quote token.
        expect(await page.evaluate(() => window.localStorage.getItem('figaro.quote-token'))).toBeNull();
        await cartToCheckout(page);
        await waitForConnected(page);
        await expect(page.getByTestId('checkout-path-direct'), 'the order is on the direct path').toBeVisible({ timeout: 30_000 });

        const lockedTotal = await checkoutLockedTotal(page, decimals);
        expect(lockedTotal, 'the checkout locks a bond').toBeGreaterThan(0n);
        await expect(page.getByTestId('checkout-payment-quote'), 'no quote of the payment without a quote token named').toHaveCount(0);

        // ── APPROVAL: its gas cost before the click, then the click sends it. ──
        await expect(page.getByTestId('checkout-approval-gas-cost-figure'), 'the approval\'s gas cost is shown before the act').toBeVisible({ timeout: 30_000 });
        await expect(page.getByTestId('checkout-approval-gas-cost')).toContainText('tokens of the chain’s native token');
        expect(await tokenAllowance(token, buyer.address, core), 'showing the cost sent nothing').toBe(0n);
        await page.getByTestId('btn-place-order').click();
        await expect.poll(
            () => tokenAllowance(token, buyer.address, core),
            { timeout: 60_000, message: 'the approval the line priced landed on the chain' },
        ).toBeGreaterThanOrEqual(lockedTotal);
        await expect(page.getByTestId('checkout-payment-quote'), 'still no quote of the payment').toHaveCount(0);
    });
});
