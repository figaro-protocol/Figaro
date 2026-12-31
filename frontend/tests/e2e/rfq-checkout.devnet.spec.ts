/**
 * rfq-checkout.devnet.spec.ts — THE RFQ LEG AT CHECKOUT: the candidates author
 * the price, end to end, UI on every wallet.
 *
 * The SAME delivery process design and cast as dispatch-race — the merchant binds
 * with no courier designation — resolved by REQUEST FOR QUOTES instead of the
 * posted-price race: the buyer names a CEILING, every priceable candidate
 * receives an unsigned draft priced AT that ceiling with the priced fields
 * derived from the built agreement (spec-routed, no clause named), and each
 * courier names their OWN price on their /sign page. The counter-draft is
 * verified by RECONSTRUCTION (the buyer's own draft re-priced at the quote
 * must reproduce it hash-for-hash), the cheapest quote wins, and the commit
 * lands at the QUOTED figure — not the ceiling, not the posted price.
 *
 * Posted catalog prices (2 and 3 MOCK) serve ONLY as the candidate filter
 * here; the couriers quote 2.5 and 4 — the winner's committed payment is 2.5,
 * proving the quote, not the catalog, set the figure. The losing quoter
 * nets exactly zero.
 *
 * Cast: buyer anvil[14] · merchant anvil[6] (Aurora) · couriers anvil[27]/[28]
 * (re-seeded by dispatch-race's idempotent seeder — shared shape, same cast).
 *
 * No evmSnapshot/evmRevert — devnet is a mainnet rehearsal.
 * Requires Anvil + ./scripts/deploy-local.sh + populate-test-data + Kubo + :3100.
 */
import { test, expect } from './devnet-multi-test';
import { parseUnits, type Hex } from 'viem';
import {
    confirmAgreementPreviews, publishSealingKeys, standAtDeliveryDevice,
} from './devnet-helpers';
import { ANVIL_ACCOUNTS, ANVIL_KEYS } from '../anvilAccounts';
import { committedOrders, mintTestTokens, placeOrder, resolveProcess, seedCourier, sendSealed, ensureDeliveryBound, openAuditFinancials, answerDraftInTab, closeRace, submitReadyOrder, processBalances, openRace, expectReplied, acceptCommitted } from './devnet-steps';


const BUYER = ANVIL_ACCOUNTS[14] as Hex;
const MERCHANT = ANVIL_ACCOUNTS[6] as Hex;
const COURIER_CHEAP = ANVIL_ACCOUNTS[27] as Hex; // will QUOTE 2.5
const COURIER_DEAR = ANVIL_ACCOUNTS[28] as Hex;  // will QUOTE 4
const CEILING = '5';
const CHEAP_QUOTE = '2.5';
const DEAR_QUOTE = '4';

