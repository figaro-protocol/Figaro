/**
 * live-order.sepolia.spec.ts — the transactional smoke of a PUBLIC deployment,
 * driven through the real UI.
 *
 * One trade, end to end, exactly as a stranger would do it on the live site:
 *   1. a member registers through the onboarding WIZARD (identity, one
 *      catalog item priced in the denomination, binds the `pos`
 *      reference assembly, publishes — the app pins profile + catalog,
 *      MembersRegistry.register lands with the stake);
 *   2. `/discover` lists the seller (the buyer's surface);
 *   3. the buyer orders the item on `/s/view` → checkout → signs → relays;
 *   4. the seller accepts on `/orders` (counter-sign + broadcast = the commit);
 *   5. the buyer resolves on `/orders/view` (buyer dominance);
 *   6. `/audit/view` renders the record.
 * Every step is asserted OUT-OF-BAND from the chain (MemberRegistered,
 * OrderCommitted, exact ERC-20 bond/payment deltas, ProcessResolved, the
 * resolved order's provenance leaf decoded to its registered agreement and
 * assembly, each bound on its registry) — never from the screen that claims
 * to have written it.
 *
 * TWO NETWORKS, ONE SPEC (`E2E_CHAIN`, tests/e2e/devnet-helpers.ts):
 *   - devnet (default): the REHEARSAL — throwaway keys the node does not
 *     hold (so the local-key signer bridge is exercised, exactly as on a
 *     public chain), self-funded with anvil cheatcodes + the mock token.
 *   - sepolia: the public rehearsal — SMOKE_SELLER_KEY / SMOKE_BUYER_KEY
 *     must be FUNDED beforehand (ETH for gas + the registration stake, the
 *     denomination for payment and bonds); the preflight names exactly
 *     what is missing and fails there, spending nothing.
 *
 * MAINTAINER-MANUAL (Playwright project `sepolia`): costs real testnet funds
 * and takes minutes of chain confirmations; never part of a suite run.
 */

import { expect, test } from '@playwright/test';
import { formatUnits, parseUnits, type Hex } from 'viem';
import {
    PROCESS_DESIGN_KIND, agreementLeaves, anchorAgreement, calculateBonds, computeProvenanceLeaf, decodeProvenanceContent, deriveProcessDesignSlug, MEMBERS_REGISTRY_ABI,
    provenanceLeafBytes,
} from '@figaro-protocol/sdk';
import { CORE_ABI, ERC20_ABI } from '@/lib/core/contracts';
import {
    E2E_CHAIN, assertPinnedInIpfs, readAgreementBinding, readLocalDeploymentConfig, referenceAssemblySlug, referenceProcessDesignHash, isBindingOf, resolveIpfsURI, scanContractEvents,
    primeRegisteredClauseSpecs, witnessedAgreementLocator, publishSealingKeys, clearStorageKeepingSealingKeys, localPublicClient, isRegisteredMember, readKeyBinding, setChainBalance,
    latestMemberProfileURI, DELIVERY_DEVICE, fillPosCheckout,
} from './devnet-helpers';
import { ITEM_PRICE, SMOKE_TRADE_TIMEOUT, expectSmokeWalletsFunded, openSmokeContext, smokeParties } from './live-order-shared';
import { tokenBalance, mintTestTokens, nextCommitted } from './devnet-steps';

// Clause keys are located by the names their specs carry (`keyOf`), over
// the specs the chain registered — primed once per file.
test.beforeAll(async () => {
    await primeRegisteredClauseSpecs();
});

