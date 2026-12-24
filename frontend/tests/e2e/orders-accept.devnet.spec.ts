/**
 * orders-accept.devnet.spec.ts
 *
 * The inbox→orders→badge CONSOLIDATION, end to end. A buyer orders from a seller
 * bound to a published assembly and relays the commitment over the coordination
 * channel; the SELLER then sees it in the "Your turn" clause on `/orders` (the
 * surface that replaced the separate inbox), accepts it THERE, and the order
 * commits on-chain and moves to "In progress". No inbox, no notification feed,
 * no toast — one actor-neutral orders surface carrying the action.
 *
 * The commit goes with the order fee, in one Multicall3 transaction (the
 * direct path, docs/DESIGN_DECISIONS.md § 62): the fee is read back from
 * that transaction, and the ETH balances of the designer of the pos design,
 * the DAO and the founder each rose by exactly its share in it.
 *
 * Single page, two wallets (the multi-wallet fixture): buyer (anvil[0]) places +
 * relays; switch to the seller — DISCOVERED from chain as the wallet bound to
 * the single-order anchored assembly (the authoring gate binds one), never a
 * hardcoded roster; the mock coordination channel
 * (localStorage-backed, same origin) replays the relayed commitment into the
 * seller's /orders, where `awaitsMyCounterSign` surfaces the "Your turn" card.
 *
 * Depends on populate-test-data (clauses + seed assembly + members) and the `devnet-authoring` gate (members-onboarding):
 * the published assembly and the bound seller must already exist. Iterate with
 * `--no-deps` once the gate has seeded the chain.
 */
import { test, expect, gotoAsWallet, ANVIL_ACCOUNTS } from './devnet-multi-test';
import { createPublicClient, http, parseEther, maxUint256, type Hex, type PublicClient } from 'viem';
import { calculateBonds, founderOf, orderFee, orderFeePaidIn, orderFeeShares, readProcessDesigner, type ProcessDesignerReader } from '@figaro-protocol/sdk';
import {
    discoverAnchoredAssemblies,
    expectOrderFeeSharesReceived,
    referenceAssemblySlug,
    pinJSONToIPFS,
    readLocalDeploymentConfig,
    seedRegisteredMember,
    memberProfileBindings,
    holdIpfsApi,
    keyOf,
    primeRegisteredClauseSpecs,
    anchoredProcessDesignHash,
    isBindingOf,
    waitForConnected,
    RPC_URL,
    LOCAL_ANVIL,
    publishSealingKeys,
} from './devnet-helpers';
import { ANVIL_KEYS } from '../anvilAccounts';
import { CORE_ABI } from '@/lib/core/contracts';
import { TEST_TOKEN_ABI, confirmPreview, mintTestTokens, openCheckout, resolveProcess, tradeBalances } from './devnet-steps';

// Clause keys are located by the names their specs carry (`keyOf`), over
// the specs the chain registered — primed once per file.
test.beforeAll(async () => {
    await primeRegisteredClauseSpecs();
});


// anvil[0] — the fixture's default buyer (the multi-wallet FIXTURE's own
// wallet, not world-state — the world's sellers are discovered from chain).
const BUYER = ANVIL_ACCOUNTS[0] as Hex;

/** The scenario under test is the POS reference (`process-designs/pos.json` — the
 *  onboarding set's one-order counter sale; this spec is its named test in
 *  process-designs/README.md). The assembly is DISCOVERED by shape from chain →
 *  IPFS (single order composing modalities but not content-handoff — the pos
 *  signature), and the POS seller is seeded in-spec, bound to it (the
 *  shared-world idempotent re-assert every spec uses; the wallet must be
 *  anvil-held so the fixture can drive its accept). */
