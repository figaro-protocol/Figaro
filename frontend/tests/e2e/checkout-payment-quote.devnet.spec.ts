/**
 * checkout-payment-quote.devnet.spec.ts — the quote of the payment in a
 * token the visitor names, beside the payment at checkout.
 *
 *   seed      one seller lists one item in the deployment's token and binds
 *             the seeded single-order process design (found by shape from
 *             the registry). The venue the deployment's swap coordinator
 *             names is set to a rate that is not one to one (3 out per 7
 *             in), and the rate it held is restored after.
 *   name      the buyer opens `/endpoints`, names the deployment's second
 *             token as its quote token, and the page checks it on the chain
 *             (it answers its symbol) before it is named.
 *   checkout  the buyer adds the item and opens the checkout. Beside the
 *             payment the page shows the quote: the second token's symbol,
 *             the figure, the kind of venue and the venue's router.
 *
 * The figure is held to the venue's own read, out of band: the router the
 * coordinator states on the chain, and the rate that router answers
 * (`rateNumerator`, `rateDenominator`), give the input of the quote token
 * that buys exactly the payment, rounded up. The payment is the listed price
 * read back from the seller's pinned catalog, and half the locked total the
 * page states. The quote is a quote: nothing is sent, and no allowance moves.
 *
 * Wallets: two keys derived from this spec's name, funded by
 * `fundDevnetWallets`, signed for in the browser through the local-key
 * signer bridge (`local-signer.ts`).
 *
 * Requires Anvil + ./scripts/devup.sh (deploy + populate) + Kubo + :3100.
 */
