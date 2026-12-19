/**
 * links-only-trade.devnet.spec.ts — a trade completes over the links-only
 * channel, with no messaging network.
 *
 * Every page of the run is opened with `?e2e-channel=none`
 * (`isE2ELinksOnlySession`, `lib/shared/e2e.ts`): no transport serves any
 * pair, so the channel factory hands every page the links-only floor
 * (`createNullChannel`), whose every send refuses.
 *
 *   commit  → the buyer signs an order to the seller; the send to the
 *             seller's wallet refuses and the panel says the order goes as a
 *             link; the buyer copies the order, which is sealed to the
 *             seller's published key; the seller opens `/sign` through the
 *             link that carries it, reviews, counter-signs, and the order
 *             commits with both bonds pulled
 *   resolve → the buyer closes the process on its order page; the seller is
 *             paid and both bonds are refunded
 *
 * Out of band: the commit and the closing are read from FigaroCore's events,
 * the bonds and the payout from the token's balances, and the mock bus that
 * every other devnet session uses is read empty of any order.
 *
 * Two wallets (the multi-wallet fixture): buyer anvil[0]; seller anvil[13],
 * the wizard seller bound to the seed assembly by the `devnet-authoring` gate.
 */
import { test, expect, gotoAsWallet } from './devnet-multi-test';
import { createPublicClient, http, type Hex } from 'viem';
import { calculateBonds, ERC20_ABI } from '@figaro-protocol/sdk';
import { readLocalDeploymentConfig, waitForConnected, RPC_URL, LOCAL_ANVIL, publishSealingKeys, mockBusMessageTypes } from './devnet-helpers';
import { CORE_ABI } from '@/lib/core/contracts';
import { ANVIL_ACCOUNTS } from '../anvilAccounts';

// anvil[13] — the wizard-registered seller, bound to the seed assembly.
const SELLER = '0x1cbd3b2770909d4e10f157cabc84c7264073c9ec' as Hex;
// anvil[0] — the fixture's default buyer.
const BUYER = ANVIL_ACCOUNTS[0] as Hex;
/** The query every page of this run carries: a devnet session with no channel. */
const LINKS_ONLY = 'e2e=devnet&e2e-channel=none';

