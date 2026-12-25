/**
 * clause-authoring.devnet.spec.ts — the clause-side registration lifecycle,
 * end to end through the UI: the /clauses CTA routes to /clauses/register,
 * where the author pastes a spec, watches the off-chain validation pass,
 * registers (pin + anchor + deposit), sees the clause appear in the live
 * /clauses inventory under its article, composes it into a committed order,
 * is held back by the page from reclaiming the stake while that trade is in
 * flight (commits==resolves, verified through this context's witnessed
 * agreement; the page's advice, since `KeyRegistry.withdrawDeposit` reads no
 * process),
 * resolves, reclaims, and the registry refunds exactly the deposit.
 *
 * ONE spec, author-driven — the clause mirror of process-design-withdraw. Sibling
 * of permissionless-clause (which certifies the open-world pipeline for a
 * clause registered OUT-OF-BAND); this spec's subject is the AUTHORING
 * SURFACE itself: the register form, the inventory reaction, and the
 * reclaim gate.
 *
 * Fresh clause id per run (the probe nonce doctrine): clause identity is
 * its key, the hash of its canonical spec without its `block`,
 * first-write-wins and immutable, and `withdrawDeposit` is
 * once-only per permanent binding — an adopted clause is non-re-testable
 * after run 1, and withdrawing a SEEDED clause would de-surface a fixture
 * every other spec composes. The nonce keeps each run's binding fresh and
 * collision-free on the persisted devnet (flake-pattern 16's sibling rule).
 *
 * AUTHOR == BUYER (one wallet), deliberately: agreement bodies are
 * party-private — the reclaim gate VERIFIES only agreements this browser
 * context witnessed (the localStorage URI saved at checkout). The author
 * registering the clause AND buying the composed order is legal (the
 * protocol is actor-neutral) and keeps the witnessed URI local to the
 * author's own context, so the gate can verify the in-flight trade exactly
 * as a real author-participant's browser would.
 *
 * Wallets (both shared with other specs, serial with their other users):
 *   AUTHOR==BUYER = anvil[4] — elsewhere a BUYER only (buyer-assigned,
 *     kit-diamond; `devnet` project, serial): buyers hold no persistent
 *     profile state, and those specs take within-run event baselines, so
 *     this spec's extra events for anvil[4] never skew them. Its clause
 *     registrations are per-run-unique and end withdrawn.
 *   SELLER = anvil[19] — shared with process-design-withdraw (this spec's
 *     sibling, same standalone serial project) AND content-delivery; every
 *     sharer onboards through the wizard with the unbind-all-then-bind-own
 *     step, so each run is self-contained regardless of what the others
 *     left bound.
 *
 * VALUE LEGS (the chain is the point):
 *   register — the list of keys (clause kind) ETH escrow +registrationDeposit exactly;
 *              author −(deposit + gasUsed×effectiveGasPrice) exactly
 *   commit   — buyer ↓ buyerBond, seller ↓ sellerBond, core escrow ↑ both
 *   resolve  — buyer net −payment, seller net +payment, escrow to baseline
 *   reclaim  — registry escrow −deposit exactly; author +(deposit − gas)
 *              exactly; DepositWithdrawn for this run's idHash from
 *              blockBefore+1 (pattern 17)
 *
 * Requires Anvil + ./scripts/devup.sh (deploy + populate) + Kubo + :3100.
 */
import { test, expect, gotoAsWallet } from './devnet-multi-test';
import { type Hex } from 'viem';
import { mnemonicToAccount } from 'viem/accounts';
import { waitForConnected, publishSealingKeys, onboardSeller, registryClause, publishSingleOrderDesign } from './devnet-helpers';
import { makeProbeSpec } from './probeProcessDesign';
import { computeClauseKey, CLAUSE_KIND } from '@figaro-protocol/sdk';
import { ANVIL_MNEMONIC } from '../anvilAccounts';
import { acceptNextOrder, committedOrders, confirmPreview, openCheckout, placeOrder, resolveProcess, sendSealed, tradeBalances, nextCommitted, stakeBaseline, expectReclaimHeldInFlight, expectForeignInFlightCaveat } from './devnet-steps';



