/**
 * process-design-withdraw.devnet.spec.ts — the commits==resolves withdraw gate,
 * end to end: a process design's registering wallet must not reclaim the registration stake
 * while a trade composed from the process design is in flight; once every composed
 * trade resolves, the reclaim goes through and the registry refunds exactly
 * the deposit.
 *
 * ONE spec, registeredBy-driven (not a scenario/runtime pair): the subject is the
 * REGISTERED_BY's registration lifecycle — publish (staked intent) → verified
 * in-flight trade blocks → atomic resolve unblocks → reclaim + exact refund.
 * The list of keys' `withdrawDeposit` is once-only per PERMANENT binding, so
 * nothing survives for a runtime spec to consume (the process design ends
 * de-surfaced), and the buyer/seller commit+resolve legs are supporting
 * participants already covered by orders-accept — splitting would duplicate
 * that coverage against a process design that no longer surfaces.
 *
 * Fresh binding per run — the probeProcessDesign nonce, NOT adopt-the-anchored:
 * the once-only withdraw makes an adopted process design non-re-testable (run 2
 * hits AlreadyWithdrawn with the button already "Stake reclaimed"), and
 * withdrawing the SEED process design would de-surface the fixture every other
 * spec consumes. That is exactly flake-pattern 16's sibling rule (a spec
 * that leaves its state AND registers content-addressed clauses or process designs mints a
 * per-run nonce) — publishProbeProcessDesign is the sanctioned shared helper.
 * The slug still comes from the network's answer (the publish receipt);
 * a member binds it through the real wizard reading the registry; the
 * buyer discovers it from the seller page (profile bindings → registry →
 * IPFS). Nothing about the network is hardcoded.
 *
 * The gate is OFF-CHAIN and advisory (the chain carries no composition
 * provenance — the list of keys' withdrawDeposit's own NatSpec): VERIFIED
 * in-flight trades disable the button with the count; agreements this
 * browser context never witnessed are party-private → surfaced as the
 * caveat strip, never blocking. The registering wallet itself buys: one
 * wallet may hold every role, and the pointer to a committed agreement is the
 * witnessing wallet's own, kept under its chain and address
 * (`agreementFetch.ts`), so the gate verifies only an order its own wallet
 * took part in.
 *
 * VALUE LEGS (the chain is the point):
 *   commit  — buyer ↓ buyerBond, seller ↓ sellerBond, FigaroCore escrow ↑ both
 *   resolve — buyer net −payment, seller net +payment, escrow to baseline
 *   reclaim — registry ETH escrow ↓ exactly registrationDeposit;
 *             registeredBy ETH ↑ exactly (deposit − gasUsed×effectiveGasPrice)
 *
 * Requires Anvil + ./scripts/devup.sh (deploy + populate) + Kubo + :3100.
 */
import { test, expect, gotoAsWallet } from './devnet-multi-test';
import { type Hex } from 'viem';
import { mnemonicToAccount } from 'viem/accounts';
import { waitForConnected, publishSealingKeys, onboardSeller, registeredKeys } from './devnet-helpers';
import { publishProbeProcessDesign } from './probeProcessDesign';
import { PROCESS_DESIGN_KIND } from '@figaro-protocol/sdk';
import { deriveProcessDesignSlug } from '@/lib/shared/processDesign';
import { ANVIL_MNEMONIC } from '../anvilAccounts';
import { acceptNextOrder, committedOrders, confirmPreview, openCheckout, placeOrder, resolveProcess, sendSealed, tradeBalances, nextCommitted, stakeBaseline, expectReclaimHeldInFlight, expectForeignInFlightCaveat, fundDevnetWallets } from './devnet-steps';



