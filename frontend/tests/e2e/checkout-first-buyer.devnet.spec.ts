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
import { test, expect, gotoAsWallet } from './devnet-multi-test';
import { createPublicClient, createWalletClient, http, keccak256, parseAbi, parseUnits, stringToHex, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import {
    LOCAL_ANVIL,
    RPC_URL,
    discoverSeedAssemblies,
    fundDevnetWallets,
    isBindingOf,
    memberProfileBindings,
    pinJSONToIPFS,
    readLocalDeploymentConfig,
    seedRegisteredMember,
    waitForConnected,
} from './devnet-helpers';
import { attachLocalSigner } from './local-signer';

const TOKEN_ABI = parseAbi([
    'function allowance(address owner, address spender) view returns (uint256)',
    'function approve(address spender, uint256 amount) returns (bool)',
    'function decimals() view returns (uint8)',
    'function symbol() view returns (string)',
]);

const keyFor = (role: string) => keccak256(stringToHex(`checkout-first-buyer.devnet.spec.ts:${role}`));
const BUYER_KEY = keyFor('buyer');
const SELLER_KEY = keyFor('seller');

test.describe('CHECKOUT, FIRST BUYER — a gas line before each act, and no quote without a setting (devnet)', () => {
    test.setTimeout(300_000);

    test('a buyer whose browser names no quote token sees no quote of the payment, and the approval\'s gas cost before it is sent', async ({ page }) => {
        const config = readLocalDeploymentConfig();
        const core = config.figaroCore as Hex;
        const token = config.tokenAddress as Hex;
        const chain = createPublicClient({ chain: LOCAL_ANVIL, transport: http(RPC_URL) });
        const decimals = Number(await chain.readContract({ address: token, abi: TOKEN_ABI, functionName: 'decimals' }));
        const symbol = String(await chain.readContract({ address: token, abi: TOKEN_ABI, functionName: 'symbol' }));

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
                id: 'first-buyer-item', name: 'First buyer item', description: 'One item, for a first-time buyer',
                price: '1', category: 'digital', available: true,
            }],
        });
        await seedRegisteredMember({
            walletKey: SELLER_KEY,
            profile: {
                name: 'First buyer seller',
                description: 'seeded by checkout-first-buyer.devnet.spec.ts',
                catalogURI,
                acceptedTokens: [{ address: token, symbol, chainId: LOCAL_ANVIL.id }],
                defaultTokenAddress: token,
                processBindings: [{ bindingId: 'first-buyer', subjectAddress: seller.address, processDesignHash, coSellerBindings: [] }],
            },
        });
        expect(
            (await memberProfileBindings(seller.address)).some((b) => isBindingOf(b, processDesignHash)),
            'the seller\'s pinned profile binds the process design',
        ).toBe(true);
        const buyerClient = createWalletClient({ account: buyer, chain: LOCAL_ANVIL, transport: http(RPC_URL) });
        await chain.waitForTransactionReceipt({
            hash: await buyerClient.writeContract({ address: token, abi: TOKEN_ABI, functionName: 'approve', args: [core, 0n] }),
        });
        expect(await chain.readContract({ address: token, abi: TOKEN_ABI, functionName: 'allowance', args: [buyer.address, core] })).toBe(0n);

        // ── CHECKOUT ──
        await gotoAsWallet(page, buyer.address, `/s/view?seller=${seller.address}&e2e=devnet`);
        await page.getByTestId('member-detail-view').waitFor({ timeout: 30_000 });
        await waitForConnected(page);
        // A first-time buyer's browser names no quote token.
        expect(await page.evaluate(() => window.localStorage.getItem('figaro.quote-token'))).toBeNull();
        const add = page.locator('[data-testid^="btn-add-"]').first();
        await add.waitFor({ state: 'visible', timeout: 20_000 });
        await add.click();
        await page.getByTestId('btn-review-order').click();
        await page.getByTestId('checkout-view').waitFor({ timeout: 20_000 });
        await waitForConnected(page);
        await expect(page.getByTestId('checkout-path-direct'), 'the order is on the direct path').toBeVisible({ timeout: 30_000 });

        const lockedTotal = parseUnits((await page.getByTestId('checkout-locked-total').textContent({ timeout: 30_000 }))?.trim() ?? '', decimals);
        expect(lockedTotal, 'the checkout locks a bond').toBeGreaterThan(0n);
        await expect(page.getByTestId('checkout-payment-quote'), 'no quote of the payment without a quote token named').toHaveCount(0);

        // ── APPROVAL: its gas cost before the click, then the click sends it. ──
        await expect(page.getByTestId('checkout-approval-gas-cost-figure'), 'the approval\'s gas cost is shown before the act').toBeVisible({ timeout: 30_000 });
        await expect(page.getByTestId('checkout-approval-gas-cost')).toContainText('tokens of the chain’s native token');
        expect(await chain.readContract({ address: token, abi: TOKEN_ABI, functionName: 'allowance', args: [buyer.address, core] }),
            'showing the cost sent nothing').toBe(0n);
        await page.getByTestId('btn-place-order').click();
        await expect.poll(
            async () => chain.readContract({ address: token, abi: TOKEN_ABI, functionName: 'allowance', args: [buyer.address, core] }),
            { timeout: 60_000, message: 'the approval the line priced landed on the chain' },
        ).toBeGreaterThanOrEqual(lockedTotal);
        await expect(page.getByTestId('checkout-payment-quote'), 'still no quote of the payment').toHaveCount(0);
    });
});
