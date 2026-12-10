/**
 * A signed order survives navigation until it is sent.
 *
 * Beta r4: two buyers signed an order, navigated away before "Send via
 * XMTP", and found /orders empty — the signed payload lived only in the
 * share panel's state. Now the tab keeps it: /orders lists it under
 * "Signed, not yet sent", Send relays it from there, and the "Awaiting
 * acceptance" row takes over, read from the tab's own sent copy: the order
 * went sealed to the seller, and no carrier hands it back to its sender.
 *
 * Seller: a populate seller (Northside Stationers, anvil[5], bound to the point-of-
 * sale reference by populate) — nothing seeded here. Buyer: anvil[0].
 *
 * Requires Anvil + ./scripts/deploy-local.sh + populate-test-data + Kubo + :3100.
 */
// lint-allow-no-chain-facts: signing and relaying write nothing to the chain — the
// order is off-chain until the seller counter-signs and commits (covered by the
// checkout specs); the fact this spec is responsible for is the tab's copy of the
// signed payload and its hand-off to the channel, both read from the page.
import { test, expect, gotoAsWallet, ANVIL_ACCOUNTS } from './devnet-multi-test';
import { mnemonicToAccount } from 'viem/accounts';
import { holdIpfsApi, waitForConnected, keyOf, primeRegisteredClauseSpecs, publishSealingKeys } from './devnet-helpers';

// Clause keys are located by the names their specs carry (`keyOf`), over
// the specs the chain registered — primed once per file.
test.beforeAll(async () => {
    await primeRegisteredClauseSpecs();
});

const ANVIL_MNEMONIC = 'test test test test test test test test test test test junk';
const STATIONER = mnemonicToAccount(ANVIL_MNEMONIC, { addressIndex: 5 }).address;
const BUYER = ANVIL_ACCOUNTS[0] as `0x${string}`;

test.describe('signed, not yet sent (devnet)', () => {
    test('the buyer finds the signed order on /orders after navigating away, sends it, and can dismiss it if the seller never accepts', async ({ page }) => {
        // Every order goes sealed to its recipient's published key: each wallet
        // this run sends an order to publishes one first, in this context.
        await publishSealingKeys(page, [STATIONER]);

        // ── Buyer signs at checkout, then leaves before Send ──
        await gotoAsWallet(page, BUYER, `/s/view?seller=${STATIONER}&e2e=devnet`);
        await page.getByTestId('member-detail-view').waitFor({ timeout: 30_000 });
        await waitForConnected(page);
        const addBtn = page.locator('[data-testid^="btn-add-"]').first();
        await addBtn.waitFor({ state: 'visible', timeout: 20_000 });
        await addBtn.click();
        await page.getByTestId('btn-review-order').click();
        await page.getByTestId('checkout-view').waitFor({ timeout: 20_000 });
        await waitForConnected(page);
        // The point-of-sale reference's particulars: the buyer collects at the
        // counter; the geolocation endpoints carry jurisdiction, typed.
        await page.locator(`[data-testid^="checkout-field-"][data-testid$="-${keyOf('figaro-modalities')}-modality-pickup"]`).first().check();
        await page.locator(`[data-testid^="checkout-field-"][data-testid$="-${keyOf('figaro-geolocation')}-origin"]`).first().fill('9q8yyk');
        await page.locator(`[data-testid^="checkout-field-"][data-testid$="-${keyOf('figaro-geolocation')}-destination"]`).first().fill('9q8yyk');
        const place = page.getByTestId('btn-place-order');
        await expect(place).toHaveText(/Place order/, { timeout: 30_000 });
        await place.click();
        await page.getByTestId('agreement-preview-modal').waitFor({ state: 'visible', timeout: 30_000 });
        await page.getByTestId('preview-confirm').click();
        await page.getByTestId('buyer-share-panel').waitFor({ timeout: 60_000 });
        // Signed. Navigate away WITHOUT sending.

        // ── /orders shows the signed order, not the empty state ──
        await page.goto('/orders?e2e=devnet', { waitUntil: 'domcontentloaded' });
        await page.getByTestId('orders-list').waitFor({ timeout: 30_000 });
        await waitForConnected(page);
        const unsent = page.getByTestId('order-unsent-row');
        await expect(unsent.first(), 'the signed order is listed as not yet sent').toBeVisible({ timeout: 30_000 });
        await expect(page.getByTestId('orders-empty')).toHaveCount(0);
        await expect(unsent.first().getByTestId('order-unsent-status')).toHaveText('Signed, not yet sent');

        // ── Send from /orders: the unsent row goes, the awaiting row takes over ──
        // While the channel holds the Send (beta r9: "froze the screen… with no
        // progress message"), the row says so and both controls stay closed — the
        // wait is held open on the real pin so the in-flight state is visible.
        const pin = await holdIpfsApi(page);
        const send = unsent.first().getByTestId('btn-send-unsent');
        await send.click();
        await expect(unsent.first().getByTestId('order-unsent-sending'), 'the row says the order is being sent')
            .toHaveText(/^Sending the signed order to .+\. Waiting for the channel to accept it\.$/, { timeout: 15_000 });
        await expect(send, 'Send is closed while the channel holds it').toBeDisabled();
        await expect(unsent.first().getByTestId('btn-discard-unsent'), 'Discard is closed while the channel holds it').toBeDisabled();
        pin.release();
        await expect(page.getByTestId('order-unsent-row'), 'the unsent row leaves once relayed').toHaveCount(0, { timeout: 30_000 });
        await expect(page.getByTestId('order-pending-row').first(), 'the relayed order awaits acceptance').toBeVisible({ timeout: 30_000 });

        // ── The buyer can dismiss a relayed order the seller never accepts ──
        // Beta r7 (procurement-buyer): a courier leg never counter-signed and
        // the "Awaiting acceptance" row carried no control — the buyer was
        // stuck. Nothing is on-chain (the commitment expires on its deadline),
        // so abandoning is safe; Dismiss clears the row, as it already does for
        // the incoming and ready-to-submit rows.
        const dismiss = page.getByTestId('order-pending-row').first().getByTestId('btn-dismiss-pending');
        await expect(dismiss, 'the awaiting-acceptance row offers a way out').toBeVisible();
        await dismiss.click();
        await expect(page.getByTestId('order-pending-row'), 'dismiss clears the stuck row').toHaveCount(0, { timeout: 30_000 });
    });
});
