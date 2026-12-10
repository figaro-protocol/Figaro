/**
 * batch-process.devnet.spec.ts — a process of two orders on the batch path,
 * every party's act through the app's UI, then the count of its use and the
 * designer's claim.
 *
 *   relay    → the relay this tree built (`startRelay`), proving under the
 *              mock prover the devnet verifier accepts
 *   design   → a designer publishes a two-order process design, a per-run
 *              probe clause on each order, through the canvas
 *              (`publishProbeAssembly(page, { orders: 2 })`)
 *   bind     → the lead seller binds it with both paths and designates the
 *              co-seller for the sub-order; the co-seller binds it too; both
 *              profiles name the relay (written beside the page, as
 *              `relay-transport` does)
 *   checkout → the buyer picks the batch path and signs both orders
 *   accept   → the lead seller accepts the root order, then the co-seller
 *              the sub-order, each on its own /orders page
 *   attest   → the lead seller advances the probe ladder on its order, and
 *              the BUYER advances its own ladder, each on the order page
 *   seasoning→ the spec moves the chain's clock past the counter's seasoning
 *              time, so the design and both sellers' stakes have stood it
 *   resolve  → the buyer resolves on the order page; the page then sends the
 *              process's usage claims to the same relay
 *   read     → the order page after the batch that resolves the process
 *   count    → the counter's gates, read out of band (`usageGates`), decide
 *              the expected set: `UsageRecorded` names exactly those sellers,
 *              `tallyOf` rises by that many, and the verifier emits no
 *              `BatchAccrualSkipped`
 *   claim    → past the period's end, the designer claims on /rewards; the
 *              minted florins equal the share the release rule gives
 *              (`expectedClaimShare`)
 *
 * Every chain fact is read OUT OF BAND from the verifier's events, the
 * counter, the minter and the token, never from the screen. Fails when no
 * relay binary is built. In the Playwright `devnet-relay` project.
 */