const POS_SELLER = ANVIL_ACCOUNTS[31] as Hex;
async function findPosAssembly(): Promise<string> {
    // Identify pos.json by IDENTITY (its processDesignHash → slug), NOT by a
    // clause-shape heuristic. The old filter (single-order + has-modalities +
    // no-content-handoff) is closed-world AND ambiguous — it also matched other
    // single-order compositions (e.g. the aerial-survey assemblies), so `.find()`
    // could seed + order the WRONG assembly, one whose required fields this POS
    // checkout flow does not fill.
    const slug = referenceAssemblySlug('pos.json');
    const anchored = (await discoverAnchoredAssemblies()).some((t) => t.slug === slug);
    expect(anchored, 'the pos reference (process-designs/pos.json) is anchored — run populate-test-data').toBe(true);
    return slug;
}
async function ensurePosSeller(token: Hex): Promise<Hex> {
    const slug = await findPosAssembly();
    const processDesignHash = await anchoredProcessDesignHash(slug);
    const bound = (await memberProfileBindings(POS_SELLER)).some((b) => isBindingOf(b, processDesignHash));
    if (!bound) {
        const { uri: catalogURI } = await pinJSONToIPFS({
            subjectAddress: POS_SELLER,
            version: '1.0.0',
            unitSystem: 'metric' as const,
            items: [{
                id: 'pos-counter-sale',
                name: 'Counter sale',
                description: 'One item, sold at the counter — the pos reference scenario.',
                price: '1',
                category: 'retail',
                image: '🧾',
                available: true,
            }],
        });
        await seedRegisteredMember({
            walletKey: ANVIL_KEYS[31] as Hex,
            profile: {
                name: 'Corner Counter',
                description: 'POS reference seller — seeded by orders-accept.devnet.spec.ts',
                catalogURI,
                acceptedTokens: [{ address: token, symbol: 'MOCK', chainId: 31337 }],
                defaultTokenAddress: token,
                processBindings: [{
                    bindingId: 'pos-reference',
                    subjectAddress: POS_SELLER,
                    processDesignHash,
                    coSellerBindings: [],
                }],
            },
        });
        await expect.poll(async () =>
            (await memberProfileBindings(POS_SELLER)).some((b) => isBindingOf(b, processDesignHash)), {
            timeout: 60000, message: "the POS seller's pinned profile carries the pos binding",
        }).toBe(true);
    }
    return POS_SELLER;
}

