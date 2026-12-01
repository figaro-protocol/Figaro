/**
 * agreement-compose.devnet.spec.ts — a designer composes a process design from
 * a REGISTERED agreement and a NEW one, publishes, and a process checked out
 * from it is counted for that process design, seller by seller, as the
 * counter's gates decide.
 *
 *   ACTION (UI): on the canvas, the root agreement binds a registered
 *   agreement from the drawer's agreements tab (one row per live
 *   registration under the agreement kind in the list of keys), and the
 *   sub-order composes a per-run probe clause — a new agreement. The review
 *   states each agreement's hash and the composition root; confirming
 *   registers the new agreement, then anchors the process design.
 *
 *   REACTION (UI): the publish receipt names the agreement it registered.
 *
 *   A second test registers an agreement ON ITS OWN from the drawer — no
 *   process design published: ACTION (UI) compose a probe clause on the root
 *   order and press "Register this agreement on its own"; REACTION (UI) the
 *   agreement now binds the registered key and the agreements tab lists it;
 *   CHAIN FACT the registry binds that key to the publishing wallet, and the
 *   pinned document hashes to it and carries exactly the composed clause.
 *
 *   CHAIN FACTS, read out of band: the anchored process design's root entry
 *   binds the registered agreement's hash and its sub entry a key the
 *   registry now binds to the publishing wallet; a process walked from the
 *   hydrated design commits and resolves; each order's agreement names both
 *   keys in its provenance. The counter counts only a process design, one
 *   count for each seller of each resolved process whose first order names
 *   it, once the design's registration and the seller's member stake have
 *   each stood the seasoning time. The spec reads every gate out of band
 *   (`usageGates`), records the uses, and asserts that the `UsageRecorded`
 *   events name exactly the sellers the gates admit and that `tallyOf` rose
 *   by exactly that many. It records twice: at once, when the new design is
 *   not seasoned and nothing counts; and after moving the chain's clock past
 *   the seasoning time, when the root seller (staked before the jump) counts
 *   and the sub-order's seller (a fresh key staked after the jump) is refused
 *   `SellerNotSeasoned`.
 */
import { createWalletClient, http, parseAbi, parseEther, type Hex } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import {
    ERC20_ABI,
    MEMBERS_REGISTRY_ABI,
    USAGE_COUNTER_ABI,
    agreementHashOf,
    calculateBonds,
    generateSalt,
    reconstructOrdersFromProcessDesign,
    processDesignHashOf,
} from '@figaro-protocol/sdk';
import { recordProcessUsage } from '@figaro-protocol/sdk/agent';
import { CORE_ABI } from '@/lib/core/contracts';
import { test, expect } from './devnet-multi-test';
import {
    LOCAL_ANVIL,
    RPC_URL,
    advanceChainClock,
    countedSellers,
    discoverAnchoredAssemblies,
    fundDevnetWallets,
    keyOf,
    localPublicClient,
    pinJSONToIPFS,
    primeRegisteredClauseSpecs,
    publishOrAdoptReviewed,
    readAgreementBinding,
    readLocalDeploymentConfig,
    referenceAssemblyBuilt,
    readRegisteredAgreementDocument,
    usageGates,
    waitForConnected,
} from './devnet-helpers';
import { makeProbeSpec, registerProbeClause } from './probeAssembly';
import { ANVIL_ACCOUNTS, ANVIL_KEYS } from '../anvilAccounts';

// The buyer is anvil[0] (the minter); the root order's seller is the
// data-market member A wallet (36) — registered if absent, never re-profiled,
// so the overlap is harmless to that spec. The sub-order's seller is a fresh
// key each run, so its member stake is always younger than the seasoning time.
const BUYER_KEY = ANVIL_KEYS[0] as Hex;
const SELLER_KEY = ANVIL_KEYS[36] as Hex;