import { test, expect, gotoAsWallet } from './devnet-multi-test';
import { createWalletClient, formatUnits, http, keccak256, parseAbi, stringToHex, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import {
    LOCAL_ANVIL,
    RPC_URL,
    advanceChainClock,
    confirmAgreementPreviews,
    countedSellers,
    discoverAnchoredAssemblies,
    expectedClaimShare,
    fundDevnetWallets,
    localPublicClient,
    pinJSONToIPFS,
    readLocalDeploymentConfig,
    seedRegisteredMember,
    usageGates,
    waitForConnected,
    publishSealingKeys,
} from './devnet-helpers';
import { attachLocalSigner } from './local-signer';
import { publishProbeAssembly } from './probeAssembly';
import { requireRelayBinary, startRelay } from './relayProcess';
import { BATCH_VERIFIER_ABI, ERC20_ABI, RPGF_MINTER_ABI, USAGE_COUNTER_ABI, calculateBonds } from '@figaro-protocol/sdk';

const RELAY_PORT = 3013;
const MINT_ABI = parseAbi(['function mint(address to, uint256 amount) external']);

// Keys derived from this spec's name and the role: no anvil index, and the
// same wallets on every run.
const keyFor = (role: string) => keccak256(stringToHex(`batch-process.devnet.spec.ts:${role}`));
const DESIGNER_KEY = keyFor('designer');
const LEAD_KEY = keyFor('lead-seller');
const CO_SELLER_KEY = keyFor('co-seller');
const BUYER_KEY = keyFor('buyer');
const RELAY_SIGNER_KEY = keyFor('relay');

test.describe('BATCH PROCESS — two orders on the batch path through the UI, counted and claimed (devnet)', () => {
    test.setTimeout(1_200_000);

    test('two sellers commit, the seller and the buyer attest, the buyer resolves, each seller the gates admit is counted, and the designer claims its share', async ({ page, baseURL }) => {
        requireRelayBinary();
        page.on('dialog', (dialog) => { void dialog.accept().catch(() => {}); });

        const config = readLocalDeploymentConfig();
        const verifier = config.batchVerifier as Hex;
        const token = config.tokenAddress as Hex;
        const counter = config.usageCounter as Hex;
        const minter = config.rpgfMinter as Hex;
        const florin = config.florinToken as Hex;
        expect(verifier && counter && minter && florin, 'full deployment record (run ./scripts/deploy-local.sh)').toBeTruthy();
        const publicClient = localPublicClient();

        const designer = privateKeyToAccount(DESIGNER_KEY);
        const lead = privateKeyToAccount(LEAD_KEY);
        const coSeller = privateKeyToAccount(CO_SELLER_KEY);
        const buyer = privateKeyToAccount(BUYER_KEY);
        const relaySigner = privateKeyToAccount(RELAY_SIGNER_KEY);
        await fundDevnetWallets([designer.address, lead.address, coSeller.address, buyer.address, relaySigner.address]);
        await attachLocalSigner(page.context(), {
            accounts: [designer, lead, coSeller, buyer], chain: LOCAL_ANVIL, rpcUrl: RPC_URL, defaultAccount: designer.address,
        });

        const balanceOf = (who: Hex) => publicClient.readContract({ address: token, abi: ERC20_ABI, functionName: 'balanceOf', args: [who] }) as Promise<bigint>;
        const decimals = await publicClient.readContract({ address: token, abi: ERC20_ABI, functionName: 'decimals' }) as number;
        // Each seller's one catalog item is priced at 1 token: the root order
        // carries 1, the sub-order 1, and the running totals are 1 and 2.
        const payment = 10n ** BigInt(decimals);
        const rootBonds = calculateBonds(payment, payment);
        const subBonds = calculateBonds(2n * payment, payment);
        const funder = createWalletClient({ account: relaySigner, chain: LOCAL_ANVIL, transport: http(RPC_URL) });
        for (const who of [buyer.address, lead.address, coSeller.address]) {
            await publicClient.waitForTransactionReceipt({
                hash: await funder.writeContract({ address: token, abi: MINT_ABI, functionName: 'mint', args: [who, subBonds.sellerBond * 4n] }),
            });
        }

        expect(baseURL, 'the devnet project names the app\'s base URL').toBeTruthy();
        const appOrigin = new URL(baseURL!).origin;
        const relay = await startRelay({ port: RELAY_PORT, signerKey: RELAY_SIGNER_KEY, scratchPrefix: 'figaro-batch-process-', browserOrigins: [appOrigin] });
        try {
            // ── DESIGN: a two-order process design, through the canvas. ──
            await gotoAsWallet(page, designer.address, '/?e2e=devnet');
            const { slug, clauseKey: probeClauseKey } = await publishProbeAssembly(page, { orders: 2 });
            const anchored = (await discoverAnchoredAssemblies()).find((a) => a.slug === slug);
            expect(anchored, 'the published process design hydrates from chain → IPFS').toBeTruthy();
            expect(anchored!.agreements, 'the design has two orders').toHaveLength(2);
            const design = anchored!.processDesignHash as Hex;

            // ── BIND: the lead designates the co-seller for the sub-order; both
            //    accept both paths and name the relay. The designer holds a live
            //    member stake, which a claim needs. ──
            const catalogOf = async (who: Hex, id: string) => (await pinJSONToIPFS({
                subjectAddress: who, version: '1.0.0', unitSystem: 'metric' as const,
                items: [{ id, name: 'Batch item', description: 'Sold on the batch path', price: '1', category: 'digital', available: true }],
            })).uri;
            const bindingOf = (who: Hex, coSellers: Hex[]) => ({
                bindingId: `batch-process-${slug}`,
                subjectAddress: who,
                processDesignHash: design,
                coSellerBindings: coSellers.length === 0 ? [] : [{ clauseKey: probeClauseKey, addresses: coSellers }],
                paths: ['direct', 'batch'] as ('direct' | 'batch')[],
            });
            for (const [key, who, name, coSellers] of [
                [LEAD_KEY, lead.address, 'Batch process lead', [coSeller.address]],
                [CO_SELLER_KEY, coSeller.address, 'Batch process co-seller', []],
            ] as const) {
                await seedRegisteredMember({
                    walletKey: key,
                    profile: {
                        name,
                        description: 'Seeded by batch-process.devnet.spec.ts',
                        catalogURI: await catalogOf(who, `batch-process-${name.split(' ').pop()}`),
                        acceptedTokens: [{ address: token, symbol: 'MOCK', chainId: LOCAL_ANVIL.id }],
                        defaultTokenAddress: token,
                        processBindings: [bindingOf(who, [...coSellers])],
                        services: { relay: relay.url },
                    },
                });
            }
            await seedRegisteredMember({ walletKey: DESIGNER_KEY, profile: { name: 'Batch process designer' } });

            const before = new Map<string, bigint>();
            for (const who of [buyer.address, lead.address, coSeller.address, verifier]) before.set(who, await balanceOf(who));
            const committed = () => publicClient.getContractEvents({
                address: verifier, abi: BATCH_VERIFIER_ABI, eventName: 'OrderCommitted', args: { buyer: buyer.address }, fromBlock: 0n,
            });
            const committedBefore = (await committed()).length;

            // Every order goes sealed to its recipient's published key: each wallet
            // this run sends an order to publishes one first, in this context.
            await publishSealingKeys(page, [lead.address, coSeller.address]);
            // ── CHECKOUT: the batch path, two orders signed. ──
            await gotoAsWallet(page, buyer.address, `/s/view?seller=${lead.address}&e2e=devnet`);
            await page.getByTestId('member-detail-view').waitFor({ timeout: 30000 });
            await waitForConnected(page);
            const addBtn = page.locator('[data-testid^="btn-add-"]').first();
            await addBtn.waitFor({ state: 'visible', timeout: 20000 });
            await addBtn.click();
            await page.getByTestId('btn-review-order').click();
            await page.getByTestId('checkout-view').waitFor({ timeout: 20000 });
            const batchOption = page.getByTestId('checkout-path-option-batch');
            await expect(batchOption, 'the batch path is offered: both sellers accept it and the relay passes the check').toBeEnabled({ timeout: 60000 });
            await batchOption.check();
            await expect(page.getByTestId('checkout-path-batch'), 'the orders are signed for the verifier').toContainText(verifier, { ignoreCase: true });
            const probeFields = page.locator(`[data-testid^="checkout-field-"][data-testid$="-${probeClauseKey}-probeStage-probe-opened"]`);
            await expect(probeFields, 'each order asks for its probe stage').toHaveCount(2, { timeout: 30000 });
            for (const field of await probeFields.all()) await field.check();
            const place = page.getByTestId('btn-place-order');
            await expect(place).toHaveText(/Place order/, { timeout: 20000 });
            await expect(place).toBeEnabled({ timeout: 60000 });
            await place.click();
            await confirmAgreementPreviews(page, 2);
            await page.getByTestId('send-commitment-sealed').click();
            await expect(page.getByTestId('commitment-send-status')).toBeVisible({ timeout: 30000 });

            // ── ACCEPT: the root first, then the sub-order. ──
            const acceptOn = async (seller: Hex, expected: number) => {
                await gotoAsWallet(page, seller, '/orders?e2e=devnet');
                await page.getByTestId('orders-list').waitFor({ timeout: 30000 });
                await waitForConnected(page);
                await page.getByTestId('order-your-turn-card').first().waitFor({ state: 'visible', timeout: 60000 });
                const accept = page.getByTestId('btn-accept-order').first();
                await expect(accept).toBeEnabled({ timeout: 60000 });
                await accept.click();
                await page.getByTestId('agreement-preview-modal').waitFor({ state: 'visible', timeout: 30000 });
                await page.getByTestId('preview-confirm').click();
                await expect.poll(async () => (await committed()).length, {
                    timeout: 180_000, message: `the relay lands the batch that commits ${seller}'s order`,
                }).toBe(committedBefore + expected);
            };
            await acceptOn(lead.address, 1);
            await acceptOn(coSeller.address, 2);
            const orders = (await committed()).slice(committedBefore);
            expect(orders.map((e) => e.args.seller!.toLowerCase()), 'the root is the lead\'s, the sub-order the co-seller\'s')
                .toEqual([lead.address.toLowerCase(), coSeller.address.toLowerCase()]);
            expect(orders.map((e) => [e.args.payment, e.args.runningTotal]), 'payments and running totals as signed')
                .toEqual([[payment, payment], [payment, 2n * payment]]);
            const processId = orders[0].args.processId as Hex;
            expect(orders[1].args.processId, 'one process').toBe(processId);
            expect(await balanceOf(buyer.address), 'the verifier pulled both buyer bonds').toBe(before.get(buyer.address)! - rootBonds.buyerBond - subBonds.buyerBond);
            expect(await balanceOf(lead.address), 'the lead bonded twice the running total at its order').toBe(before.get(lead.address)! - rootBonds.sellerBond);
            expect(await balanceOf(coSeller.address), 'the co-seller bonded twice the running total at its order').toBe(before.get(coSeller.address)! - subBonds.sellerBond);
            expect(await balanceOf(verifier) - before.get(verifier)!, 'the verifier holds every bond')
                .toBe(rootBonds.buyerBond + rootBonds.sellerBond + subBonds.buyerBond + subBonds.sellerBond);

            // ── ATTEST: the lead seller, then the buyer, each on the order page. ──
            const attestations = () => publicClient.getContractEvents({
                address: verifier, abi: BATCH_VERIFIER_ABI, eventName: 'Attestation', args: { processId }, fromBlock: 0n,
            });
            const attestAs = async (who: Hex, label: string) => {
                const count = (await attestations()).length;
                await gotoAsWallet(page, who, `/orders/view?process=${processId}&e2e=devnet`);
                await page.getByTestId('order-timeline-view').waitFor({ timeout: 60000 });
                await waitForConnected(page);
                const ladder = page.locator(`[data-testid="capability-execute-submit-clause-attestation"][data-clause-key="${probeClauseKey}"]`).first();
                await expect(ladder, `${label} is offered its ladder step on the batch path`).toBeEnabled({ timeout: 60000 });
                await ladder.click();
                await expect.poll(async () => (await attestations()).length, {
                    timeout: 180_000, message: `the relay lands the batch that carries ${label}'s attestation`,
                }).toBe(count + 1);
            };
            await attestAs(lead.address, 'the lead seller');
            await attestAs(buyer.address, 'the buyer');
            const filed = await attestations();
            expect(filed.map((e) => [e.args.attester!.toLowerCase(), e.args.clauseId!.toLowerCase(), e.args.stage]),
                'the lead seller\'s and the buyer\'s first ladder step, under the probe clause')
                .toEqual([
                    [lead.address.toLowerCase(), probeClauseKey.toLowerCase(), 0],
                    [buyer.address.toLowerCase(), probeClauseKey.toLowerCase(), 0],
                ]);
            expect(filed[0].args.orderHash, 'the lead attests on its own order').toBe(orders[0].args.orderHash);
            expect(orders.map((o) => o.args.orderHash), 'the buyer attests on an order of its process').toContain(filed[1].args.orderHash);

            // ── SEASONING: past the counter's seasoning time; then the gates. ──
            const seasoning = await publicClient.readContract({ address: counter, abi: USAGE_COUNTER_ABI, functionName: 'seasoning' });
            await advanceChainClock(BigInt(seasoning) + 5n);
            const sellers = [lead.address, coSeller.address] as Hex[];
            const gates = await usageGates(counter, design, processId, sellers);
            const expected = countedSellers(gates);
            expect(expected, `both sellers pass the gates once seasoned (gates: ${JSON.stringify(Object.fromEntries(gates))})`)
                .toEqual(sellers.map((s) => s.toLowerCase()).sort());
            const period = await publicClient.readContract({ address: counter, abi: USAGE_COUNTER_ABI, functionName: 'currentPeriod' });
            const tallyAt = () => publicClient.readContract({ address: counter, abi: USAGE_COUNTER_ABI, functionName: 'tallyOf', args: [design, period] });
            const tallyBefore = await tallyAt();
            const fromBlock = (await publicClient.getBlockNumber()) + 1n;

            // ── RESOLVE: the buyer, on the order page, through the relay. ──
            await gotoAsWallet(page, buyer.address, `/orders/view?process=${processId}&e2e=devnet`);
            await page.getByTestId('order-timeline-view').waitFor({ timeout: 60000 });
            await waitForConnected(page);
            const resolveBtn = page.getByTestId('capability-execute-resolve-process');
            await expect(resolveBtn, 'the buyer can resolve the batched process').toBeEnabled({ timeout: 60000 });
            await resolveBtn.click();
            const resolved = () => publicClient.getContractEvents({
                address: verifier, abi: BATCH_VERIFIER_ABI, eventName: 'ProcessResolved', args: { processId }, fromBlock: 0n,
            });
            await expect.poll(async () => (await resolved()).length, {
                timeout: 180_000, message: 'the relay lands the batch that resolves the process',
            }).toBe(1);
            expect((await resolved())[0].args.orderCount, 'one resolve closes both orders').toBe(2n);
            expect(await balanceOf(buyer.address), 'the buyer paid both payments').toBe(before.get(buyer.address)! - 2n * payment);
            expect(await balanceOf(lead.address), 'the lead was paid and its bond came back').toBe(before.get(lead.address)! + payment);
            expect(await balanceOf(coSeller.address), 'the co-seller was paid and its bond came back').toBe(before.get(coSeller.address)! + payment);
            expect(await balanceOf(verifier), 'the verifier holds none of this process').toBe(before.get(verifier)!);

            // ── READ: the order page after the batch that resolves the process. ──
            await page.reload();
            await page.getByTestId('order-timeline-view').waitFor({ timeout: 60000 });
            await expect(page.getByTestId('order-status-pill'), 'the batched resolution reads as completed').toHaveText('Completed', { timeout: 60000 });
            await expect(page.getByRole('heading', { level: 1 })).toHaveText('Order completed');
            await expect(page.getByTestId('resolution-proceeds')).toContainText('Payment sent', { timeout: 30000 });
            await expect(page.getByTestId('capability-execute-resolve-process'), 'a resolved process offers no resolve').toHaveCount(0);
            const ladderEvents = page.getByTestId('timeline-event-probe-opened').getByTestId('timeline-event-path');
            await expect(ladderEvents.first(), 'the batched attestations are on the timeline').toBeVisible({ timeout: 60000 });
            expect(await ladderEvents.evaluateAll((els) => els.map((el) => el.getAttribute('data-universe'))), 'each is tagged batch')
                .toEqual(Array.from({ length: await ladderEvents.count() }, () => 'batch'));

            // ── THE EXPLORER: the probe clause, attested only on the batch path,
            //    folds into one overlay row by the verifier's address. Out of
            //    band, the coordinator holds no attestation under that key. ──
            const directProbe = await publicClient.getContractEvents({
                address: config.attestationCoordinator as Hex, abi: BATCH_VERIFIER_ABI, eventName: 'Attestation', fromBlock: 0n,
            });
            expect(directProbe.filter((e) => e.args.clauseId!.toLowerCase() === probeClauseKey.toLowerCase()), 'no direct-path attestation under the probe clause').toEqual([]);
            await page.goto('/data/explore');
            await expect(page.getByTestId('corpus-line'), 'the corpus read resolves').toBeVisible({ timeout: 60_000 });
            await page.getByTestId('graph-view-overlays').click();
            const probeRow = page.getByTestId(`overlay-row-${probeClauseKey.toLowerCase()}`);
            await expect(probeRow, 'the probe family draws one row under its key').toBeVisible({ timeout: 60_000 });
            await expect(probeRow, 'two attestations, one process, two attesters, the batch path alone')
                .toContainText('2 attestations · 1 process · 2 attesters · batch resolution', { timeout: 60_000 });

            // ── COUNT: the page sent the usage claims; the counter decides. ──
            const usageRecorded = () => publicClient.getContractEvents({
                address: counter, abi: USAGE_COUNTER_ABI, eventName: 'UsageRecorded', args: { processId }, fromBlock,
            });
            await expect.poll(async () => (await usageRecorded()).length, {
                timeout: 180_000, message: 'the relay lands the batch that carries the usage claims',
            }).toBe(expected.length);
            const recorded = await usageRecorded();
            expect(recorded.map((e) => (e.args.seller as string).toLowerCase()).sort(), 'the counter counts exactly the sellers its gates admit').toEqual(expected);
            expect(recorded.every((e) => (e.args.processDesignHash as string).toLowerCase() === design.toLowerCase() && e.args.period === period),
                'each count is the design\'s, in the open period').toBe(true);
            expect(await tallyAt() - tallyBefore, 'the design\'s tally rose by the number counted').toBe(BigInt(expected.length));
            const attributed = await publicClient.getContractEvents({
                address: counter, abi: USAGE_COUNTER_ABI, eventName: 'ProcessAttributed', args: { processId }, fromBlock: 0n,
            });
            expect(attributed.map((e) => (e.args.processDesignHash as string).toLowerCase()), 'the first order attributes the process, once').toEqual([design.toLowerCase()]);
            const skipped = await publicClient.getContractEvents({ address: verifier, abi: BATCH_VERIFIER_ABI, eventName: 'BatchAccrualSkipped', fromBlock });
            expect(skipped, 'no batch since the resolve had its uses skipped').toEqual([]);

            // ── CLAIM: past the period's end, on /rewards, held to the rule. ──
            const periodEnd = await publicClient.readContract({ address: counter, abi: USAGE_COUNTER_ABI, functionName: 'periodEnd', args: [period] });
            const now = (await publicClient.getBlock()).timestamp;
            await advanceChainClock(periodEnd - now + 5n);
            expect(await publicClient.readContract({ address: counter, abi: USAGE_COUNTER_ABI, functionName: 'periodClosed', args: [period] }), 'the period is closed').toBe(true);
            const { release, designerTally, share } = await expectedClaimShare(designer.address, period);
            expect(designerTally, 'the designer\'s tally is this process\'s counts').toBe(BigInt(expected.length));
            expect(share, 'the rule gives the designer a share of the release').toBeGreaterThan(0n);

            await gotoAsWallet(page, designer.address, '/rewards?e2e=devnet');
            await page.getByTestId('rewards-page').waitFor({ timeout: 30000 });
            await waitForConnected(page);
            await expect(page.getByTestId(`period-status-${period}`)).toHaveText('claimable', { timeout: 60000 });
            await expect(page.getByTestId(`period-allocation-${period}`).locator('span.font-mono').first(), 'the page shows the release the rule gives')
                .toHaveText(formatUnits(release, 18));
            await expect(page.getByTestId(`period-claimable-${period}`).locator('span.font-mono'), 'the page offers the share the rule gives')
                .toHaveText(formatUnits(share, 18));
            const florinBefore = await publicClient.readContract({ address: florin, abi: ERC20_ABI, functionName: 'balanceOf', args: [designer.address] }) as bigint;
            await page.getByTestId(`claim-${period}`).click();
            await expect.poll(async () => (await publicClient.readContract({
                address: florin, abi: ERC20_ABI, functionName: 'balanceOf', args: [designer.address],
            })) as bigint, { timeout: 60_000, message: 'the claim mints florins' }).toBe(florinBefore + share);
            const claims = await publicClient.getContractEvents({
                address: minter, abi: RPGF_MINTER_ABI, eventName: 'Claimed', args: { periodId: period, account: designer.address }, fromBlock: 0n,
            });
            expect(claims.map((e) => [e.args.amount, e.args.tally]), 'one claim, of that share, over the designer\'s tally').toEqual([[share, designerTally]]);
            await expect(page.getByTestId(`period-status-${period}`)).toHaveText('claimed', { timeout: 60000 });
        } finally {
            await relay.stop();
        }
    });
});