test.describe('RFQ AT CHECKOUT — the candidates author the price (devnet)', () => {
    test.setTimeout(480_000);

    test('ceiling → two quotes on /sign → reconstruction-verified cheapest commits at the QUOTE → loser nets zero', async ({ page }) => {
        await standAtDeliveryDevice(page);

        // ── GATES shared with dispatch-race (all idempotent): the process design,
        //    Aurora's undesignated binding, the two couriers, funding. ──
        const { deliverySlug, deliveryHash } = await ensureDeliveryBound(page, MERCHANT);
        await seedCourier(ANVIL_KEYS[27], 'Race Courier (cheap)', '2', deliveryHash);
        await seedCourier(ANVIL_KEYS[28], 'Race Courier (dear)', '3', deliveryHash);
        await mintTestTokens([BUYER, COURIER_CHEAP, COURIER_DEAR], parseUnits('1000', 18));

        const queryCommitted = () => committedOrders(BUYER);
        const committedBefore = (await queryCommitted()).length;
        const balances = await processBalances(BUYER, {
            'the merchant': MERCHANT, 'the winning quoter': COURIER_CHEAP, 'the losing quoter': COURIER_DEAR,
        });

        // Every order goes sealed to its recipient's published key: each wallet
        // this run sends an order to publishes one first, in this context.
        await publishSealingKeys(page, [MERCHANT, COURIER_CHEAP, COURIER_DEAR]);
        // ── CHECKOUT: cart → the unbound node → REQUEST QUOTES at a ceiling. ──
        // Drafts go to every priceable candidate at the CEILING; unreplied
        // rows show no figure (a ceiling is not a quote).
        const [cheapRow, dearRow] = await openRace(page, {
            buyer: BUYER, merchant: MERCHANT, slug: deliverySlug, candidates: [COURIER_CHEAP, COURIER_DEAR],
            start: async () => {
                await page.getByTestId('quote-ceiling-input').fill(CEILING);
                await page.getByTestId('quote-start').click();
            },
        });
        expect(BigInt((await cheapRow.getAttribute('data-payment'))!), 'drafts carry the ceiling before any quote')
            .toBe(parseUnits(CEILING, 18));

        // ── Each courier names THEIR price on their own /sign tab. ──
        const quoteAs = (courier: Hex, quote: string, label: string) => answerDraftInTab(page, courier, 'btn-quote-return', {
            message: `${label}: authorize-or-quote renders`,
            beforeAct: async (tab) => {
                // The ceiling is shown; the courier's figure is their own.
                await expect(tab.getByTestId('quote-ceiling')).toContainText('5', { timeout: 60000 });
                await tab.getByTestId('quote-price-input').fill(quote);
            },
        });
        const cheapTab = await quoteAs(COURIER_CHEAP, CHEAP_QUOTE, 'cheap courier');
        const dearTab = await quoteAs(COURIER_DEAR, DEAR_QUOTE, 'dear courier');

        // ── The quotes land (row payments become the QUOTED figures) and the
        //    buyer takes the best: 2.5 beats 4. ──
        await expectReplied(cheapRow, "the cheap courier's quote lands");
        await expectReplied(dearRow, "the dear courier's quote lands", 30000);
        expect(BigInt((await cheapRow.getAttribute('data-payment'))!), 'the row now carries the QUOTE, not the ceiling')
            .toBe(parseUnits(CHEAP_QUOTE, 18));
        expect(BigInt((await dearRow.getAttribute('data-payment'))!)).toBe(parseUnits(DEAR_QUOTE, 18));
        await closeRace(page, COURIER_CHEAP, 'the cheapest QUOTE wins');

        // ── PLACE: the walk rebuilds at the quoted price and must reproduce
        //    the countersigned struct (digest-asserted); relay commit-ready. ──
        await placeOrder(page);
        await confirmAgreementPreviews(page, 2);
        await sendSealed(page);

        // ── Root accept (merchant), then the winner submits from /orders. ──
        // This browser context relayed one order to this seller: exactly one
        // card, so the accept is this order's (a strict locator).
        const rootEvent = await acceptCommitted(page, BUYER, MERCHANT, committedBefore, 'the root committed against the merchant', { only: true, landed: 'the root commits' });
        const processId = rootEvent.args.processId!;
        await balances.expectBonded(rootEvent.args);

        await submitReadyOrder(cheapTab, COURIER_CHEAP, { only: true });
        await expect.poll(async () => (await queryCommitted()).length, {
            timeout: 90000, message: "the winner's submit lands the quoted order on-chain",
        }).toBe(committedBefore + 2);

        // THE scenario asserts: committed at the QUOTE — not the ceiling, not
        // the posted catalog price — to the quoting winner, same process.
        const courierEvent = (await queryCommitted())[committedBefore + 1];
        expect(courierEvent.args.processId).toBe(processId);
        expect(courierEvent.args.seller?.toLowerCase(), 'the committed seller is the winning QUOTER')
            .toBe(COURIER_CHEAP.toLowerCase());
        expect(courierEvent.args.payment, 'committed at the QUOTED 2.5 — the candidate authored the price')
            .toBe(parseUnits(CHEAP_QUOTE, 18));
        // The buyer bonded on the quoted totals, not the ceiling.
        await balances.expectBonded(courierEvent.args);

        // ── RESOLVE + resolution: winner earns the quote; the losing quoter
        //    is bit-identically untouched. ──
        await resolveProcess(page, BUYER, processId);
        await balances.expectSettled();

        // ── AUDIT: a market-formed process is an ORDINARY process to the
        //    audit — the chain records only the winning pair, so the
        //    financials render one statement per seller (merchant + the
        //    quoting winner) plus the consolidation, exactly as any process.
        //    The losing quote left nothing to audit — by design. ──
        await openAuditFinancials(page, processId);
        await expect(page.getByTestId('financials-view'), 'the quoted process renders full financials').toBeVisible({ timeout: 30000 });
        await expect(
            page.locator('[data-testid="document-financial-statements-seller"]'),
            'one financial statement per seller — the merchant and the QUOTING winner',
        ).toHaveCount(2, { timeout: 30000 });

        await cheapTab.close();
        await dearTab.close();
    });
});