test.describe('Orders consolidation — buyer orders → seller accepts on /orders (devnet)', () => {
    test.setTimeout(180_000);

    test('the "Your turn" accept flow on /orders commits the order', async ({ page }) => {
        // Resolve raises a native window.confirm — auto-accept it (the deleted
        // direct-sale-runtime spec did the same), or the capability blocks.
        page.on('dialog', (dialog) => { void dialog.accept().catch(() => {}); });
        const config = readLocalDeploymentConfig();
        const core = config.figaroCore as Hex;
        const token = config.tokenAddress as Hex;
        const SELLER = await ensurePosSeller(token);
        const publicClient = createPublicClient({ chain: LOCAL_ANVIL, transport: http(RPC_URL) });
        // The POS seller is a DEDICATED index (31) past Deploy.s.sol's mint range
        // (anvil[0..19]), so it holds no MOCK — mint it enough to lock its 2×
        // bond on accept (permissionless MockERC20.mint). Without this the accept
        // reverts on the bond pull and the order never commits.
        await mintTestTokens([SELLER], parseEther('1000'));
        // `seller` is NOT indexed in OrderCommitted (FigaroCore hit the EVM 3-index
        // limit with orderHash/processId/buyer) — filter on the indexed `buyer`.
        const committedBefore = await publicClient.getContractEvents({
            address: core, abi: CORE_ABI, eventName: 'OrderCommitted',
            args: { buyer: BUYER }, fromBlock: 0n,
        });
        // Bond escrow baseline — FigaroCore pulls bonds in the payment token.
        const balances = await tradeBalances(BUYER, SELLER);

        // ── Buyer (anvil[0], the fixture's DEFAULT) — add to cart → review → checkout ──
        // Plain goto auto-connects the default account via ClientInit (as
        // designer-publish does); gotoAsWallet's switch-to-default is a no-op that
        // leaves wagmi unconnected — reserve the switch for the non-default seller.
        // Every order goes sealed to its recipient's published key: each wallet
        // this run sends an order to publishes one first, in this context.
        await publishSealingKeys(page, [SELLER]);
        // ── Checkout → place order (signs + relays the commitment) ──
        await openCheckout(page, BUYER, SELLER);
        // The pos reference's transaction particulars: the buyer takes the
        // goods at the counter — consume-onsite, origin = destination.
        await page.locator(`[data-testid^="checkout-field-"][data-testid$="-${keyOf('figaro-modalities')}-modality-consume-onsite"]`).first().check();
        await page.locator(`[data-testid^="checkout-field-"][data-testid$="-${keyOf('figaro-geolocation')}-origin"]`).first().fill('9q8yyk');
        await page.locator(`[data-testid^="checkout-field-"][data-testid$="-${keyOf('figaro-geolocation')}-destination"]`).first().fill('9q8yyk');
        const place = page.getByTestId('btn-place-order');
        await place.waitFor({ state: 'visible', timeout: 20000 });
        // The label tells the truth: "Connect wallet to order" (not connected) /
        // "Select an option to order" (!orderReady) / "Place order" (ready). Assert
        // the ready state so a connect or method gap fails loudly, not as a no-op.
        await expect(place, 'buyer connected + order ready → "Place order"')
            .toHaveText(/Place order/, { timeout: 20000 });
        await place.click();
        // The buyer confirms the agreement in the SAME pre-sign gate the seller's
        // accept uses — there is no checkout-only bypass.
        await confirmPreview(page);
        // Share panel appears once SIGNED (commitStep = awaiting-seller) — but the
        // root commitment is NOT relayed until the buyer sends it. Click "Send via
        // XMTP" (mock channel in devnet → persisted to localStorage), so the seller's
        // /orders can replay it. (assemblyCheckout's auto-relay is sub-orders only.)
        await page.getByTestId('buyer-share-panel').waitFor({ timeout: 60000 });
        // While the channel holds the Send (beta r9: "froze the screen… with no
        // progress message"), the panel names the recipient and Send stays closed —
        // the wait is held open on the real pin so the in-flight state is visible.
        const pin = await holdIpfsApi(page);
        const send = page.getByTestId('send-commitment-sealed');
        await send.click();
        await expect(page.getByTestId('commitment-send-pending'), 'the panel says the order is being sent, and to whom')
            .toHaveText(new RegExp(`^Sending the signed order to ${SELLER.slice(0, 6)}…${SELLER.slice(-4)}\\. Waiting for the channel to accept it\\.$`, 'i'), { timeout: 15000 });
        await expect(send, 'Send is closed while the channel holds it').toBeDisabled();
        pin.release();
        await expect(page.getByTestId('commitment-send-status')).toBeVisible({ timeout: 30000 });
        await expect(page.getByTestId('commitment-send-pending'), 'the answer replaces the pending line').toHaveCount(0);

        // ── Switch to the discovered seller → /orders "Your turn" ──
        await gotoAsWallet(page, SELLER, '/orders?e2e=devnet');
        await page.getByTestId('orders-list').waitFor({ timeout: 30000 });
        await waitForConnected(page);
        const yourTurn = page.getByTestId('order-your-turn-card').first();
        await yourTurn.waitFor({ state: 'visible', timeout: 30000 });

        // ── Accept on /orders → terms confirm → counter-sign → approve bond → commit ──
        // The seller's allowance to the Core before the accept: the approval is
        // sent only after the terms confirm, so a seller who declines on reading
        // the terms has sent no transaction and left no allowance.
        const allowanceOf = () => publicClient.readContract({
            address: token, abi: TEST_TOKEN_ABI, functionName: 'allowance', args: [SELLER, core],
        }) as Promise<bigint>;
        const allowanceBefore = await allowanceOf();
        await page.getByTestId('btn-accept-order').first().click();
        // Accept opens the agreement sign-preview ("Review before signing") FIRST.
        await page.getByTestId('agreement-preview-modal').waitFor({ state: 'visible', timeout: 30000 });
        expect(await allowanceOf(), 'no bond allowance is approved while the terms are being read')
            .toBe(allowanceBefore);
        // Confirm → counter-sign → approve the seller's bond (when the allowance
        // is short) → broadcast (the on-chain commit).
        await page.getByTestId('preview-confirm').click();
        // ── On-chain truth FIRST: exactly one NEW OrderCommitted for the buyer.
        // (Pattern 14: on a persisted devnet a generic row locator can match a
        // PRIOR run's order — confirm the action by the chain event it lands,
        // then assert THAT exact order's row in the UI.)
        const queryCommitted = () => publicClient.getContractEvents({
            address: core, abi: CORE_ABI, eventName: 'OrderCommitted',
            args: { buyer: BUYER }, fromBlock: 0n,
        });
        await expect.poll(async () => (await queryCommitted()).length, {
            timeout: 60000, message: 'a new OrderCommitted lands on-chain for the buyer',
        }).toBe(committedBefore.length + 1);
        const committedAfter = await queryCommitted();
        const event = committedAfter[committedAfter.length - 1];

        // ── UI reaction: THIS order's row reaches In progress on /orders with NO
        // reload — the live watcher path (regression guard: unstable onLogs refs
        // recreated the wagmi event filter every render, so an in-page commit
        // never surfaced and /orders sat on the empty state until a remount). ──
        const processId = event.args.processId!;
        await expect(
            page.getByTestId(`order-row-${processId}`),
            'the accepted order appears on /orders without a reload',
        ).toBeVisible({ timeout: 30000 });
        await expect(
            page.getByTestId(`order-status-${processId}`),
            'the accepted order shows In progress',
        ).toHaveText('In progress', { timeout: 15000 });
        expect(event.args.seller?.toLowerCase(), 'committed against the bound seller')
            .toBe(SELLER.toLowerCase());
        const receipt = await publicClient.getTransactionReceipt({ hash: event.transactionHash });
        expect(receipt.status, 'the commit transaction succeeded').toBe('success');

        // ── The order fee went beside the commit, in the same Multicall3 transaction: read
        //    back from it as the reports read it (`orderFeePaidIn`), it is three transfers, to
        //    the designer of record of the pos design, the DAO and the founder, and each
        //    one's ETH balance rose by exactly its share in that transaction (CHAIN FACT,
        //    out of band). ──
        const feePaid = orderFeePaidIn(await publicClient.getTransaction({ hash: event.transactionHash }));
        if (!feePaid) throw new Error(`the commit transaction ${event.transactionHash} is not an order fee's Multicall3 bundle`);
        expect(feePaid.payer.toLowerCase(), 'the seller, who sent the commit, paid the order fee').toBe(SELLER.toLowerCase());
        const plannedBaseFee = feePaid.fee / orderFee(true, 1n);
        expect(plannedBaseFee > 0n && feePaid.fee === orderFee(true, plannedBaseFee), 'the fee is the order fee, of an order that opens its process, at one base fee').toBe(true);
        const designer = await readProcessDesigner(
            publicClient as unknown as ProcessDesignerReader, config.keyRegistry as Hex, await anchoredProcessDesignHash(await findPosAssembly()),
        );
        expect(designer?.depositWithdrawn, 'the pos design has a designer of record, whose deposit stands').toBe(false);
        const shares = orderFeeShares(feePaid.fee, { designer: designer!.registeredBy, dao: config.daoTreasury as Hex, founder: founderOf(LOCAL_ANVIL.id) });
        expect(shares.map((share) => share.role), 'no share is of zero wei').toEqual(['designer', 'dao', 'founder']);
        expect(feePaid.transfers.map((t) => [t.to.toLowerCase(), t.value]), 'the designer\'s share to the designer, the DAO\'s to the DAO, the founder\'s to the founder')
            .toEqual(shares.map((share) => [share.to.toLowerCase(), share.value]));
        await expectOrderFeeSharesReceived(publicClient as PublicClient, event.transactionHash, shares);
        // Surface the event + receipt as the proof artifact (not just a UI pass).
        test.info().annotations.push({
            type: 'OrderCommitted',
            description: `order=${event.args.orderHash} payment=${event.args.payment} runningTotal=${event.args.runningTotal} tx=${receipt.transactionHash} block=${receipt.blockNumber} gasUsed=${receipt.gasUsed}`,
        });

        // ── Funds actually moved (the real test): buyer↓ buyerBond, seller↓
        //    sellerBond, FigaroCore escrow↑ both. Exact deltas — gas is paid in ETH,
        //    so the payment-token deltas are the bonds only. ──
        const { sellerBond } = calculateBonds(event.args.runningTotal!, event.args.payment!);
        // The approval landed inside the accept flow, after the confirm, and
        // was exactly the seller bond the Core pulled: an allowance that
        // already covered it was spent down by the bond and nothing was
        // approved; otherwise the approval set it to the bond and the commit
        // spent all of it.
        expect(await allowanceOf(),
            'the allowance after the commit is the allowance before less the seller bond, or zero when the flow approved exactly the bond')
            .toBe(allowanceBefore === maxUint256 ? maxUint256 // an unlimited allowance is never spent down (ERC-20 convention)
                : allowanceBefore >= sellerBond ? allowanceBefore - sellerBond : 0n);
        await balances.expectBonded(event.args);

        const payment = event.args.payment!;

        // ── Buyer resolves the process (BUYER DOMINANCE — only the buyer can call
        //    resolveProcess; atomic). Switch back to the buyer, drive the resolve
        //    capability on the process detail, wait for ProcessResolved. ──
        await resolveProcess(page, BUYER, processId);

        // ── Full-cycle resolution (the real proof): buyer NET −payment, seller NET
        //    +payment, escrow returns to its baseline. The bonds were the mechanism;
        //    the net is the trade. ──
        await balances.expectSettled(payment);

        // ── The order page after the page's own resolve: it reads the closing. ──
        await page.reload();
        await page.getByTestId('order-timeline-view').waitFor({ timeout: 60000 });
        await expect(page.getByTestId('order-status-pill'), 'the resolved process reads as completed').toHaveText('Completed', { timeout: 60000 });
        await expect(page.getByTestId('capability-execute-resolve-process'), 'a resolved process offers no resolve').toHaveCount(0);

        // ── Conclude the true Figaro cycle: the audit package surfaces the DOCUMENTS
        //    and the EVENTS for the (now resolved) process — its financial statements
        //    (per seller + consolidated) and the on-chain events (the cash-flow log
        //    of commit + resolve transfers, carried in the consolidated statement). ──
        await page.goto(`/audit/view?process=${processId}&e2e=devnet`, { waitUntil: 'domcontentloaded' });
        await page.getByTestId('audit-page').waitFor({ timeout: 30000 });
        await waitForConnected(page);
        await expect(
            page.getByTestId('financials-view'),
            'the audit package renders the process financials',
        ).toBeVisible({ timeout: 30000 });
        await expect(
            page.getByTestId('document-financial-statements-process'),
            'the consolidated financial statement renders',
        ).toBeVisible({ timeout: 30000 });
        // One order: one cash-flow row per FigaroCore transfer, one of each kind,
        // and one for the order fee its commit paid.
        const cashflowRows = page.locator('[data-testid="document-lines-financial-statements-process"] tbody tr');
        await expect(cashflowRows, 'one cash-flow row per FigaroCore transfer of the one order, and one for its order fee').toHaveCount(5, { timeout: 30000 });
        for (const kind of ['commit-buyer-deposit', 'commit-seller-deposit', 'resolve-buyer-refund', 'resolve-seller-payout', 'commit-order-fee']) {
            await expect(cashflowRows.filter({ hasText: kind }), `one ${kind} row`).toHaveCount(1);
        }
    });
});