// anvil[4] — AUTHOR == BUYER (see header for the reuse rationale).
const AUTHOR = mnemonicToAccount(ANVIL_MNEMONIC, { addressIndex: 4 }).address as Hex;
// anvil[19] — the seller bound to the per-run process design (shared only with
// process-design-withdraw; both unbind-all first).
const SELLER = mnemonicToAccount(ANVIL_MNEMONIC, { addressIndex: 19 }).address as Hex;

test.describe('CLAUSE AUTHORING — register on /clauses/register, inventory reaction, the page holds the reclaim back while a trade is in flight (devnet)', () => {
    test.setTimeout(360_000);

    test('author registers a clause through the UI, the page holds the reclaim back while a composed trade is in flight, resolution frees it, the registry refunds the deposit', async ({ page }) => {

        // Per-run nonce → per-run spec name → different pinned bytes → a fresh
        // clause key (first-write-wins) every run and every retry. The spec shape is the shared probe (a
        // runtime-attestable ladder carrying `block.design.article: "attestations"`,
        // so the inventory grouping renders).
        const runNonce = `${Date.now()}`;
        const CLAUSE_ID = `figaro-authored-${runNonce}`;
        const CLAUSE_TITLE = `Authored clause ${runNonce}`;
        const SPEC = makeProbeSpec(CLAUSE_ID, CLAUSE_TITLE);
        // The clause key: keccak256 of the canonical spec without its `block`
        // — what the register surface names on chain.
        const idHash = computeClauseKey(SPEC);

        // ── CTA ROUND-TRIP, OUTBOUND: the marketing /clauses page carries the
        //    "Register a clause" CTA; driving it lands the author on the
        //    authoring surface. ──
        await gotoAsWallet(page, AUTHOR, '/clauses?e2e=devnet');
        // Two links carry this name (the in-prose CTA + the shared footer
        // column) — both route to /clauses/register; drive the first (the
        // prose CTA, earlier in DOM order).
        const cta = page.getByRole('link', { name: 'Register a clause' }).first();
        await cta.waitFor({ state: 'visible', timeout: 30000 });
        await expect(cta).toHaveAttribute('href', /^\/clauses\/register\/?$/);
        await cta.click();
        await page.waitForURL(/\/clauses\/register/, { timeout: 15000 });

        // ── REGISTER: paste the spec, watch the off-chain validation pass, then
        //    anchor. Validation is walletless and live; the write needs the
        //    connected author. ──
        const specInput = page.getByTestId('clause-spec-input');
        await specInput.waitFor({ state: 'visible', timeout: 30000 });
        await specInput.fill(JSON.stringify(SPEC, null, 2));
        await expect(
            page.getByTestId('clause-validation-ok'),
            'the pasted spec passes the generic off-chain well-formedness gate',
        ).toBeVisible({ timeout: 15000 });

        await waitForConnected(page);
        const registerBtn = page.getByTestId('clause-register-button');
        await registerBtn.waitFor({ state: 'visible', timeout: 30000 });

        // Value-leg baselines, taken immediately before the ONE author tx.
        const registerStake = await stakeBaseline(AUTHOR);

        await registerBtn.click();
        const receiptPanel = page.getByTestId('clause-register-receipt');
        await receiptPanel.waitFor({ state: 'visible', timeout: 60000 });
        await expect(
            page.getByTestId('receipt-clause-id'),
            'the receipt names the registered clause id',
        ).toHaveText(CLAUSE_ID);
        await expect(receiptPanel, 'the receipt states the clause key the chain registered').toContainText(idHash);

        // Value leg (register): the registration event from strictly after the
        // pre-click head (pattern 17), its tx receipt for the exact gas.
        const { key: registeredKey, gas: registerGas, receipt: registerReceipt } = await registerStake.expectDeposited(CLAUSE_KIND, {
            one: 'exactly one Registered for the author this run', paid: 'author paid exactly deposit + gas',
        });
        expect(registeredKey.toLowerCase(), 'the registration names the key of the pinned spec').toBe(idHash.toLowerCase());
        test.info().annotations.push({
            type: 'Registered',
            description: `clause=${CLAUSE_ID} idHash=${idHash} deposit=${registerStake.deposit} gas=${registerGas} tx=${registerReceipt.transactionHash}`,
        });

        // ── INVENTORY REACTION (the CTA's round-trip promise): the live
        //    registry explorer — Registered events → IPFS specs — now
        //    lists the new clause under its article, no rebuild, no bundled
        //    copy. ──
        await page.goto('/registries?family=clauses&e2e=devnet', { waitUntil: 'domcontentloaded' });
        const inventoryRow = page.locator(`#clause-${idHash}`);
        await expect(
            inventoryRow,
            'the just-registered clause appears in the live inventory',
        ).toBeVisible({ timeout: 60000 });
        await expect(
            inventoryRow.locator('xpath=ancestor::ul[1]/preceding-sibling::h3[1]'),
            "the clause is grouped under its spec's block.design.article",
        ).toHaveText('attestations');

        // ── COMPOSE: author a process design carrying the new clause on the real
        //    canvas (the drawer surfaces it from the live registry), publish. ──
        // The designer composes the commerce clause, as any clause.
        const slug = await publishSingleOrderDesign(page, {
            name: `Authored-clause process design ${runNonce}`,
            summary: 'Clause-authoring coverage: an order composing the UI-registered clause.',
            description: `Single-node process design carrying ${CLAUSE_ID}.`,
        }, async () => {
            const drawerClause = registryClause(page, idHash);
            await expect(
                drawerClause,
                'the drawer surfaces the UI-registered clause from the live registry',
            ).toHaveCount(1, { timeout: 20000 });
            await drawerClause.check();
        });

        // ── BIND: onboard the dedicated member, unbind-all then bind THIS
        //    run's process design (self-contained on the persisted devnet). ──
        await onboardSeller(page, {
            wallet: SELLER,
            name: 'Clause Authoring Seller',
            specialty: 'clause-authoring coverage',
            geohash: '9q8yyk8yu',
            slugs: [slug],
            only: true,
            product: { name: 'Authored item', price: '1' },
        });

        // ── COMMIT: the author-as-buyer orders from the bound seller, signs,
        //    relays; the seller accepts. This context witnesses the agreement
        //    at checkout — the reclaim gate below verifies THROUGH it. ──
        const committedBefore = (await committedOrders(AUTHOR)).length;
        const balances = await tradeBalances(AUTHOR, SELLER);
        // Every order goes sealed to its recipient's published key: each wallet
        // this run sends an order to publishes one first, in this context.
        await publishSealingKeys(page, [SELLER]);
        await openCheckout(page, AUTHOR, SELLER);
        // The probe clause's one field names no filler, so the buyer fills it.
        await page.locator(`[data-testid^="checkout-field-"][data-testid$="-${idHash}-probeStage-probe-opened"]`).check();
        await placeOrder(page);
        await confirmPreview(page);
        await sendSealed(page);

        await acceptNextOrder(page, SELLER);

        const queryCommitted = () => committedOrders(AUTHOR);
        const event = await nextCommitted(queryCommitted, committedBefore, 'a new OrderCommitted lands on-chain');
        expect(event.args.seller?.toLowerCase(), 'committed against the bound seller').toBe(SELLER.toLowerCase());
        const processId = event.args.processId!;
        const payment = event.args.payment!;

        // Value leg (commit): the asymmetric bonds actually locked.
        await balances.expectBonded(event.args);

        // ── GATE, BLOCKED: back on /clauses/register as the author — the
        //    reclaim row for THIS run's idHash shows the button disabled,
        //    reason naming the ONE verified in-flight trade (the clause gate
        //    counts committed-unresolved ORDERS composing the clause). ──
        /** The reclaim row of this run's clause, once the page it is on has loaded. */
        const reclaimRowOf = async () => {
            await waitForConnected(page);
            const row = page.getByTestId(`clause-reclaim-row-${idHash}`);
            await row.waitFor({ state: 'visible', timeout: 60000 });
            return row;
        };
        await gotoAsWallet(page, AUTHOR, '/clauses/register?e2e=devnet');
        await expectReclaimHeldInFlight((await reclaimRowOf()).getByTestId('clause-withdraw-button'));

        // ── RESOLVE (buyer dominance, atomic): the author-as-buyer resolves the
        //    process through the UI. ──
        await resolveProcess(page, AUTHOR, processId);

        // Value leg (full cycle): net positions, escrow back to baseline.
        await balances.expectSettled(payment);

        // ── GATE, OPEN: every composed trade resolved → the reclaim enables.
        //    Foreign in-flight orders (other specs' unresolved processes on the
        //    persisted devnet) are party-private → the caveat renders iff such
        //    orders exist — informational, never blocking. Determined out of
        //    band from the same chain state the gate reads (the clause gate
        //    counts ORDERS, so the condition is per-order). ──
        await gotoAsWallet(page, AUTHOR, '/clauses/register?e2e=devnet');
        const rowAfter = await reclaimRowOf();
        const reclaimBtnAfter = rowAfter.getByTestId('clause-withdraw-button');
        await expect(
            reclaimBtnAfter,
            'every composed trade resolved → the reclaim is enabled',
        ).toBeEnabled({ timeout: 60000 });

        await expectForeignInFlightCaveat(rowAfter.getByTestId('clause-withdraw-caveat'), 'order');

        // ── RECLAIM + VALUE LEG: click; DepositWithdrawn lands for this run's
        //    idHash; the registry escrow drops by exactly the deposit and the
        //    author's ETH rises by exactly deposit − gas. ──
        const reclaimStake = await stakeBaseline(AUTHOR);

        await reclaimBtnAfter.click();
        await expect(
            reclaimBtnAfter,
            'the affordance reflects the reclaim (stake reclaimed)',
        ).toHaveText('Stake reclaimed', { timeout: 60000 });
        await expect(reclaimBtnAfter).toBeDisabled();

        // The event, from strictly after the pre-click head (pattern 17),
        // keyed by THIS run's clause key (the event's indexed key topic).
        const { gas: withdrawGas, receipt: withdrawReceipt } = await reclaimStake.expectReclaimed(
            CLAUSE_KIND, idHash, 'author received exactly the deposit minus gas',
        );
        test.info().annotations.push({
            type: 'DepositWithdrawn',
            description: `clause=${CLAUSE_ID} idHash=${idHash} deposit=${reclaimStake.deposit} gas=${withdrawGas} tx=${withdrawReceipt.transactionHash}`,
        });

        // ── DE-SURFACE REFLECTION: a fresh read of the page derives the
        //    withdrawn state from the chain (the DepositWithdrawn fold), not
        //    session state. ──
        await page.reload({ waitUntil: 'domcontentloaded' });
        const reloadedRow = await reclaimRowOf();
        await expect(
            reloadedRow.getByTestId(`clause-reclaim-state-${idHash}`),
            'the row state is chain-derived: stake reclaimed',
        ).toHaveText('stake reclaimed', { timeout: 30000 });
        const reloadedBtn = reloadedRow.getByTestId('clause-withdraw-button');
        await expect(reloadedBtn).toHaveText('Stake reclaimed', { timeout: 15000 });
        await expect(reloadedBtn).toBeDisabled();
    });
});
