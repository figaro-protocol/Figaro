/**
 * checkout-gas-cost.devnet.spec.ts — the gas cost of the checkout's first
 * transaction, shown beside the act before the buyer confirms it.
 *
 * The first act of a checkout that sends a transaction is the approval of
 * the buyer's bond to the path's contract, sent when the buyer places the
 * order with an allowance short of the locked total. Beside the Place order
 * button the page shows that approval's gas cost: the chain's estimate for
 * exactly `approve(FigaroCore, lockedTotal)` from the buyer, times the
 * chain's gas price, in tokens of the chain's native token.
 *
 *   seed      one seller lists one item and binds the seeded single-order
 *             process design (found by shape from the registry); the buyer's
 *             allowance to FigaroCore is set to zero on the chain first, so
 *             the approval is owed on every run.
 *   checkout  the buyer adds the item and opens the checkout.
 *   figure    the line beside Place order states a figure, and the figure is
 *             the one this spec computes out of band from the chain: the
 *             estimate of the same approve call times the gas price.
 *
 * The cost is the chain's gas. Figaro takes nothing from a trade.
 *
 * Wallets: two keys derived from this spec's name, funded by
 * `fundDevnetWallets`, signed for in the browser through the local-key
 * signer bridge (`local-signer.ts`).
 *
 * Requires Anvil + ./scripts/devup.sh (deploy + populate) + Kubo + :3100.
 */
import { test, expect, gotoAsWallet } from './devnet-multi-test';
import { createPublicClient, createWalletClient, formatEther, http, keccak256, parseAbi, parseUnits, stringToHex, type Hex } from 'viem';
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

const ERC20_ABI = parseAbi([
    'function allowance(address owner, address spender) view returns (uint256)',
    'function approve(address spender, uint256 amount) returns (bool)',
    'function decimals() view returns (uint8)',
    'function symbol() view returns (string)',
]);

const walletKey = (role: string) => keccak256(stringToHex(`checkout-gas-cost.devnet.spec.ts:${role}`));
const BUYER_KEY = walletKey('buyer');
const SELLER_KEY = walletKey('seller');

test.describe('CHECKOUT GAS COST — the first transaction states its gas cost before the act (devnet)', () => {
    test.setTimeout(240_000);

    test('beside Place order, the bond approval\'s gas cost is the chain\'s estimate for that exact call', async ({ page }) => {
        const config = readLocalDeploymentConfig();
        const core = config.figaroCore as Hex;
        const token = config.tokenAddress as Hex;
        const publicClient = createPublicClient({ chain: LOCAL_ANVIL, transport: http(RPC_URL) });
        const decimals = Number(await publicClient.readContract({ address: token, abi: ERC20_ABI, functionName: 'decimals' }));
        const symbol = String(await publicClient.readContract({ address: token, abi: ERC20_ABI, functionName: 'symbol' }));

        const buyer = privateKeyToAccount(BUYER_KEY);
        const seller = privateKeyToAccount(SELLER_KEY);
        await fundDevnetWallets([buyer.address, seller.address]);
        await attachLocalSigner(page.context(), {
            accounts: [buyer, seller],
            chain: LOCAL_ANVIL, rpcUrl: RPC_URL, defaultAccount: buyer.address,
        });

        // ── SEED: the seller binds the seeded single-order process design. ──
        const { blank } = await discoverSeedAssemblies();
        expect(blank, 'a single-order process design is registered (run populate-test-data)').toBeTruthy();
        const processDesignHash = blank!.processDesignHash;
        const { uri: catalogURI } = await pinJSONToIPFS({
            subjectAddress: seller.address,
            version: '1.0.0',
            unitSystem: 'metric' as const,
            items: [{
                id: 'gas-cost-item', name: 'Gas cost item', description: 'One item, priced for the checkout gas cost spec',
                price: '1', category: 'digital', available: true,
            }],
        });
        await seedRegisteredMember({
            walletKey: SELLER_KEY,
            profile: {
                name: 'Gas cost seller',
                description: 'seeded by checkout-gas-cost.devnet.spec.ts',
                catalogURI,
                acceptedTokens: [{ address: token, symbol, chainId: LOCAL_ANVIL.id }],
                defaultTokenAddress: token,
                processBindings: [{ bindingId: 'gas-cost', subjectAddress: seller.address, processDesignHash, coSellerBindings: [] }],
            },
        });
        expect(
            (await memberProfileBindings(seller.address)).some((b) => isBindingOf(b, processDesignHash)),
            'the seller\'s pinned profile binds the process design',
        ).toBe(true);

        // The approval is owed on every run: the buyer's allowance to
        // FigaroCore is zero on the chain before the checkout opens.
        const buyerClient = createWalletClient({ account: buyer, chain: LOCAL_ANVIL, transport: http(RPC_URL) });
        const reset = await buyerClient.writeContract({ address: token, abi: ERC20_ABI, functionName: 'approve', args: [core, 0n] });
        await publicClient.waitForTransactionReceipt({ hash: reset });
        expect(await publicClient.readContract({ address: token, abi: ERC20_ABI, functionName: 'allowance', args: [buyer.address, core] }))
            .toBe(0n);

        // ── CHECKOUT: the buyer adds the item and opens the checkout. ──
        await gotoAsWallet(page, buyer.address, `/s/view?seller=${seller.address}&e2e=devnet`);
        await page.getByTestId('member-detail-view').waitFor({ timeout: 30_000 });
        await waitForConnected(page);
        const addBtn = page.locator('[data-testid^="btn-add-"]').first();
        await addBtn.waitFor({ state: 'visible', timeout: 20_000 });
        await addBtn.click();
        await page.getByTestId('btn-review-order').click();
        await page.getByTestId('checkout-view').waitFor({ timeout: 20_000 });
        await waitForConnected(page);
        await expect(page.getByTestId('checkout-path-direct'), 'the order is on the direct path').toBeVisible({ timeout: 30_000 });

        // ── FIGURE: beside Place order, before any click. ──
        const lockedText = (await page.getByTestId('checkout-locked-total').textContent({ timeout: 30_000 }))?.trim() ?? '';
        const lockedTotal = parseUnits(lockedText, decimals);
        expect(lockedTotal, 'the checkout locks a bond').toBeGreaterThan(0n);
        await expect(page.getByTestId('btn-place-order')).toBeVisible();
        const figure = page.getByTestId('checkout-approval-gas-cost-figure');
        await expect(figure, 'the approval\'s gas cost is shown before the act').toBeVisible({ timeout: 30_000 });

        // The chain fact, read out of band: the estimate of the same approve
        // call from the buyer, times the gas price. No block is mined between
        // the page's read and this one, so the gas price is the same.
        const gas = await publicClient.estimateContractGas({
            address: token, abi: ERC20_ABI, functionName: 'approve', args: [core, lockedTotal], account: buyer.address,
        });
        const price = await publicClient.getGasPrice();
        expect(gas, 'the chain estimates gas for the approval').toBeGreaterThan(0n);
        await expect(figure, 'the figure is the chain\'s estimate times its gas price').toHaveText(formatEther(gas * price));
        await expect(page.getByTestId('checkout-approval-gas-cost')).toContainText('tokens of the chain’s native token');

        // Nothing was sent by showing it: the allowance on the chain is still zero.
        expect(await publicClient.readContract({ address: token, abi: ERC20_ABI, functionName: 'allowance', args: [buyer.address, core] }))
            .toBe(0n);
    });
});