test.describe('AGREEMENTS — bind a registered agreement, compose a new one, publish, check out, count each seller under the process design (devnet)', () => {
    test.setTimeout(300_000);

    test('the process design binds both agreements, and the counter counts exactly the sellers its gates admit', async ({ page }) => {
        page.on('dialog', (dialog) => { void dialog.accept().catch(() => {}); });
        await primeRegisteredClauseSpecs();
        const config = readLocalDeploymentConfig();
        const core = config.figaroCore as Hex;
        const token = config.tokenAddress as Hex;
        const membersRegistry = config.membersRegistry as Hex;
        const usageCounter = config.usageCounter as Hex;
        expect(core && token && membersRegistry && usageCounter, 'full deployment record (run ./scripts/deploy-local.sh)').toBeTruthy();
        const publicClient = localPublicClient();
        const receipt = (hash: Hex) => publicClient.waitForTransactionReceipt({ hash });

        // ── The registered agreement the root agreement binds: the point-of-sale
        //    reference's, derived as the seeding derives it and read BY KEY. ──
        const registeredKey = referenceAssemblyBuilt('pos.json').assembly.agreements[0].agreementHash;
        const registeredBinding = await readAgreementBinding(registeredKey);
        expect(registeredBinding, 'the reference agreement is registered — run populate-test-data first').not.toBeNull();
        expect(registeredBinding!.stakeWithdrawn, 'its stake is live, so the drawer offers it').toBe(false);

        // ── A per-run clause, so the sub-order composes a NEW agreement. ──
        const nonce = `${Date.now()}`;
        const probeKey = await registerProbeClause(makeProbeSpec(`figaro-probe-agreement-${nonce}`, `Agreement probe ${nonce}`));

        // ── ACTION: compose on the canvas. ──
        await page.goto('/assemblies/designer/new?fresh=1&e2e=devnet', { waitUntil: 'domcontentloaded' });
        await page.getByTestId('designer-canvas-toolbar').waitFor({ timeout: 30000 });
        await page.getByTestId('designer-saved-hint').waitFor({ timeout: 15000 });
        const orderNodes = page.locator('[data-testid^="order-node-"]:not([data-testid$="-delete"])');
        await expect(orderNodes).toHaveCount(1, { timeout: 10000 });
        const rootId = (await orderNodes.first().getAttribute('data-testid'))!.replace('order-node-', '');
        await orderNodes.first().click();
        await page.getByTestId('agreement-drawer').waitFor({ state: 'visible', timeout: 10000 });
        await page.getByTestId(`btn-add-suborder-${rootId}`).click();
        await expect(orderNodes).toHaveCount(2, { timeout: 10000 });
        const subId = (await orderNodes.evaluateAll((els) =>
            els.map((el) => el.getAttribute('data-testid')!.replace('order-node-', ''))))
            .find((id) => id !== rootId)!;

        // Root: bind the registered agreement as is.
        await page.getByTestId(`drawer-node-tab-${rootId}`).click();
        await page.getByTestId('drawer-tab-agreements').click();
        await page.getByTestId('drawer-section-agreements').waitFor({ state: 'visible', timeout: 5000 });
        const registeredRow = page.getByTestId(`drawer-agreement-${registeredKey}`);
        await expect(registeredRow, 'the drawer lists the live registration').toBeVisible({ timeout: 30000 });
        await registeredRow.click();
        await expect(registeredRow).toHaveAttribute('aria-pressed', 'true');
        await expect(page.getByTestId('drawer-bound-agreement-hash')).toHaveAttribute('title', registeredKey);

        // Sub-order: compose the commerce clause and the probe clause — a new
        // agreement carrying exactly those two.
        await page.getByTestId(`drawer-node-tab-${subId}`).click();
        await page.getByTestId('drawer-tab-registry').click();
        await page.getByTestId('drawer-section-registry').waitFor({ state: 'visible', timeout: 5000 });
        await page.getByTestId(`drawer-registry-clause-${keyOf('figaro-commerce')}`).check();
        await page.getByTestId(`drawer-registry-clause-${probeKey}`).check();

        await page.getByTestId('designer-name-input').fill(`Bound and composed ${nonce}`);
        await page.getByTestId('designer-summary-input').fill('A registered agreement bound as is beside a newly composed one.');
        await page.getByTestId('designer-description-input').fill('Root agreement: a registered agreement. Sub-order: a new agreement composed for it.');
        await expect(page.getByTestId('designer-review')).toBeEnabled({ timeout: 5000 });
        await page.getByTestId('designer-review').click();
        await page.waitForURL(/\/assemblies\/designer\/view\/?\?slug=asm-/, { timeout: 15000 });
        const handle = page.url().match(/[?&]slug=(asm-[a-z0-9-]+)/)?.[1];

        const slug = await publishOrAdoptReviewed(page, handle!, async () => {
            // The review states each agreement's agreement hash and the root.
            await expect(page.getByTestId('review-entry-0')).toHaveAttribute('data-agreement-hash', registeredKey);
            await expect(page.getByTestId('review-entry-0')).toContainText('registered agreement, bound as is');
            await expect(page.getByTestId('review-entry-1')).toContainText('composed here');
            await expect(page.getByTestId('review-composition-root')).toHaveText(/^0x[0-9a-f]{64}$/);
        });

        // ── REACTION: the receipt names the agreement this publish registered. ──
        await expect(page.getByTestId('assembly-publish-receipt')).toContainText('Agreement 1 key');

        // ── CHAIN FACTS: the anchored assembly and both bindings, by key. ──
        const anchored = (await discoverAnchoredAssemblies()).find((a) => a.slug === slug);
        expect(anchored, 'the published assembly hydrates from chain → IPFS').toBeTruthy();
        expect(processDesignHashOf(anchored!.hydrated.assembly)).toBe(anchored!.processDesignHash);
        const rootAgreement = anchored!.agreements.find((s) => s.agreementHash.toLowerCase() === registeredKey.toLowerCase());
        const subAgreement = anchored!.agreements.find((s) => s.agreementHash.toLowerCase() !== registeredKey.toLowerCase());
        expect(rootAgreement, 'an agreement binds the registered agreement').toBeTruthy();
        expect(subAgreement, 'another agreement binds a new agreement').toBeTruthy();
        expect(Object.keys(subAgreement!.clauses).map((k) => k.toLowerCase()), 'the new agreement composes the probe clause')
            .toContain(probeKey.toLowerCase());
        const newBinding = await readAgreementBinding(subAgreement!.agreementHash);
        expect(newBinding, 'the publish registered the new agreement on the list of keys under the agreement kind').not.toBeNull();
        await expect(page.getByTestId('assembly-publish-receipt')).toContainText(subAgreement!.agreementHash);

        // ── CHECK OUT a process from the hydrated assembly (the SDK's one
        //    assembly walk), commit, resolve. ──
        const buyer = privateKeyToAccount(BUYER_KEY);
        const seller = privateKeyToAccount(SELLER_KEY);
        const subSeller = privateKeyToAccount(generatePrivateKey());
        const buyerWallet = createWalletClient({ account: buyer, chain: LOCAL_ANVIL, transport: http(RPC_URL) });
        const sellerWallet = createWalletClient({ account: seller, chain: LOCAL_ANVIL, transport: http(RPC_URL) });
        const subSellerWallet = createWalletClient({ account: subSeller, chain: LOCAL_ANVIL, transport: http(RPC_URL) });
        await fundDevnetWallets([subSeller.address]);
        if ((await publicClient.getBalance({ address: seller.address })) < parseEther('1')) {
            await receipt(await buyerWallet.sendTransaction({ to: seller.address, value: parseEther('50') }));
        }
        for (const [wallet, who] of [[buyerWallet, buyer], [sellerWallet, seller]] as const) {
            await receipt(await wallet.writeContract({
                address: token, abi: parseAbi(['function mint(address to, uint256 amount) external']), functionName: 'mint', args: [who.address, parseEther('100')],
            }));
        }
        // The root seller's member stake is live before the clock moves.
        if (!(await publicClient.readContract({ address: membersRegistry, abi: MEMBERS_REGISTRY_ABI, functionName: 'registered', args: [seller.address] }))) {
            const deposit = await publicClient.readContract({ address: membersRegistry, abi: MEMBERS_REGISTRY_ABI, functionName: 'registrationDeposit' });
            const { uri } = await pinJSONToIPFS({ subjectAddress: seller.address, name: 'Skyline Survey Works', specialty: 'aerial survey flights' });
            await receipt(await sellerWallet.writeContract({
                address: membersRegistry, abi: MEMBERS_REGISTRY_ABI, functionName: 'register', args: [uri], value: deposit,
            }));
        }

        const payment = parseEther('1');
        const chainNow = (await publicClient.getBlock({ blockTag: 'latest' })).timestamp;
        const orders = await reconstructOrdersFromProcessDesign(anchored!.hydrated, {
            buyer: buyer.address,
            currency: token,
            chainId: LOCAL_ANVIL.id,
            core,
            nodes: (planned) => ({
                seller: planned.index === 0 ? seller.address : subSeller.address,
                payment,
                overrides: {
                    [keyOf('figaro-commerce')]: {
                        lineItems: [{ itemId: 'probe', name: 'Probe item', quantity: 1, unitPrice: payment.toString() }],
                    },
                },
            }),
            salt: () => generateSalt(),
            deadline: chainNow + 3600n,
        });
        expect(orders).toHaveLength(2);
        const walletOf = (address: string) => (address.toLowerCase() === seller.address.toLowerCase() ? sellerWallet : subSellerWallet);
        for (const order of orders) {
            const entry = anchored!.agreements.find((s) => s.id === order.nodeId)!;
            expect(order.agreement.provenance, 'each order names its registered agreement and the assembly')
                .toEqual({ agreementHash: entry.agreementHash, processDesignHash: anchored!.processDesignHash });
            const { buyerBond, sellerBond } = calculateBonds(order.runningTotal, order.payment);
            await receipt(await buyerWallet.writeContract({ address: token, abi: ERC20_ABI, functionName: 'approve', args: [core, buyerBond] }));
            const orderSellerWallet = walletOf(order.commitment.seller);
            await receipt(await orderSellerWallet.writeContract({ address: token, abi: ERC20_ABI, functionName: 'approve', args: [core, sellerBond] }));
            const buyerSig = await buyerWallet.signTypedData(order.typedData);
            const sellerSig = await orderSellerWallet.signTypedData(order.typedData);
            const committed = await receipt(await buyerWallet.writeContract({
                address: core, abi: CORE_ABI, functionName: 'commit', args: [order.commitment, buyerSig, sellerSig],
            }));
            expect(committed.status, `order ${order.nodeId} commits`).toBe('success');
        }
        // The root signs processId 0; every sub-order names the derived id.
        const processId = orders[orders.length - 1].processId as Hex;
        const resolved = await receipt(await buyerWallet.writeContract({
            address: core, abi: CORE_ABI, functionName: 'resolveProcess',
            args: [processId, orders.map((o) => o.commitment)],
        }));
        expect(resolved.status, 'the buyer resolves the process').toBe('success');

        // ── COUNT the uses (permissionless), twice, each against the gates
        //    read out of band. ──
        const design = anchored!.processDesignHash as Hex;
        const sellers = orders.map((o) => o.commitment.seller as Hex);
        const tallyAt = (period: number) => publicClient.readContract({
            address: usageCounter, abi: USAGE_COUNTER_ABI, functionName: 'tallyOf', args: [design, period],
        });
        const record = async (label: string) => {
            const gates = await usageGates(usageCounter, design, processId, sellers);
            const period = await publicClient.readContract({ address: usageCounter, abi: USAGE_COUNTER_ABI, functionName: 'currentPeriod' });
            const tallyBefore = await tallyAt(period);
            const fromBlock = (await publicClient.getBlockNumber()) + 1n;
            const report = await recordProcessUsage(buyerWallet, publicClient as never, usageCounter, orders.map((o) => ({
                commitment: o.commitment, agreement: o.agreement,
            })));
            expect(report.failures, `${label}: every usage call the SDK sends lands`).toEqual([]);
            const recorded = await publicClient.getContractEvents({
                address: usageCounter, abi: USAGE_COUNTER_ABI, eventName: 'UsageRecorded', args: { processId }, fromBlock,
            });
            const expected = countedSellers(gates);
            expect(recorded.map((e) => (e.args.seller as string).toLowerCase()).sort(), `${label}: the counter counts exactly the sellers its gates admit`)
                .toEqual(expected);
            expect(recorded.every((e) => (e.args.processDesignHash as string).toLowerCase() === design.toLowerCase() && e.args.period === period), `${label}: each count is the design's, in the open period`)
                .toBe(true);
            expect((await tallyAt(period)) - tallyBefore, `${label}: the design's tally rose by the number counted`).toBe(BigInt(expected.length));
            return gates;
        };

        // At once: the design was registered in this test, so no seller counts.
        const first = await record('before seasoning');
        expect(Object.fromEntries(first), 'a design registered in this run is refused for every seller').toEqual({
            [seller.address.toLowerCase()]: 'ProcessDesignNotSeasoned',
            [subSeller.address.toLowerCase()]: 'ProcessDesignNotSeasoned',
        });
        const attributed = await publicClient.getContractEvents({
            address: usageCounter, abi: USAGE_COUNTER_ABI, eventName: 'ProcessAttributed', args: { processId }, fromBlock: resolved.blockNumber,
        });
        expect(attributed.map((e) => (e.args.processDesignHash as string).toLowerCase()), 'the first order attributes the process to its process design, once')
            .toEqual([design.toLowerCase()]);

        // Past the seasoning time: the root seller counts; the sub-order's
        // seller stakes only now, so its stake is refused as too young.
        const seasoning = await publicClient.readContract({ address: usageCounter, abi: USAGE_COUNTER_ABI, functionName: 'seasoning' });
        await advanceChainClock(BigInt(seasoning) + 5n);
        const subDeposit = await publicClient.readContract({ address: membersRegistry, abi: MEMBERS_REGISTRY_ABI, functionName: 'registrationDeposit' });
        await receipt(await subSellerWallet.writeContract({
            address: membersRegistry, abi: MEMBERS_REGISTRY_ABI, functionName: 'register', args: [`ipfs://agreement-compose-${nonce}`], value: subDeposit,
        }));
        const second = await record('after seasoning');
        expect(Object.fromEntries(second), 'the root seller counts; the seller staked after the jump is refused').toEqual({
            [seller.address.toLowerCase()]: 'count',
            [subSeller.address.toLowerCase()]: 'SellerNotSeasoned',
        });
    });
    test('a designer registers an agreement on its own from the drawer, and the drawer offers it', async ({ page }) => {
        page.on('dialog', (dialog) => { void dialog.accept().catch(() => {}); });
        await primeRegisteredClauseSpecs();
        const nonce = `${Date.now()}`;
        const probeKey = await registerProbeClause(makeProbeSpec(`figaro-probe-alone-${nonce}`, `Alone probe ${nonce}`));

        // ── ACTION: compose the probe clause on the root order, then register
        //    the agreement on its own — no assembly is published. ──
        await page.goto('/assemblies/designer/new?fresh=1&e2e=devnet', { waitUntil: 'domcontentloaded' });
        await page.getByTestId('designer-canvas-toolbar').waitFor({ timeout: 30000 });
        await page.getByTestId('designer-saved-hint').waitFor({ timeout: 15000 });
        await waitForConnected(page);
        const orderNodes = page.locator('[data-testid^="order-node-"]:not([data-testid$="-delete"])');
        await expect(orderNodes).toHaveCount(1, { timeout: 10000 });
        await orderNodes.first().click();
        await page.getByTestId('agreement-drawer').waitFor({ state: 'visible', timeout: 10000 });
        // One order on the canvas: the drawer is already on it (the per-order
        // tab row renders only with two or more orders).
        await page.getByTestId('drawer-tab-registry').click();
        await page.getByTestId('drawer-section-registry').waitFor({ state: 'visible', timeout: 5000 });
        await page.getByTestId(`drawer-registry-clause-${probeKey}`).check();
        await page.getByTestId('designer-name-input').fill(`Alone ${nonce}`);

        await page.getByTestId('drawer-tab-agreements').click();
        await page.getByTestId('drawer-section-agreements').waitFor({ state: 'visible', timeout: 5000 });
        const register = page.getByTestId('drawer-register-agreement');
        await expect(register, 'the composed order offers to register its agreement on its own').toBeEnabled({ timeout: 10000 });
        await register.click();

        // ── REACTION: the agreement binds the registered key. ──
        const boundKey = page.getByTestId('drawer-bound-agreement-hash');
        await expect(boundKey, 'the agreement binds the agreement it just registered').toBeVisible({ timeout: 60000 });
        const agreementHash = (await boundKey.getAttribute('title')) as Hex;
        expect(agreementHash).toMatch(/^0x[0-9a-f]{64}$/i);
        await expect(page.getByTestId('drawer-register-agreement-error')).toHaveCount(0);
        await expect(page.getByTestId(`drawer-agreement-${agreementHash}`), 'the live registry list now offers it to any assembly')
            .toBeVisible({ timeout: 30000 });

        // ── CHAIN FACTS: the registry binds the key to the publishing wallet,
        //    and the pinned document hashes to it, carrying exactly what was composed. ──
        const read = await readRegisteredAgreementDocument(agreementHash);
        expect(read, 'the list of keys (agreement kind) binds the key').not.toBeNull();
        expect(read!.binding.registeredBy.toLowerCase()).toBe(ANVIL_ACCOUNTS[0].toLowerCase());
        expect(read!.binding.stakeWithdrawn).toBe(false);
        expect(agreementHashOf(read!.document).toLowerCase(), 'the pinned document keys to the registry key').toBe(agreementHash.toLowerCase());
        const composedKeys = Object.keys(read!.document.clauses).map((k) => k.toLowerCase());
        expect(composedKeys, 'the probe clause alone is composed: nothing is written in').toEqual([probeKey.toLowerCase()]);
        expect(read!.document.name, 'the document carries the designer\'s name for it').toBe(`Alone ${nonce} · order 1`);
    });
});