import { test, expect, gotoAsWallet } from './devnet-multi-test';
import { formatUnits, keccak256, parseAbi, parseUnits, stringToHex, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import {
    LOCAL_ANVIL,
    RPC_URL,
    VENUE_ABI,
    discoverSeedAssemblies,
    fundDevnetWallets,
    isBindingOf,
    latestMemberProfileURI,
    localPublicClient,
    memberProfileBindings,
    pinJSONToIPFS,
    readLocalDeploymentConfig,
    resolveIpfsURI,
    seedRegisteredMember,
    setVenueRate,
    swapCoordinatorStated,
    waitForConnected,
} from './devnet-helpers';
import { attachLocalSigner } from './local-signer';

const TOKEN_ABI = parseAbi([
    'function allowance(address owner, address spender) view returns (uint256)',
    'function decimals() view returns (uint8)',
    'function symbol() view returns (string)',
]);

const keyFor = (role: string) => keccak256(stringToHex(`checkout-payment-quote.devnet.spec.ts:${role}`));
const BUYER_KEY = keyFor('buyer');
const SELLER_KEY = keyFor('seller');
const ITEM_ID = 'payment-quote-item';
const ITEM_PRICE = '1';

test.describe('CHECKOUT, PAYMENT QUOTE — a quote token named on /endpoints, quoted by the venue on the chain (devnet)', () => {
    test.setTimeout(300_000);

    test('the buyer names a quote token; the checkout quotes the payment in it, with its source, at the venue\'s own rate', async ({ page }) => {
        const config = readLocalDeploymentConfig();
        const core = config.figaroCore as Hex;
        const token = config.tokenAddress as Hex;
        const quoteToken = config.permitTokenAddress as Hex;
        expect(token, 'the deployment names its token (run ./scripts/deploy-local.sh)').toBeTruthy();
        expect(quoteToken, 'the deployment names a second token to quote in (run ./scripts/deploy-local.sh)').toBeTruthy();
        expect(quoteToken.toLowerCase(), 'the quote token is not the payment\'s token').not.toBe(token.toLowerCase());
        const chain = localPublicClient();
        const [decimals, symbol, quoteDecimals, quoteSymbol] = await Promise.all([
            chain.readContract({ address: token, abi: TOKEN_ABI, functionName: 'decimals' }).then(Number),
            chain.readContract({ address: token, abi: TOKEN_ABI, functionName: 'symbol' }).then(String),
            chain.readContract({ address: quoteToken, abi: TOKEN_ABI, functionName: 'decimals' }).then(Number),
            chain.readContract({ address: quoteToken, abi: TOKEN_ABI, functionName: 'symbol' }).then(String),
        ]);
        // The venue the page reads: the router the coordinator states on the chain.
        const { router } = await swapCoordinatorStated(chain);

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
                id: ITEM_ID, name: 'Payment quote item', description: 'One item, quoted in another token',
                price: ITEM_PRICE, category: 'digital', available: true,
            }],
        });
        await seedRegisteredMember({
            walletKey: SELLER_KEY,
            profile: {
                name: 'Payment quote seller',
                description: 'seeded by checkout-payment-quote.devnet.spec.ts',
                catalogURI,
                acceptedTokens: [{ address: token, symbol, chainId: LOCAL_ANVIL.id }],
                defaultTokenAddress: token,
                processBindings: [{ bindingId: 'payment-quote', subjectAddress: seller.address, processDesignHash, coSellerBindings: [] }],
            },
        });
        expect(
            (await memberProfileBindings(seller.address)).some((b) => isBindingOf(b, processDesignHash)),
            'the seller\'s pinned profile binds the process design',
        ).toBe(true);
        // The listed price, read back from the seller's pinned catalog (chain → IPFS).
        const profileURI = await latestMemberProfileURI(seller.address);
        expect(profileURI, 'the seller has a pinned profile').toBeTruthy();
        const profile = await (await fetch(resolveIpfsURI(profileURI!))).json() as { catalogURI?: string };
        const catalog = await (await fetch(resolveIpfsURI(profile.catalogURI!))).json() as { items?: Array<{ id: string; price: string }> };
        const listed = catalog.items?.find((i) => i.id === ITEM_ID);
        expect(listed, 'the pinned catalog lists the item').toBeTruthy();
        const payment = parseUnits(listed!.price, decimals);

        const [rateNumBefore, rateDenBefore] = await Promise.all([
            chain.readContract({ address: router, abi: VENUE_ABI, functionName: 'rateNumerator' }),
            chain.readContract({ address: router, abi: VENUE_ABI, functionName: 'rateDenominator' }),
        ]);
        // A rate that is not one to one, so the figure is a real quote: 3 out per 7 in.
        await setVenueRate(3n, 7n, router);
        try {
            const allowanceBefore = await chain.readContract({ address: token, abi: TOKEN_ABI, functionName: 'allowance', args: [buyer.address, core] });

            // ── NAME the quote token on /endpoints ──
            await gotoAsWallet(page, buyer.address, '/endpoints?e2e=devnet');
            const card = page.getByTestId('quote-token-setting');
            await card.waitFor({ state: 'visible', timeout: 30_000 });
            await expect(page.getByTestId('quote-token-current'), 'a first visit names no quote token')
                .toContainText('No token is named in this browser for this chain');
            await page.getByTestId('quote-token-change').click();
            await expect(page.getByTestId('quote-token-before'), 'what naming a token does is said before an address is accepted')
                .toContainText('It is not what the payment is worth');
            await page.getByTestId('quote-token-input').fill(quoteToken);
            await page.getByTestId('quote-token-check').click();
            await expect(page.getByTestId('quote-token-answers-symbol'), 'the page checked the address on the chain: it answers the token\'s symbol')
                .toHaveText(quoteSymbol, { timeout: 30_000 });
            await page.getByTestId('quote-token-save').click();
            await expect(page.getByTestId('quote-token-current-address'), 'the token is named in this browser')
                .toHaveText(new RegExp(`^${quoteToken}$`, 'i'), { timeout: 10_000 });
            const stored = await page.evaluate(() => window.localStorage.getItem('figaro.quote-token'));
            expect(JSON.parse(stored ?? '{}')[String(LOCAL_ANVIL.id)]?.toLowerCase(), 'kept in this browser, for this chain')
                .toBe(quoteToken.toLowerCase());

            // ── CHECKOUT ──
            await gotoAsWallet(page, buyer.address, `/s/view?seller=${seller.address}&e2e=devnet`);
            await page.getByTestId('member-detail-view').waitFor({ timeout: 30_000 });
            await waitForConnected(page);
            const add = page.getByTestId(`btn-add-${ITEM_ID}`);
            await add.waitFor({ state: 'visible', timeout: 20_000 });
            await add.click();
            await page.getByTestId('btn-review-order').click();
            await page.getByTestId('checkout-view').waitFor({ timeout: 20_000 });
            await waitForConnected(page);
            await expect(page.getByTestId('checkout-path-direct'), 'the order is on the direct path').toBeVisible({ timeout: 30_000 });

            const lockedTotal = parseUnits((await page.getByTestId('checkout-locked-total').textContent({ timeout: 30_000 }))?.trim() ?? '', decimals);
            expect(lockedTotal, 'the buyer locks twice the listed price').toBe(2n * payment);

            // The venue's own read, out of band: the input of the quote token
            // that buys exactly the payment, rounded up (amountIn = ceil(out·den/num)).
            const [num, den] = await Promise.all([
                chain.readContract({ address: router, abi: VENUE_ABI, functionName: 'rateNumerator' }),
                chain.readContract({ address: router, abi: VENUE_ABI, functionName: 'rateDenominator' }),
            ]);
            expect([num, den], 'the venue holds the rate this spec set').toEqual([3n, 7n]);
            const expected = (payment * den + num - 1n) / num;

            const quote = page.getByTestId('checkout-payment-quote');
            await expect(quote, 'the checkout quotes the payment in the named token').toBeVisible({ timeout: 30_000 });
            await expect(page.getByTestId('checkout-payment-quote-symbol'), 'the quote is in the named token, by its own symbol')
                .toHaveText(quoteSymbol);
            await expect(page.getByTestId('checkout-payment-quote-figure'), 'the figure is the venue\'s exact-output quote of the payment')
                .toHaveText(formatUnits(expected, quoteDecimals));
            await expect(page.getByTestId('checkout-payment-quote-router'), 'the source names the router the coordinator states')
                .toHaveText(new RegExp(`^${router}$`, 'i'));
            await expect(quote, 'the source names the kind of venue the router answered as').toContainText('devnet-mock venue');
            await expect(quote, 'the line says it is a quote, not the payment\'s worth').toContainText('not the payment\'s worth');
            await expect(quote, 'one quote, of the payment alone').toHaveCount(1);

            // A quote sends nothing.
            expect(await chain.readContract({ address: token, abi: TOKEN_ABI, functionName: 'allowance', args: [buyer.address, core] }),
                'showing the quote moved no allowance').toBe(allowanceBefore);
        } finally {
            await setVenueRate(rateNumBefore, rateDenBefore, router);
        }
    });
});
