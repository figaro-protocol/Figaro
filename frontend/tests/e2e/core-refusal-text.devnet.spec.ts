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
 *   seed      one seller lists one item and binds the seeded single-order
 *             process design (found by shape from the registry), and
 *             publishes its sealing key.
 *   order     the buyer checks out, signs, and sends the order sealed to
 *             the seller.
 *   clock     out of band, the chain's clock moves past the deadline the
 *             buyer signed (more than one hour past the latest block's time
 *             once the order was sent), and one block is mined.
 *   accept    the seller accepts on `/orders` and confirms the terms. The
 *             commit is simulated before it is sent, FigaroCore refuses it,
 *             and the page shows the refusal's text from the one table of
 *             texts (`FIGARO_ERROR_MESSAGES`, `lib/shared/errors.ts`).
 *
 * Chain facts, out of band: no `OrderCommitted` for this buyer lands on
 * either order emitter, and no bond leaves the seller's balance.
 *
 * Wallets: two keys derived from this spec's name, funded by
 * `fundDevnetWallets`, signed for in the browser through the local-key
 * signer bridge (`local-signer.ts`).
 *
 * Requires Anvil + ./scripts/devup.sh (deploy + populate) + Kubo + :3100.
 */
import { test, expect, gotoAsWallet } from './devnet-multi-test';
import { keccak256, parseAbi, stringToHex, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import {
    LOCAL_ANVIL,
    RPC_URL,
    advanceChainClock,
    confirmAgreementPreviews,
    discoverSeedAssemblies,
    fundDevnetWallets,
    isBindingOf,
    localPublicClient,
    memberProfileBindings,
    pinJSONToIPFS,
    publishSealingKeys,
    readLocalDeploymentConfig,
    seedRegisteredMember,
    waitForConnected,
} from './devnet-helpers';
import { attachLocalSigner } from './local-signer';
import { CORE_ABI } from '@/lib/core/contracts';
import { FIGARO_ERROR_MESSAGES } from '@/lib/shared/errors';

const TOKEN_ABI = parseAbi([
    'function balanceOf(address) view returns (uint256)',
    'function symbol() view returns (string)',
]);

const keyFor = (role: string) => keccak256(stringToHex(`core-refusal-text.devnet.spec.ts:${role}`));
const BUYER_KEY = keyFor('buyer');
const SELLER_KEY = keyFor('seller');

/** The window the checkout signs a deadline for (`chainDeadline`'s default). */
const DEADLINE_WINDOW_SECONDS = 3_600n;

test.describe('A REFUSAL OF THE CORE, AS TEXT — a commitment sent past its deadline (devnet)', () => {
    test.setTimeout(300_000);

    test('the seller accepts an order whose deadline has passed: the page states the refusal, and nothing is committed', async ({ page }) => {
        page.on('dialog', (dialog) => { void dialog.accept().catch(() => {}); });
        const config = readLocalDeploymentConfig();
        const core = config.figaroCore as Hex;
        const token = config.tokenAddress as Hex;
        const emitters = [core, config.batchVerifier].filter((a): a is Hex => !!a);
        const chain = localPublicClient();
        const symbol = String(await chain.readContract({ address: token, abi: TOKEN_ABI, functionName: 'symbol' }));
        const refusal = FIGARO_ERROR_MESSAGES.DeadlineExpired;
        expect(refusal, 'the table of texts holds one for DeadlineExpired').toBeTruthy();

        const buyer = privateKeyToAccount(BUYER_KEY);
        const seller = privateKeyToAccount(SELLER_KEY);
        await fundDevnetWallets([buyer.address, seller.address]);
        await attachLocalSigner(page.context(), {
            accounts: [buyer, seller],
            chain: LOCAL_ANVIL, rpcUrl: RPC_URL, defaultAccount: buyer.address,
        });

        // ── SEED ──
        const { blank } = await discoverSeedAssemblies();
        expect(blank, 'a single-order process design is registered (run populate-test-data)').toBeTruthy();
        const processDesignHash = blank!.processDesignHash;
        const { uri: catalogURI } = await pinJSONToIPFS({
            subjectAddress: seller.address,
            version: '1.0.0',
            unitSystem: 'metric' as const,
            items: [{
                id: 'core-refusal-item', name: 'Refusal item', description: 'One item, sent past its deadline',
                price: '1', category: 'digital', available: true,
            }],
        });
        await seedRegisteredMember({
            walletKey: SELLER_KEY,
            profile: {
                name: 'Core refusal seller',
                description: 'seeded by core-refusal-text.devnet.spec.ts',
                catalogURI,
                acceptedTokens: [{ address: token, symbol, chainId: LOCAL_ANVIL.id }],
                defaultTokenAddress: token,
                processBindings: [{ bindingId: 'core-refusal', subjectAddress: seller.address, processDesignHash, coSellerBindings: [] }],
            },
        });
        expect(
            (await memberProfileBindings(seller.address)).some((b) => isBindingOf(b, processDesignHash)),
            'the seller\'s pinned profile binds the process design',
        ).toBe(true);

        const committedForBuyer = async () => (await chain.getContractEvents({
            address: emitters, abi: CORE_ABI, eventName: 'OrderCommitted', args: { buyer: buyer.address }, fromBlock: 0n,
        })).length;
        const committedBefore = await committedForBuyer();

        // ── ORDER: the buyer signs and sends it sealed to the seller ──
        await publishSealingKeys(page, [seller.address]);
        await gotoAsWallet(page, buyer.address, `/s/view?seller=${seller.address}&e2e=devnet`);
        await page.getByTestId('member-detail-view').waitFor({ timeout: 30_000 });
        await waitForConnected(page);
        const add = page.getByTestId('btn-add-core-refusal-item');
        await add.waitFor({ state: 'visible', timeout: 20_000 });
        await add.click();
        await page.getByTestId('btn-review-order').click();
        await page.getByTestId('checkout-view').waitFor({ timeout: 20_000 });
        await waitForConnected(page);
        await expect(page.getByTestId('checkout-path-direct'), 'the order is on the direct path').toBeVisible({ timeout: 30_000 });
        const place = page.getByTestId('btn-place-order');
        await expect(place, 'buyer connected + order ready → "Place order"').toHaveText(/Place order/, { timeout: 20_000 });
        await place.click();
        await confirmAgreementPreviews(page, 1);
        await page.getByTestId('send-commitment-sealed').click();
        await expect(page.getByTestId('commitment-send-status')).toBeVisible({ timeout: 30_000 });

        // ── CLOCK: past the deadline the buyer signed. The deadline is the
        //    latest block's time at signing plus the window, and that time is
        //    no later than the latest block's time now. ──
        const sentAt = (await chain.getBlock({ blockTag: 'latest' })).timestamp;
        await advanceChainClock(DEADLINE_WINDOW_SECONDS + 120n);
        const now = (await chain.getBlock({ blockTag: 'latest' })).timestamp;
        expect(now, 'the chain\'s clock is past every deadline the checkout could have signed').toBeGreaterThan(sentAt + DEADLINE_WINDOW_SECONDS);
        const sellerBalanceBefore = await chain.readContract({ address: token, abi: TOKEN_ABI, functionName: 'balanceOf', args: [seller.address] });

        // ── ACCEPT: the seller confirms the terms; the commit is refused ──
        await gotoAsWallet(page, seller.address, '/orders?e2e=devnet');
        await page.getByTestId('orders-list').waitFor({ timeout: 30_000 });
        await waitForConnected(page);
        await page.getByTestId('order-your-turn-card').first().waitFor({ state: 'visible', timeout: 30_000 });
        await page.getByTestId('btn-accept-order').first().click();
        await page.getByTestId('agreement-preview-modal').waitFor({ state: 'visible', timeout: 30_000 });
        await page.getByTestId('preview-confirm').click();

        const shown = page.getByTestId('orders-your-turn-error');
        await expect(shown, 'the page states the Core\'s refusal in words').toHaveText(refusal, { timeout: 60_000 });
        await expect(shown, 'never the bare name of the contract\'s error').not.toContainText('DeadlineExpired');

        // ── CHAIN FACTS, out of band ──
        expect(await committedForBuyer(), 'no order of this buyer was committed on either path').toBe(committedBefore);
        expect(await chain.readContract({ address: token, abi: TOKEN_ABI, functionName: 'balanceOf', args: [seller.address] }),
            'no bond left the seller').toBe(sellerBalanceBefore);
    });
});