test.describe('LIVE ORDER — a public deployment traded through the real UI', () => {
    test.setTimeout(SMOKE_TRADE_TIMEOUT);

    test('member registers via the wizard → buyer orders → seller accepts → buyer resolves → audit', async ({}, testInfo) => {
        const config = readLocalDeploymentConfig();
        const core = config.figaroCore as Hex;
        const token = config.tokenAddress as Hex;
        const membersRegistry = config.membersRegistry as Hex;
        if (!core || !token || !membersRegistry) {
            throw new Error(`deployment record incomplete for ${E2E_CHAIN}: core=${core} token=${token} members=${membersRegistry}`);
        }
        const { seller, buyer } = smokeParties();
        const publicClient = localPublicClient();
        const decimals = Number(await publicClient.readContract({ address: token, abi: ERC20_ABI, functionName: 'decimals' }));
        const symbol = String(await publicClient.readContract({ address: token, abi: ERC20_ABI, functionName: 'symbol' }));
        const balanceOf = (who: Hex) => tokenBalance(token, who);
        const price = parseUnits(ITEM_PRICE, decimals);
        const { buyerBond, sellerBond } = calculateBonds(price, price);
        const stake = await publicClient.readContract({ address: membersRegistry, abi: MEMBERS_REGISTRY_ABI, functionName: 'registrationDeposit' }) as bigint;
        const alreadyRegistered = await isRegisteredMember(seller.address);

        // ── Funding: devnet self-funds; Sepolia PREFLIGHTS and names the gaps ──
        const need = {
            sellerEth: (alreadyRegistered ? 0n : stake) + parseUnits('0.01', 18),
            buyerEth: parseUnits('0.01', 18),
            sellerToken: sellerBond,
            buyerToken: price + buyerBond,
        };
        if (E2E_CHAIN === 'devnet') {
            await setChainBalance(seller.address, parseUnits('1', 18));
            await setChainBalance(buyer.address, parseUnits('1', 18));
            await mintTestTokens([seller.address], need.sellerToken * 10n, token);
            await mintTestTokens([buyer.address], need.buyerToken * 10n, token);
        }
        const denomination = { address: token, decimals, symbol };
        await expectSmokeWalletsFunded('fund the smoke wallets first', [
            { party: 'seller', who: seller.address, needs: need.sellerEth },
            { party: 'buyer', who: buyer.address, needs: need.buyerEth },
            { party: 'seller', who: seller.address, needs: need.sellerToken, token: denomination },
            { party: 'buyer', who: buyer.address, needs: need.buyerToken, token: denomination },
        ]);
        testInfo.annotations.push({ type: 'wallets', description: `seller=${seller.address} buyer=${buyer.address} token=${token} (${symbol}, ${decimals} dp) chain=${E2E_CHAIN}` });

        // ── Browser: the injected wallet + the local-key signer bridge ──
        const { ctx, page, switchTo } = await openSmokeContext(testInfo, { seller, buyer }, buyer.address);
        try {
            await clearStorageKeepingSealingKeys(page);

            // ═══ 1. MEMBER — the wizard ═══════════════════════════════════════
            const posSlug = referenceAssemblySlug('pos.json');
            const posHash = referenceProcessDesignHash('pos.json');
            const sellerName = `Smoke counter ${seller.address.slice(2, 8)}`;
            // Idempotent on a persisted network: a rerun must NOT walk the
            // wizard again — every publish mints a fresh catalog item id, so
            // "the same" profile re-pins under a new CID and the pointer moves
            // to content the public gateway has not propagated yet (the member
            // vanishes from /discover until it does). Skip when the chain
            // already shows this seller registered AND its served profile
            // binds `pos`.
            let alreadyBound = false;
            if (alreadyRegistered) {
                const uri = (await latestMemberProfileURI(seller.address)) ?? '';
                const doc = uri.startsWith('ipfs://')
                    ? await fetch(resolveIpfsURI(uri)).then((r) => (r.ok ? r.json() : null)).catch(() => null) as { name?: string; processBindings?: Array<{ processDesignHash?: string }> } | null
                    : null;
                alreadyBound = !!doc && doc.name === sellerName && (doc.processBindings ?? []).some((b) => isBindingOf(b, posHash));
            }
            // The onboarding wizard runs only when the seller is not yet bound;
            // the chain facts after it are asserted on every run.
            const runWizard = async () => {
            await switchTo(seller.address, '/members/identity?e2e=devnet');
            await expect(page.locator('#profile-name')).toBeVisible({ timeout: 60_000 });
            await page.locator('#profile-name').fill(sellerName);
            await page.locator('#profile-specialty').fill('point-of-sale smoke');
            await page.locator('#profile-geohash').fill(DELIVERY_DEVICE.destination);
            // Accepted token: the denomination — via the picker where the
            // chain offers one (devnet mock), else the manual address row.
            const picker = page.getByRole('button', { name: new RegExp(`\\+ ${symbol}$`) });
            // optional-ui: the picker renders only where the chain offers the token; the else branch is the manual row
            if (await picker.isVisible().catch(() => false)) {
                await picker.click();
            } else {
                await page.locator('input[placeholder="0x… token address"]').first().fill(token);
                // The row's radio renders once the token symbol resolves from chain.
                await page.locator('input[name="defaultTokenAddress"]').first().waitFor({ state: 'visible', timeout: 60_000 });
            }
            await page.locator('input[name="defaultTokenAddress"]').first().check();
            await page.getByRole('button', { name: /^Next/ }).click();
            await expect(page).toHaveURL(/\/members\/processes/);
            const rows = page.locator('[data-testid^="seller-assembly-row-"]');
            await rows.first().waitFor({ state: 'visible', timeout: 120_000 });
            const checked = page.locator('[data-testid^="seller-assembly-row-"] input[type="checkbox"]:checked');
            while (await checked.count() > 0) await checked.first().uncheck();
            const posRow = page.getByTestId(`seller-assembly-row-${posSlug}`);
            await posRow.waitFor({ state: 'visible', timeout: 120_000 });
            await posRow.locator('input[type="checkbox"]').first().check();
            const offer = page.locator(`[data-testid^="disclosure-${posSlug}-"][data-testid$="-seller-offer"]`).first();
            await offer.waitFor({ state: 'visible', timeout: 60_000 });
            if (!(await offer.isChecked())) await offer.check();
            await page.getByRole('button', { name: /^Next/ }).click();
            await expect(page).toHaveURL(/\/members\/buyer/);
            await page.getByRole('button', { name: /^Next/ }).click();
            await expect(page).toHaveURL(/\/members\/catalog/);
            await page.locator('[id^="item-"][id$="-name"]').first().fill('Smoke espresso');
            await page.locator('[id^="item-"][id$="-price"]').first().fill(ITEM_PRICE);
            await page.getByRole('button', { name: /^Next/ }).click();
            await expect(page).toHaveURL(/\/members\/agents/);
            await page.getByRole('button', { name: /^Next/ }).click();
            await expect(page).toHaveURL(/\/members\/endpoints/);
            await page.getByRole('button', { name: /^Next/ }).click();
            await page.waitForURL(/\/members\/review/, { timeout: 60_000 });
            await expect(page.getByText(sellerName)).toBeVisible();
            await page.getByTestId('review-confirm-publish').click();
            await expect(page.getByRole('heading', { name: /Registered\.|Profile updated/i })).toBeVisible({ timeout: 300_000 });
            };
            if (alreadyBound) {
                testInfo.annotations.push({ type: 'wizard', description: 'skipped — member already registered and bound to pos (idempotent rerun)' });
            } else {
                await runWizard();
            }
            // Chain fact: registered, stake held, profile URI on the registry.
            expect(await isRegisteredMember(seller.address), 'MembersRegistry.registered(seller)').toBe(true);
            // The profile the app pinned must be READABLE where the site reads
            // it (the public gateway) — on a public network that is minutes of
            // propagation after the pin; the out-of-band proof is the gateway
            // serving the URI the chain points at.
            const profileUri = (await latestMemberProfileURI(seller.address)) ?? '';
            expect(profileUri.startsWith('ipfs://'), 'the registry points at a pinned profile').toBe(true);
            await assertPinnedInIpfs(profileUri.slice('ipfs://'.length));
            // …and the catalog the profile points at (a second pinned
            // document — the seller page's item list reads it).
            const profileDoc = await (await fetch(resolveIpfsURI(profileUri))).json() as { catalogURI?: string };
            expect(String(profileDoc.catalogURI ?? '').startsWith('ipfs://'), 'the profile points at a pinned catalog').toBe(true);
            await assertPinnedInIpfs(String(profileDoc.catalogURI).slice('ipfs://'.length));

            // ═══ 2. DISCOVER — the buyer's surface lists the seller ═══════════
            // Poll with reloads: a profile read that 504'd before propagation
            // is not cached, so the next load picks it up.
            // Every order goes sealed to its recipient's published key: each wallet
            // this run sends an order to publishes one first, in this context.
            await publishSealingKeys(page, [seller.address], { onlyWhenUnpublished: true });
            await switchTo(buyer.address, '/discover?e2e=devnet');
            await expect.poll(async () => {
                // optional-ui: a read polled by expect.poll, which retries until true
                if (await page.getByText(sellerName).first().isVisible().catch(() => false)) return true;
                await page.reload({ waitUntil: 'domcontentloaded' });
                await page.waitForTimeout(10_000);
                return page.getByText(sellerName).first().isVisible().catch(() => false);
            }, { timeout: E2E_CHAIN === 'sepolia' ? 420_000 : 60_000, intervals: [1_000], message: 'the seller surfaces on /discover' }).toBe(true);

            // ═══ 3. BUYER — order → checkout → sign → relay ═══════════════════
            const committedBefore = (await scanContractEvents(publicClient, { address: core, abi: CORE_ABI, eventName: 'OrderCommitted', args: { buyer: buyer.address } })).length;
            const [buyerT0, sellerT0, coreT0] = await Promise.all([balanceOf(buyer.address), balanceOf(seller.address), balanceOf(core)]);
            await switchTo(buyer.address, `/s/view?seller=${seller.address}&e2e=devnet`);
            await page.getByTestId('member-detail-view').waitFor({ timeout: 120_000 });
            const addBtn = page.locator('[data-testid^="btn-add-"]').first();
            // The catalog may still be propagating on the gateway for the
            // browser's own read — reload until the item renders.
            await expect.poll(async () => {
                // optional-ui: a read polled by expect.poll, which retries until true
                if (await addBtn.isVisible().catch(() => false)) return true;
                await page.reload({ waitUntil: 'domcontentloaded' });
                await page.getByTestId('member-detail-view').waitFor({ timeout: 60_000 }).catch(() => {});
                await page.waitForTimeout(8_000);
                return addBtn.isVisible().catch(() => false);
            }, { timeout: E2E_CHAIN === 'sepolia' ? 300_000 : 60_000, intervals: [1_000], message: 'the catalog item renders on the seller page' }).toBe(true);
            await addBtn.click();
            await page.getByTestId('btn-review-order').click();
            await page.getByTestId('checkout-view').waitFor({ timeout: 60_000 });
            await fillPosCheckout(page, 'consume-onsite');
            const place = page.getByTestId('btn-place-order');
            await expect(place, 'buyer connected + order ready → "Place order"').toHaveText(/Place order/, { timeout: 60_000 });
            await place.click();
            await page.getByTestId('agreement-preview-modal').waitFor({ state: 'visible', timeout: 60_000 });
            await page.getByTestId('preview-confirm').click();
            await page.getByTestId('buyer-share-panel').waitFor({ timeout: 300_000 });
            await page.getByTestId('send-commitment-sealed').click();
            await expect(page.getByTestId('commitment-send-status')).toBeVisible({ timeout: 60_000 });

            // ═══ 4. SELLER — accept on /orders = counter-sign + commit ════════
            await switchTo(seller.address, '/orders?e2e=devnet');
            await page.getByTestId('orders-list').waitFor({ timeout: 60_000 });
            await page.getByTestId('order-your-turn-card').first().waitFor({ state: 'visible', timeout: 120_000 });
            await page.getByTestId('btn-accept-order').first().click();
            await page.getByTestId('agreement-preview-modal').waitFor({ state: 'visible', timeout: 120_000 });
            await page.getByTestId('preview-confirm').click();
            const queryCommitted = () => scanContractEvents(publicClient, { address: core, abi: CORE_ABI, eventName: 'OrderCommitted', args: { buyer: buyer.address } });
            const event = await nextCommitted(queryCommitted, committedBefore, 'OrderCommitted lands on-chain', { timeout: 600_000, intervals: [5_000] });
            const processId = event.args.processId!;
            expect(event.args.seller?.toLowerCase(), 'committed against the wizard seller').toBe(seller.address.toLowerCase());
            const receipt = await publicClient.getTransactionReceipt({ hash: event.transactionHash });
            expect(receipt.status).toBe('success');
            testInfo.annotations.push({ type: 'OrderCommitted', description: `process=${processId} order=${event.args.orderHash} payment=${event.args.payment} tx=${receipt.transactionHash} block=${receipt.blockNumber}` });
            const [buyerT1, sellerT1, coreT1] = await Promise.all([balanceOf(buyer.address), balanceOf(seller.address), balanceOf(core)]);
            const bonds = calculateBonds(event.args.runningTotal!, event.args.payment!);
            expect(buyerT0 - buyerT1, 'buyer locked exactly the buyer bond').toBe(bonds.buyerBond);
            expect(sellerT0 - sellerT1, 'seller locked exactly the seller bond').toBe(bonds.sellerBond);
            expect(coreT1 - coreT0, 'FigaroCore escrow holds both bonds').toBe(bonds.buyerBond + bonds.sellerBond);
            await expect(page.getByTestId(`order-status-${processId}`), 'the order shows In progress').toHaveText('In progress', { timeout: 60_000 });

            // ═══ 5. BUYER — resolve (buyer dominance) ═════════════════════════
            const resolvedBefore = (await scanContractEvents(publicClient, { address: core, abi: CORE_ABI, eventName: 'ProcessResolved', args: { buyer: buyer.address } })).length;
            await switchTo(buyer.address, `/orders/view?process=${processId}&e2e=devnet`);
            await page.getByTestId('order-timeline-view').waitFor({ timeout: 120_000 });
            const resolveBtn = page.getByTestId('capability-execute-resolve-process');
            await expect(resolveBtn, 'the buyer can resolve').toBeEnabled({ timeout: 120_000 });
            await resolveBtn.click();
            await expect.poll(async () => (await scanContractEvents(publicClient, { address: core, abi: CORE_ABI, eventName: 'ProcessResolved', args: { buyer: buyer.address } })).length, { timeout: 600_000, intervals: [5_000], message: 'ProcessResolved lands on-chain' }).toBe(resolvedBefore + 1);
            const [buyerT2, sellerT2, coreT2] = await Promise.all([balanceOf(buyer.address), balanceOf(seller.address), balanceOf(core)]);
            expect(buyerT0 - buyerT2, 'buyer net paid exactly the payment').toBe(event.args.payment!);
            expect(sellerT2 - sellerT0, 'seller net earned exactly the payment').toBe(event.args.payment!);
            expect(coreT2, 'escrow back to baseline').toBe(coreT0);

            // ═══ 5b. PROVENANCE — the resolved order names its registered
            //    agreement and its assembly, each bound on its registry ═══════
            // The committed agreement, fetched through the gateway at the URI
            // the buyer's app pinned it under and verified against the
            // commitment's checkoutHash; its provenance leaf is one of the
            // tree's leaves, and the leaf's bytes decode back to both keys.
            const checkoutHash = event.args.checkoutHash as Hex;
            const agreementUri = await witnessedAgreementLocator(page, checkoutHash, [buyer.address, seller.address]);
            expect(agreementUri, 'the committed agreement has a network (IPFS) locator').toMatch(/^ipfs:\/\//);
            const committedAgreement = anchorAgreement(await (await fetch(resolveIpfsURI(agreementUri!))).json(), checkoutHash);
            expect(committedAgreement, 'the pinned agreement hashes to the committed checkoutHash').not.toBeNull();
            const provenance = committedAgreement!.provenance;
            expect(provenance, 'the order names the assembly it instantiates').toBeTruthy();
            expect(agreementLeaves(committedAgreement!), 'the provenance leaf is a leaf of the committed tree')
                .toContain(computeProvenanceLeaf(provenance!.agreementHash, provenance!.processDesignHash));
            const decoded = decodeProvenanceContent(provenanceLeafBytes(provenance!.agreementHash, provenance!.processDesignHash));
            expect(decoded, 'the provenance leaf decodes to both keys').toEqual(provenance);
            expect(deriveProcessDesignSlug(decoded!.processDesignHash), 'the assembly is the bound pos reference').toBe(posSlug);
            expect(await readAgreementBinding(decoded!.agreementHash), 'the agreement hash is registered on the list of keys under the agreement kind').not.toBeNull();
            expect((await readKeyBinding(PROCESS_DESIGN_KIND, decoded!.processDesignHash)).registeredAt, 'the assembly root is registered on the list of keys under the process design kind').toBeGreaterThan(0n);

            // ═══ 6. AUDIT — the record renders ════════════════════════════════
            await page.goto(`/audit/view?process=${processId}&e2e=devnet`, { waitUntil: 'domcontentloaded' });
            await page.getByTestId('audit-page').waitFor({ timeout: 120_000 });
            await expect(page.getByTestId('financials-view'), 'the audit package renders').toBeVisible({ timeout: 120_000 });
            await expect(page.locator('[data-testid="document-lines-financial-statements-process"] tbody tr').first(), 'the on-chain events surface in the cash-flow log').toBeVisible({ timeout: 120_000 });
            testInfo.annotations.push({ type: 'resolved', description: `process ${processId} resolved; buyer −${formatUnits(event.args.payment!, decimals)} ${symbol}, seller +${formatUnits(event.args.payment!, decimals)} ${symbol}` });
        } finally {
            await ctx.close();
        }
    });
});