// anvil[18] — the process design's REGISTERED_BY:
// each run leaves a fresh binding of theirs withdrawn.
const REGISTERED_BY = mnemonicToAccount(ANVIL_MNEMONIC, { addressIndex: 18 }).address as Hex;
// The registering wallet is the buyer: the gate verifies only an order its own
// wallet took part in (the agreement pointer is that wallet's own).
const BUYER = REGISTERED_BY;
// anvil[19] — the seller bound to the per-run probe process design, shared with
// clause-authoring and content-delivery (its profile binding is rewritten every run).
const SELLER = mnemonicToAccount(ANVIL_MNEMONIC, { addressIndex: 19 }).address as Hex;

test.describe('The list of keys (process design kind) withdraw — the commits==resolves gate (devnet)', () => {
    test.setTimeout(360_000);

    test('registeredBy reclaims the stake only after every composed trade resolves; registry refunds exactly the deposit', async ({ page }) => {

        // The registering wallet also bonds as the buyer, so it holds the token.
        await fundDevnetWallets([REGISTERED_BY]);

        // ── PUBLISH (the registeredBy's staked intent): the registeredBy registers a
        //    per-run probe clause and publishes a single-node process design carrying
        //    it through the REAL designer canvas. The nonce guarantees a fresh
        //    binding, so the once-only withdraw is drivable every run. The
        //    slug is the network's answer (publish receipt). ──
        await gotoAsWallet(page, REGISTERED_BY, '/?e2e=devnet');
        const { slug, clauseKey: probeClauseKey } = await publishProbeProcessDesign(page);

        // The binding this run anchors — processDesignHash found by deriving each
        // Registered event's slug (the slug exists nowhere on-chain).
        const registered = await registeredKeys(PROCESS_DESIGN_KIND, { registeredBy: REGISTERED_BY });
        const binding = registered.find((e) => deriveProcessDesignSlug(e.args.key as Hex) === slug);
        expect(binding, 'the publish anchored a binding whose derived slug matches the receipt').toBeTruthy();
        const processDesignHash = binding!.args.key as Hex;

        // ── BIND: onboard the dedicated member through the real wizard — one
        //    catalog item, EXACTLY this run's process design bound (a prior run's
        //    binding is unchecked; its process design is withdrawn → de-surfaced). ──
        await onboardSeller(page, {
            wallet: SELLER,
            name: 'Withdraw Gate Seller',
            specialty: 'withdraw-gate coverage',
            geohash: '9q8yyk8yu',
            slugs: [slug],
            only: true,
            product: { name: 'Gate item', price: '1' },
        });

        // ── COMMIT (the trade that must block the reclaim): buyer orders from
        //    the bound seller, signs, relays; seller accepts on /orders. This
        //    context WITNESSES the agreement at checkout, so the registeredBy's gate
        //    can verify it. ──
        const committedBefore = (await committedOrders(BUYER)).length;
        const balances = await tradeBalances(BUYER, SELLER);

        // Every order goes sealed to its recipient's published key: each wallet
        // this run sends an order to publishes one first, in this context.
        await publishSealingKeys(page, [SELLER]);
        await openCheckout(page, BUYER, SELLER);
        // The probe clause's one field names no filler, so the buyer fills it.
        await page.locator(`[data-testid^="checkout-field-"][data-testid$="-${probeClauseKey}-probeStage-probe-opened"]`).check();
        await placeOrder(page);
        await confirmPreview(page);
        await sendSealed(page);

        // This browser context relayed one order to this seller: exactly one
        // card, so the accept is this order's (a strict locator).
        await acceptNextOrder(page, SELLER, { only: true });

        const queryCommitted = () => committedOrders(BUYER);
        const event = await nextCommitted(queryCommitted, committedBefore, 'a new OrderCommitted lands on-chain');
        expect(event.args.seller?.toLowerCase(), 'committed against the bound seller').toBe(SELLER.toLowerCase());
        const processId = event.args.processId!;
        const payment = event.args.payment!;

        // Value leg (commit): the asymmetric bonds actually locked.
        await balances.expectBonded(event.args);

        // ── GATE, BLOCKED: the registeredBy opens their own published-process-design view.
        //    The reclaim affordance renders (registeredBy-only) but is DISABLED, its
        //    reason naming the ONE verified in-flight trade — the buyer's
        //    unresolved process, verified through this context's witnessed
        //    agreement. ──
        /** The reclaim button of the registeredBy's view page, once the page it is on has loaded. */
        const withdrawButton = async () => {
            await page.getByTestId('process-design-view-page').waitFor({ timeout: 30000 });
            await waitForConnected(page);
            const button = page.getByTestId('view-withdraw-button');
            await button.waitFor({ state: 'visible', timeout: 30000 });
            return button;
        };
        await gotoAsWallet(page, REGISTERED_BY, `/processes/designer/view?slug=${slug}&e2e=devnet`);
        await expectReclaimHeldInFlight(await withdrawButton());

        // ── RESOLVE (buyer dominance, atomic): the buyer resolves the process
        //    through the UI; the trade leaves the in-flight set. ──
        await resolveProcess(page, BUYER, processId);

        // Value leg (full cycle): net positions, escrow back to baseline.
        await balances.expectSettled(payment);

        // ── GATE, OPEN: back on the registeredBy view, the reclaim is enabled. Any
        //    OTHER unresolved processes on the persisted devnet are foreign
        //    (party-private, never witnessed here) → the caveat strip renders
        //    iff such trades exist — informational, never blocking. Determined
        //    out of band from the same chain state the gate reads. ──
        await gotoAsWallet(page, REGISTERED_BY, `/processes/designer/view?slug=${slug}&e2e=devnet`);
        const reclaimBtn = await withdrawButton();
        await expect(
            reclaimBtn,
            'every composed trade resolved → the reclaim is enabled',
        ).toBeEnabled({ timeout: 60000 });

        // Foreign in-flight orders (committed, process unresolved) — the
        // caveat's exact condition. All of OUR orders are resolved, so every
        // remaining in-flight order is foreign to this context.
        await expectForeignInFlightCaveat(page.getByTestId('withdraw-caveat'));

        // ── RECLAIM + VALUE LEG: click; DepositWithdrawn lands; the registry
        //    escrow drops by exactly the deposit and the registeredBy's ETH rises by
        //    exactly deposit − gas (both read from the chain). ──
        const stake = await stakeBaseline(REGISTERED_BY);

        await reclaimBtn.click();
        await expect(
            reclaimBtn,
            'the affordance reflects the reclaim (stakeWithdrawn)',
        ).toHaveText('Stake reclaimed', { timeout: 60000 });
        await expect(reclaimBtn).toBeDisabled();

        // The event, from strictly after the pre-click head (pattern 17),
        // keyed by THIS run's processDesignHash; the registry escrow, exact
        // and gas-free; the registeredBy wallet, exact and gas-accounted (the
        // withdraw is its only transaction between the two reads).
        const { gas: gasCost, receipt } = await stake.expectReclaimed(
            PROCESS_DESIGN_KIND, processDesignHash, 'registeredBy received exactly the deposit minus gas',
        );
        test.info().annotations.push({
            type: 'DepositWithdrawn',
            description: `composition=${processDesignHash} deposit=${stake.deposit} gas=${gasCost} tx=${receipt.transactionHash}`,
        });

        // ── DE-SURFACE REFLECTION: a fresh read of the view page resolves the
        //    binding's withdrawn state from the chain (not local state) — the
        //    button renders "Stake reclaimed", disabled. The binding itself is
        //    permanent; only the stake moved. ──
        await page.reload({ waitUntil: 'domcontentloaded' });
        const reloadedBtn = await withdrawButton();
        await expect(reloadedBtn, 'the withdrawn state is chain-derived, not session state').toHaveText('Stake reclaimed', { timeout: 30000 });
        await expect(reloadedBtn).toBeDisabled();
    });
});
