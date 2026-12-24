/**
 * THE SWAP-FUNDED ON-RAMP, LIVE — the second public-rehearsal spec, the
 * smoke's sibling: a buyer who holds NONE of the process denomination funds
 * their bond from another token the seller accepts, through
 * `WitnessSwapAndCommitCoordinator` and the chain's real swap venue (Sepolia:
 * Uniswap SwapRouter02 + a real WETH/USDC pool; devnet: the mock venue).
 *
 * Runs AFTER `live-order.sepolia.spec.ts` on the same chain — that spec
 * registers the seller this one trades with (same keys, same persisted
 * browser profile). Chain-aware like the smoke: `E2E_CHAIN=sepolia` is the
 * public rehearsal; unset, the same spec rehearses on the devnet.
 *
 * What it does, all through the real UI except the scenario set-up:
 *   0. set-up (out-of-band, idempotent): the seller's profile ACCEPTS the
 *      funding token (edited through /members/edit/identity if not yet); the
 *      buyer holds none of the denomination (moved to the seller) and holds
 *      the funding token (Sepolia: ETH wrapped to WETH; devnet: minted).
 *   1. buyer: item → checkout → the on-ramp panel offers the funding token →
 *      authorize (Permit2) → Place order → the confirm shows the swap leg and
 *      its signed cap → share over the coordination channel;
 *   2. seller: /orders → accept → the coordinator swaps + commits atomically.
 * Chain facts asserted out-of-band: OrderCommitted for the buyer; the commit
 * went THROUGH the coordinator; the buyer's funding token fell by ≤ the cap
 * they signed and > 0; FigaroCore holds the bonds in the denomination; the
 * coordinator holds nothing afterwards.
 */
import { expect, test } from '@playwright/test';
import { formatUnits, parseAbi, parseUnits, type Hex } from 'viem';
import { calculateBonds, MEMBERS_REGISTRY_ABI } from '@figaro-protocol/sdk';
import { readFundingLegs } from '@figaro-protocol/sdk/derive';
import { CORE_ABI, ERC20_ABI } from '@/lib/core/contracts';
import { E2E_CHAIN, committedThrough, TEST_TOKEN_ABI, readLocalDeploymentConfig, scanContractEvents, swapCoordinatorStated, primeRegisteredClauseSpecs, publishSealingKeys, clearStorageKeepingSealingKeys, localPublicClient, isRegisteredMember, setChainBalance, resolveIpfsURI, fillPosCheckout } from './devnet-helpers';
import { ITEM_PRICE, SMOKE_TRADE_TIMEOUT, expectSmokeWalletsFunded, openSmokeContext, smokeParties } from './live-order-shared';
import { tokenBalance, tokenAllowance, sendAs, mintTestTokens, nextCommitted } from './devnet-steps';

// Clause keys are located by the names their specs carry (`keyOf`), over
// the specs the chain registered — primed once per file.
test.beforeAll(async () => {
    await primeRegisteredClauseSpecs();
});

const WETH9_ABI = parseAbi(['function deposit() payable', 'function WETH9() view returns (address)']);