test.describe('a trade over the links-only channel, with no messaging network (devnet)', () => {
    test.setTimeout(240_000);

    test('the order travels as a copied link, commits, and the buyer closes the process', async ({ page }) => {
        // The close asks the buyer to confirm, and Playwright dismisses a dialog no handler accepts.
        page.on('dialog', (dialog) => { void dialog.accept().catch(() => {}); });
        const config = readLocalDeploymentConfig();
        const core = config.figaroCore as Hex;
        const token = config.tokenAddress as Hex;
        const publicClient = createPublicClient({ chain: LOCAL_ANVIL, transport: http(RPC_URL) });
        const balanceOf = (who: Hex) =>
            publicClient.readContract({ address: token, abi: ERC20_ABI, functionName: 'balanceOf', args: [who] }) as Promise<bigint>;
        const committedEvents = () => publicClient.getContractEvents({
            address: core, abi: CORE_ABI, eventName: 'OrderCommitted', args: { buyer: BUYER }, fromBlock: 0n,
        });
        const resolvedEvents = () => publicClient.getContractEvents({
            address: core, abi: CORE_ABI, eventName: 'ProcessResolved', args: { buyer: BUYER }, fromBlock: 0n,
        });
        const [committedBefore, resolvedBefore] = await Promise.all([committedEvents(), resolvedEvents()]);
        const [buyer0, seller0, core0] = await Promise.all([balanceOf(BUYER), balanceOf(SELLER), balanceOf(core)]);

        // The copied order is read back from the clipboard, as the buyer would paste it.
        await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
        // The order goes sealed to the seller's published key.
        await publishSealingKeys(page, [SELLER]);

        // ── Buyer: cart → checkout → sign ──
        await gotoAsWallet(page, BUYER, `/s/view?seller=${SELLER}&${LINKS_ONLY}`);
        await page.getByTestId('member-detail-view').waitFor({ timeout: 30000 });
        await waitForConnected(page);
        const addBtn = page.locator('[data-testid^="btn-add-"]').first();
        await addBtn.waitFor({ state: 'visible', timeout: 20000 });
        await addBtn.click();
        await page.getByTestId('btn-review-order').click();
        await page.getByTestId('checkout-view').waitFor({ timeout: 20000 });
        const place = page.getByTestId('btn-place-order');
        await expect(place, 'buyer connected + order ready → "Place order"').toHaveText(/Place order/, { timeout: 20000 });
        await place.click();
        await page.getByTestId('agreement-preview-modal').waitFor({ state: 'visible', timeout: 30000 });
        await page.getByTestId('preview-confirm').click();
        await page.getByTestId('buyer-share-panel').waitFor({ timeout: 60000 });

        // ── The send has no channel: it refuses and the panel says the order goes as a link ──
        await expect(page.getByTestId('commitment-sealing-sealed'), 'the order is sealed to the seller\'s published key')
            .toBeVisible({ timeout: 30000 });
        await page.getByTestId('send-commitment-sealed').click();
        await expect(page.getByTestId('commitment-send-status'), 'the floor refuses the send')
            .toContainText('No message channel is open', { timeout: 30000 });
        await expect(page.getByTestId('commitment-send-status')).toContainText('Copy the order');

        // ── The buyer copies the order ──
        await page.getByTestId('copy-commitment-link').click();
        await expect(page.getByTestId('copy-commitment-link')).toHaveText('Copied!');
        const copied = await page.evaluate(() => navigator.clipboard.readText());
        expect(JSON.parse(copied).type, 'the copied order is the sealed message, never the order in clear')
            .toBe('SEALED_COMMITMENT_PAYLOAD');

        // ── Seller: opens /sign through the link that carries the copied order ──
        await gotoAsWallet(page, SELLER, `/sign?payload=${encodeURIComponent(copied)}&${LINKS_ONLY}`);
        await waitForConnected(page);
        await page.getByTestId('agreement-review').waitFor({ state: 'visible', timeout: 60000 });
        await expect(page.getByTestId('preview-buyer')).toHaveText(new RegExp(BUYER, 'i'));
        await expect(page.getByTestId('preview-seller')).toHaveText(new RegExp(SELLER, 'i'));
        await expect(page.getByTestId('sign-agreement-verified'), 'the linked terms verify against the signed hash')
            .toBeVisible();
        const counterSign = page.getByTestId('btn-counter-sign');
        const authorize = page.getByRole('button', { name: /Authorize Payment/ });
        await expect(counterSign.or(authorize)).toBeVisible({ timeout: 60000 });
        if (await authorize.isVisible()) {
            await authorize.click();
        }
        await counterSign.waitFor({ state: 'visible', timeout: 60000 });
        await counterSign.click();
        await page.getByTestId('agreement-preview-modal').waitFor({ state: 'visible', timeout: 30000 });
        await page.getByTestId('preview-confirm').click();

        // ── On-chain: one new OrderCommitted for this buyer and seller ──
        await expect.poll(async () => (await committedEvents()).length, {
            timeout: 60000, message: 'a new OrderCommitted lands on-chain for the buyer',
        }).toBe(committedBefore.length + 1);
        const committed = (await committedEvents()).at(-1)!;
        expect(committed.args.seller?.toLowerCase()).toBe(SELLER.toLowerCase());
        await expect(page.getByText('Commitment submitted on-chain.')).toBeVisible({ timeout: 30000 });
        const payment = committed.args.payment!;
        const { buyerBond, sellerBond } = calculateBonds(committed.args.runningTotal!, payment);
        const [buyer1, seller1, core1] = await Promise.all([balanceOf(BUYER), balanceOf(SELLER), balanceOf(core)]);
        expect(buyer0 - buyer1, 'the buyer bond is pulled').toBe(buyerBond);
        expect(seller0 - seller1, 'the seller bond is pulled').toBe(sellerBond);
        expect(core1 - core0, 'FigaroCore holds both bonds').toBe(buyerBond + sellerBond);

        // ── Buyer: closes the process on its order page ──
        const processId = committed.args.processId as Hex;
        await gotoAsWallet(page, BUYER, `/orders/view?process=${processId}&${LINKS_ONLY}`);
        await page.getByTestId('order-timeline-view').waitFor({ timeout: 30000 });
        await waitForConnected(page);
        const resolveBtn = page.getByTestId('capability-execute-resolve-process');
        await expect(resolveBtn, 'the buyer can close the process').toBeEnabled({ timeout: 30000 });
        await resolveBtn.click();
        await expect.poll(async () => (await resolvedEvents()).length, {
            timeout: 60000, message: 'ProcessResolved lands on-chain',
        }).toBe(resolvedBefore.length + 1);
        expect((await resolvedEvents()).at(-1)!.args.processId).toBe(processId);

        // ── The closing: the seller is paid, every bond refunded ──
        const [buyer2, seller2, core2] = await Promise.all([balanceOf(BUYER), balanceOf(SELLER), balanceOf(core)]);
        expect(buyer0 - buyer2, 'the buyer paid the payment and nothing more').toBe(payment);
        expect(seller2 - seller0, 'the seller earned the payment').toBe(payment);
        expect(core2, 'FigaroCore returns to its balance before the trade').toBe(core0);

        // ── No messaging network carried the order ──
        const busTypes = await mockBusMessageTypes(page);
        expect(busTypes.filter((t) => t === 'SEALED_COMMITMENT_PAYLOAD' || t === 'COMMITMENT_PAYLOAD'),
            'the mock bus carried no order').toEqual([]);
    });
});