test.describe('SWAP-FUNDED ORDER — the on-ramp through the real venue, traded through the real UI', () => {
    test.setTimeout(SMOKE_TRADE_TIMEOUT);

    test('buyer holds none of the denomination → funds the bond from another accepted token → the coordinator swaps and commits', async ({}, testInfo) => {
        const config = readLocalDeploymentConfig();
        const core = config.figaroCore as Hex;
        const currency = config.tokenAddress as Hex;                       // the process denomination (Sepolia: USDC)
        const coordinator = config.witnessSwapAndCommitCoordinator as Hex;
        const membersRegistry = config.membersRegistry as Hex;
        if (!core || !currency || !coordinator || !membersRegistry) {
            throw new Error(`deployment record incomplete for ${E2E_CHAIN}: core=${core} token=${currency} coordinator=${coordinator}`);
        }
        const { seller, buyer } = smokeParties();
        const publicClient = localPublicClient();
        // The router and Permit2 the coordinator states: no record names them.
        const { router, permit2 } = await swapCoordinatorStated(publicClient);

        // The funding token: on a public chain the venue's own wrapped ETH
        // (read from SwapRouter02 — a fact of the router, not a constant);
        // on the devnet the second mock token.
        const fundingToken: Hex = E2E_CHAIN === 'sepolia'
            ? await publicClient.readContract({ address: router, abi: WETH9_ABI, functionName: 'WETH9' })
            : (config.permitTokenAddress as Hex);
        const [decimals, symbol, fundingSymbol] = await Promise.all([
            publicClient.readContract({ address: currency, abi: ERC20_ABI, functionName: 'decimals' }) as Promise<number>,
            publicClient.readContract({ address: currency, abi: ERC20_ABI, functionName: 'symbol' }) as Promise<string>,
            publicClient.readContract({ address: fundingToken, abi: ERC20_ABI, functionName: 'symbol' }) as Promise<string>,
        ]);
        const price = parseUnits(ITEM_PRICE, decimals);
        const { buyerBond, sellerBond } = calculateBonds(price, price);

        // ── Preflight: the seller the smoke registered ──
        expect(await isRegisteredMember(seller.address), `the smoke seller ${seller.address} must be registered — run live-order.sepolia.spec.ts first on this chain`).toBe(true);
        const latestProfile = async () => {
            const [reg, upd] = await Promise.all([
                scanContractEvents(publicClient, { address: membersRegistry, abi: MEMBERS_REGISTRY_ABI, eventName: 'MemberRegistered', args: { member: seller.address } }),
                scanContractEvents(publicClient, { address: membersRegistry, abi: MEMBERS_REGISTRY_ABI, eventName: 'MemberProfileUpdated', args: { member: seller.address } }),
            ]);
            const all = [...reg, ...upd].sort((a, b) => Number(a.blockNumber - b.blockNumber));
            const uri = String((all[all.length - 1]?.args as { metadataURI?: string })?.metadataURI ?? '');
            const doc = uri.startsWith('ipfs://')
                ? await fetch(resolveIpfsURI(uri)).then((r) => (r.ok ? r.json() : null)).catch(() => null) as { acceptedTokens?: Array<{ address: string }> } | null
                : null;
            return { uri, doc, updates: upd.length };
        };

        // ── Scenario set-up (NOT the action under test) ──
        // Devnet self-funds ETH; Sepolia wallets are the maintainer's, preflighted below.
        if (E2E_CHAIN === 'devnet') {
            await setChainBalance(seller.address, parseUnits('1', 18));
            await setChainBalance(buyer.address, parseUnits('1', 18));
        }
        // The buyer must hold NONE of the denomination worth a bond, or the
        // on-ramp is never offered: move it to the seller (real tokens, real
        // moves — on Sepolia the seller simply ends up with more USDC).
        const buyerCurrency = await tokenBalance(currency, buyer.address);
        if (buyerCurrency >= buyerBond) {
            await sendAs(buyer, { address: currency, abi: TEST_TOKEN_ABI, functionName: 'transfer', args: [seller.address, buyerCurrency] });
        }
        // The buyer must hold the funding token: Sepolia wraps 0.0005 ETH (a
        // few USDC worth on the testnet pools); devnet mints the mock.
        const fundingFloor = E2E_CHAIN === 'sepolia' ? parseUnits('0.0005', 18) : parseUnits('10', 18);
        if (await tokenBalance(fundingToken, buyer.address) < fundingFloor) {
            if (E2E_CHAIN === 'sepolia') {
                await sendAs(buyer, { address: fundingToken, abi: WETH9_ABI, functionName: 'deposit' }, fundingFloor);
            } else {
                await mintTestTokens([buyer.address], fundingFloor, fundingToken);
            }
        }
        // The seller must hold their own bond in the denomination (direct leg).
        await expectSmokeWalletsFunded('fund the wallets first', [
            { party: 'seller', who: seller.address, needs: parseUnits('0.005', 18), purpose: 'for gas' },
            { party: 'buyer', who: buyer.address, needs: parseUnits('0.003', 18), purpose: 'for gas' },
            { party: 'seller', who: seller.address, needs: sellerBond, token: { address: currency, decimals, symbol } },
            { party: 'buyer', who: buyer.address, needs: fundingFloor, token: { address: fundingToken, decimals: 18, symbol: fundingSymbol } },
        ]);
        testInfo.annotations.push({ type: 'wallets', description: `seller=${seller.address} buyer=${buyer.address} denomination=${symbol} funding=${fundingSymbol} chain=${E2E_CHAIN}` });

        // ── Browser: the injected wallet + the local-key signer bridge ──
        const { ctx, page, switchTo } = await openSmokeContext(testInfo, { seller, buyer }, buyer.address);
        try {
            await clearStorageKeepingSealingKeys(page);

            // ═══ 0. SELLER — accept the funding token (idempotent) ═══════════
            const before = await latestProfile();
            const accepts = (before.doc?.acceptedTokens ?? []).some((t) => t.address.toLowerCase() === fundingToken.toLowerCase());
            // The profile edit runs only when the seller does not accept the
            // token yet; the served profile is checked on every run.
            const addFundingToken = async () => {
                await switchTo(seller.address, '/members/edit/identity?e2e=devnet');
                await expect(page.locator('#profile-name')).not.toHaveValue('', { timeout: 120_000 });
                await page.getByRole('button', { name: '+ Add token' }).click();
                await page.locator('input[placeholder="0x… token address"]').last().fill(fundingToken);
                await expect(page.getByText(fundingSymbol, { exact: false }).last(), 'the funding token symbol resolved from chain').toBeVisible({ timeout: 60_000 });
                await page.getByRole('button', { name: 'Save changes' }).click();
                await expect.poll(async () => (await latestProfile()).updates, { timeout: 300_000, intervals: [5_000], message: 'MemberProfileUpdated lands' }).toBe(before.updates + 1);
            };
            if (accepts) {
                testInfo.annotations.push({ type: 'seller-profile', description: `already accepts ${fundingSymbol} (idempotent rerun)` });
            } else {
                await addFundingToken();
            }
            await expect.poll(async () => {
                const { doc } = await latestProfile();
                return (doc?.acceptedTokens ?? []).some((t) => t.address.toLowerCase() === fundingToken.toLowerCase());
            }, { timeout: 300_000, intervals: [5_000], message: 'the served profile lists the funding token' }).toBe(true);

            // ═══ 1. BUYER — checkout with the on-ramp ═════════════════════════
            const buyerFundingBefore = await tokenBalance(fundingToken, buyer.address);
            const coreCurrencyBefore = await tokenBalance(currency, core);
            const queryCommitted = () => scanContractEvents(publicClient, { address: core, abi: CORE_ABI, eventName: 'OrderCommitted', args: { buyer: buyer.address } });
            const committedBefore = (await queryCommitted()).length;

            // Every order goes sealed to its recipient's published key: each wallet
            // this run sends an order to publishes one first, in this context.
            await publishSealingKeys(page, [seller.address], { onlyWhenUnpublished: true });
            await switchTo(buyer.address, `/s/view?seller=${seller.address}&e2e=devnet`);
            await page.getByTestId('member-detail-view').waitFor({ timeout: 120_000 });
            const addBtn = page.locator('[data-testid^="btn-add-"]').first();
            await addBtn.waitFor({ state: 'visible', timeout: 60_000 });
            await addBtn.click();
            await page.getByTestId('btn-review-order').click();
            await page.getByTestId('checkout-view').waitFor({ timeout: 60_000 });
            // The pos assembly's buyer-authored fields, as the smoke fills them
            // (the fields are the clauses' declared inputs, rendered from the spec).
            await fillPosCheckout(page, 'consume-onsite');
            // The on-ramp: the seller accepts the funding token, the buyer lacks
            // the denomination — the panel offers it. Pick it, authorize Permit2.
            const option = page.getByTestId(`funding-token-option-${fundingToken.toLowerCase()}`);
            await option.waitFor({ state: 'visible', timeout: 120_000 });
            await option.click();
            // Permit2 authorization for the funding token — decided from CHAIN
            // state, not from whether the button happens to be rendered yet (it
            // stays hidden while the allowance is still being read).
            const allowance = () => tokenAllowance(fundingToken, buyer.address, permit2);
            const authorizeFunding = async () => {
                const authorize = page.getByTestId('funding-authorize');
                await authorize.waitFor({ state: 'visible', timeout: 120_000 });
                await authorize.click();
                await expect.poll(allowance, { timeout: 300_000, intervals: [3_000], message: 'the Permit2 allowance for the funding token lands' }).toBeGreaterThanOrEqual(buyerFundingBefore);
                await authorize.waitFor({ state: 'hidden', timeout: 120_000 });
            };
            if (await allowance() < buyerFundingBefore) await authorizeFunding();
            expect(await allowance(), 'the Permit2 allowance covers the funding').toBeGreaterThanOrEqual(buyerFundingBefore);
            const place = page.getByTestId('btn-place-order');
            await expect(place).toHaveText(/Place order/, { timeout: 60_000 });
            await place.click();
            await page.getByTestId('agreement-preview-modal').waitFor({ state: 'visible', timeout: 120_000 });
            await expect(page.getByTestId('preview-swap'), 'the swap-funded bond is surfaced in the confirm').toBeVisible();
            const shownCap = (await page.getByTestId('preview-swap-max-input').textContent())?.trim() ?? '';
            expect(shownCap, 'the signed cap is shown').not.toBe('');
            testInfo.annotations.push({ type: 'swap-cap', description: `maxInput shown: ${shownCap}` });
            await page.getByTestId('preview-confirm').click();
            await page.getByTestId('buyer-share-panel').waitFor({ timeout: 300_000 });
            await page.getByTestId('send-commitment-sealed').click();
            await expect(page.getByTestId('commitment-send-status')).toBeVisible({ timeout: 120_000 });

            // ═══ 2. SELLER — accept: the coordinator swaps + commits ══════════
            await switchTo(seller.address, '/orders?e2e=devnet');
            await page.getByTestId('orders-list').waitFor({ timeout: 60_000 });
            await page.getByTestId('order-your-turn-card').first().waitFor({ state: 'visible', timeout: 300_000 });
            await page.getByTestId('btn-accept-order').first().click();
            await page.getByTestId('agreement-preview-modal').waitFor({ state: 'visible', timeout: 120_000 });
            await page.getByTestId('preview-confirm').click();

            // ── Chain facts ──
            const event = await nextCommitted(queryCommitted, committedBefore, 'OrderCommitted lands on-chain', { timeout: 600_000, intervals: [5_000] });
            const receipt = await publicClient.getTransactionReceipt({ hash: event.transactionHash });
            expect(receipt.status).toBe('success');
            // The site sends every commit with its order fee, in one Multicall3
            // bundle, on every chain; the call inside it that commits is the coordinator's.
            expect(await committedThrough(publicClient, event.transactionHash), 'the commit went through the coordinator (swapAndCommit), not straight to FigaroCore').toBe(coordinator.toLowerCase());
            expect(event.args.payment).toBe(price);
            const [buyerFundingAfter, coreCurrencyAfter, coordCurrency, coordFunding] = await Promise.all([
                tokenBalance(fundingToken, buyer.address), tokenBalance(currency, core), tokenBalance(currency, coordinator), tokenBalance(fundingToken, coordinator),
            ]);
            const spent = buyerFundingBefore - buyerFundingAfter;
            // The swap's input, read from the receipt's transfers by the SDK's
            // funding-leg reader: what the coordinator pulled less what it returned.
            const legs = readFundingLegs(receipt.logs, { buyer: buyer.address, seller: seller.address, token: currency }, coordinator);
            expect(legs, 'one funding leg in the commit transaction').toHaveLength(1);
            expect(legs[0].payload.party.toLowerCase(), 'the leg funded the buyer').toBe(buyer.address.toLowerCase());
            expect(legs[0].payload.tokenIn.toLowerCase(), `the leg's input is ${fundingSymbol}`).toBe(fundingToken.toLowerCase());
            expect(spent, `the buyer paid exactly the swap's input in ${fundingSymbol}`).toBe(legs[0].payload.amountIn);
            expect(spent > 0n, `the buyer paid for the bond in ${fundingSymbol}`).toBe(true);
            expect(coreCurrencyAfter - coreCurrencyBefore, 'FigaroCore holds both bonds in the denomination').toBe(buyerBond + sellerBond);
            expect(coordCurrency, 'the coordinator retains no denomination').toBe(0n);
            expect(coordFunding, 'the coordinator retains no funding token').toBe(0n);
            testInfo.annotations.push({ type: 'chain', description: `commit ${event.transactionHash} via coordinator; buyer spent ${formatUnits(spent, 18)} ${fundingSymbol} for a ${formatUnits(buyerBond, decimals)} ${symbol} bond` });
        } finally {
            await ctx.close();
        }
    });
});
