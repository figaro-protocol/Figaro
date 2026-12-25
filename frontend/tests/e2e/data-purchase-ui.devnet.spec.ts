/**
 * data-purchase-ui.devnet.spec.ts
 *
 * THE DATA MARKET, BOTH ENDS THROUGH THE UI (value legs). A member that both
 * flies aerial surveys and buys them monetizes the records those trades
 * co-produce, from BOTH postures, and it authors that offer the way any member
 * does — through the wizard, never a seeded document:
 *
 *   Sell through → binds the survey process design (it sells surveys) and the
 *                  data-stream-subscription reference (how its data is
 *                  delivered).
 *   Buy through  → subscribes the survey process design (it also buys surveys).
 *   Catalog    → lists one DATA-PRODUCT item per side it traded on: what each
 *                  sells and on which terms are the data-license clause's own
 *                  fields on the item. The license terms are CATALOG-AUTHORED
 *                  (figaro-data-license declares checkout.catalogueFills, so
 *                  the fold — not the buyer's keyboard — carries
 *                  scope/access/redistribution into the agreement both sign).
 *
 * What the wizard published is then read OUT-OF-BAND (chain → IPFS), never
 * from the screen that claims to have written it.
 *
 * A data buyer then walks the ordinary UI end to end, once per posture:
 * /s/view (the data product, orderable) → cart →
 * checkout (the buyer picks the data-stream process design; NO data-license fields
 * rendered; the folded scope is visible in the pre-sign preview) → sign +
 * relay → the data-selling member accepts on /orders → commit (bond deltas
 * asserted from chain) → the buyer resolves → net positions asserted from
 * chain. Depends on populate-test-data (clauses + reference process designs
 * anchored).
 */
import { deriveProcessDesignSlug } from '@/lib/shared/processDesign';
import type { Page } from '@playwright/test';
import { test, expect, gotoAsWallet, ANVIL_ACCOUNTS } from './devnet-multi-test';
import { parseEther, type Hex } from 'viem';
import {
    discoverAnchoredProcessDesigns, latestMemberProfileURI, referenceProcessDesignSlug, resolveIpfsURI, keyOf, primeRegisteredClauseSpecs, publishSealingKeys, checkoutField,
} from './devnet-helpers';
import { mintTestTokens, placeOrder, resolveProcess, sendSealed, tradeBalances, nextCommitted, openSellerPage, cartToCheckout, committedOrders, confirmPreview, acceptNextOrder } from './devnet-steps';

// anvil[0] — the fixture's default buyer.
const DATA_BUYER = ANVIL_ACCOUNTS[0] as Hex;
// Dedicated wallet of the data-selling member — an index no other spec registers.
const DATA_SELLER = ANVIL_ACCOUNTS[32] as Hex;

// The member's own input data: its identity, and the two data products it
// prices. The license terms are the record owner's offer, written on the item
// and folded into the agreement at checkout.
const MEMBER = { name: 'Skyline Data', specialty: 'survey flights; survey records licensed onward', geohash: '9q8yyk8yu' } as const;
let RECORD_CLAUSE: Hex;
let LICENSE_CLAUSE: Hex;
test.beforeAll(async () => {
    // Clause KEYS, located by the names their specs carry over the specs the
    // chain registered — never a hardcoded key.
    await primeRegisteredClauseSpecs();
    RECORD_CLAUSE = keyOf('figaro-geolocation');
    LICENSE_CLAUSE = keyOf('figaro-data-license');
});
const LICENSE = {
    licenseScope: 'Aerial-survey flight records, rolling stream',
    purpose: 'Route analytics',
    access: 'stream',
    redistribution: 'prohibited',
} as const;
// The SELLER-posture copy of the same trades — the member also sells the
// records it co-produced as the surveys' SELLER, as a one-time snapshot.
const LICENSE_SELLER = {
    licenseScope: 'Aerial-survey archive, one-time snapshot',
    purpose: 'Archive study',
    access: 'snapshot',
    redistribution: 'prohibited',
} as const;
const PRODUCTS = [
    { posture: 'buyer', name: 'Flight records — live stream', price: '2', license: LICENSE,
      description: 'The survey flight records this wallet co-produced as a buyer, licensed onward as a stream.' },
    { posture: 'seller', name: 'Survey archive — snapshot', price: '3', license: LICENSE_SELLER,
      description: 'The survey records this wallet co-produced as a seller, licensed as a one-time snapshot.' },
] as const;

interface PublishedDataMember {
    /** The slugs derived from the bound process designs' process design hashes. */
    bindings: string[];
    subscriptions: string[];
    items: Array<{ id: string; name: string; price: string; clauseValues?: Record<string, Record<string, unknown>> }>;
}

/** The member's CURRENT published profile and catalog, read out-of-band:
 *  the latest registry event for the wallet → the pinned profile → the pinned
 *  catalog. Null when the wallet has published nothing. */
async function readPublishedDataMember(): Promise<PublishedDataMember | null> {
    const latest = await latestMemberProfileURI(DATA_SELLER);
    if (!latest) return null;
    const fetchPinned = async (uri: string) => (await fetch(resolveIpfsURI(uri))).json();
    const profile = await fetchPinned(latest);
    const catalog = profile.catalogURI ? await fetchPinned(profile.catalogURI) : { items: [] };
    return {
        // A binding names its process design by the full process design hash; the
        // slug it is compared under is derived from it.
        bindings: ((profile.processDesignBindings ?? []) as Array<{ processDesignHash: `0x${string}` }>).map((b) => deriveProcessDesignSlug(b.processDesignHash)),
        subscriptions: ((profile.buyerProcessDesigns ?? []) as Array<{ processDesignHash: string }>).map((s) => s.processDesignHash),
        items: (catalog.items ?? []) as PublishedDataMember['items'],
    };
}

/** The catalog item whose data-license terms carry this license scope — the data
 *  product is identified by its own clause values, the fields that say what it sells. */
function itemWithScope(p: PublishedDataMember, scope: string) {
    return p.items.find((i) => i.clauseValues?.[LICENSE_CLAUSE]?.licenseScope === scope);
}

/** Whether a published profile is the one this spec's wizard walk writes:
 *  both process designs bound, the survey subscribed, and one data product per
 *  posture carrying its license terms. */
function isTheDataMember(p: PublishedDataMember | null, surveyHash: string, surveySlug: string, streamSlug: string): boolean {
    if (!p) return false;
    return p.bindings.length === 2 && p.bindings.includes(surveySlug) && p.bindings.includes(streamSlug)
        && p.subscriptions.includes(surveyHash)
        && !!itemWithScope(p, LICENSE.licenseScope) && !!itemWithScope(p, LICENSE_SELLER.licenseScope);
}

/** The member authors its whole offer through the wizard, as its own wallet. */
async function authorDataMemberThroughWizard(page: Page, surveyHash: string, surveySlug: string, streamSlug: string): Promise<void> {
    await gotoAsWallet(page, DATA_SELLER, '/members');
    await page.goto('/members/identity', { waitUntil: 'domcontentloaded' });

    // Identity
    await expect(page.locator('#profile-name')).toBeVisible({ timeout: 30000 });
    await page.locator('#profile-name').fill(MEMBER.name);
    await page.locator('#profile-specialty').fill(MEMBER.specialty);
    await page.locator('#profile-geohash').fill(MEMBER.geohash);
    // An update-mode walk hydrates the tokens the wallet already accepts; the
    // quick-add button is there only while MOCK is not yet in the set.
    const addMock = page.getByRole('button', { name: /\+ MOCK$/ });
    // optional-ui: the quick-add renders only while MOCK is not yet an accepted token
    if (await addMock.isVisible().catch(() => false)) await addMock.click();
    await page.locator('input[name="defaultTokenAddress"]').first().check();
    await page.getByRole('button', { name: /^Next/ }).click();
    await expect(page).toHaveURL(/\/members\/processes/);

    // Sell through: bind EXACTLY the survey (the member sells surveys) and the
    // data-stream reference (how its data is delivered).
    const sellRows = page.locator('[data-testid^="seller-process-design-row-"]');
    await sellRows.first().waitFor({ state: 'visible', timeout: 30000 });
    const checkedSell = page.locator('[data-testid^="seller-process-design-row-"] input[type="checkbox"]:checked');
    while ((await checkedSell.count()) > 0) await checkedSell.first().uncheck();
    for (const slug of [surveySlug, streamSlug]) {
        const row = page.getByTestId(`seller-process-design-row-${slug}`);
        await row.waitFor({ state: 'visible', timeout: 30000 });
        await row.locator('input[type="checkbox"]').first().check();
    }
    await page.getByRole('button', { name: /^Next/ }).click();
    await expect(page).toHaveURL(/\/members\/buyer/);

    // Buy through: subscribe EXACTLY the survey (the member also buys them).
    const buyRows = page.locator('[data-testid^="buyer-process-design-row-"]');
    await buyRows.first().waitFor({ state: 'visible', timeout: 30000 });
    const checkedBuy = page.locator('[data-testid^="buyer-process-design-row-"] input[type="checkbox"]:checked');
    while ((await checkedBuy.count()) > 0) await checkedBuy.first().uncheck();
    await page.getByTestId(`buyer-process-design-row-${surveySlug}`).locator('input[type="checkbox"]').first().check();
    await page.getByRole('button', { name: /^Next/ }).click();
    await expect(page).toHaveURL(/\/members\/catalog/);

    // Catalog: one data product per posture; the license terms, which say what
    // each sells, are authored on the item.
    const names = page.locator('[id^="item-"][id$="-name"]');
    await names.first().waitFor({ state: 'visible', timeout: 30000 });
    while ((await names.count()) < PRODUCTS.length) {
        await page.getByRole('button', { name: /\+ Add item/ }).click();
    }
    for (const [i, product] of PRODUCTS.entries()) {
        const prefix = ((await names.nth(i).getAttribute('id')) ?? '').replace(/-name$/, '');
        expect(prefix, 'the item row carries its id').toMatch(/^item-/);
        await page.locator(`[id="${prefix}-name"]`).fill(product.name);
        await page.locator(`[id="${prefix}-description"]`).fill(product.description);
        await page.locator(`[id="${prefix}-price"]`).fill(product.price);
        await page.locator(`[id="${prefix}-category"]`).fill('data');
        const license = `${prefix}-clause-${LICENSE_CLAUSE}`;
        await page.getByTestId(`${license}-licenseScope`).fill(product.license.licenseScope);
        await page.getByTestId(`${license}-purpose`).fill(product.license.purpose);
        await page.getByTestId(`${license}-access-${product.license.access}`).check();
        await page.getByTestId(`${license}-redistribution-${product.license.redistribution}`).check();
    }
    await page.getByRole('button', { name: /^Next/ }).click();
    await expect(page).toHaveURL(/\/members\/agents/);
    await page.getByRole('button', { name: /^Next/ }).click();
    await expect(page).toHaveURL(/\/members\/endpoints/);
    await page.getByRole('button', { name: /^Next/ }).click();
    await page.waitForURL(/\/members\/review/, { timeout: 30000 });
    await page.getByTestId('review-confirm-publish').click();
    await expect(page.getByRole('heading', { name: /Registered\.|Profile updated/i })).toBeVisible({ timeout: 60000 });
}

/** The data-selling member, published as this spec needs it. A member
 *  registers once and persists: the wizard is walked only when the wallet's
 *  published profile is not already this one. Returns what the buyer's flow
 *  reads — the delivery process design to pick and each product's item id — taken
 *  from the published catalog, never from the wizard's screen. */
async function ensureDataMember(page: Page): Promise<{ streamSlug: string; itemIds: Record<'buyer' | 'seller', string> }> {
    const anchored = await discoverAnchoredProcessDesigns();
    const surveySlug = referenceProcessDesignSlug('aerial-survey.json');
    const streamSlug = referenceProcessDesignSlug('data-stream-subscription.json');
    const survey = anchored.find((a) => a.slug === surveySlug);
    expect(survey, 'the aerial-survey reference is anchored — run populate-test-data').toBeTruthy();
    expect(anchored.some((a) => a.slug === streamSlug),
        'the data-stream-subscription reference is anchored — run populate-test-data').toBe(true);
    // The data sold: a clause of the survey process design — its flight-record leaf.
    expect(
        survey!.agreements.some((o) => Object.keys(o.clauses ?? {}).includes(RECORD_CLAUSE)),
        'the survey composes the flight-record clause',
    ).toBe(true);
    const surveyHash = survey!.processDesignHash;

    if (!isTheDataMember(await readPublishedDataMember(), surveyHash, surveySlug, streamSlug)) {
        await authorDataMemberThroughWizard(page, surveyHash, surveySlug, streamSlug);
    }

    // ── What the wizard published, read OUT-OF-BAND from chain → IPFS ──
    await expect.poll(
        async () => isTheDataMember(await readPublishedDataMember(), surveyHash, surveySlug, streamSlug),
        { timeout: 30000, message: 'the published profile binds both process designs, subscribes the survey, and lists one data product per posture with its license terms' },
    ).toBe(true);
    const published = (await readPublishedDataMember())!;
    return {
        streamSlug,
        itemIds: { buyer: itemWithScope(published, LICENSE.licenseScope)!.id, seller: itemWithScope(published, LICENSE_SELLER.licenseScope)!.id },
    };
}

test.describe('Buyer-side data sale through the UI (devnet)', () => {
    test.setTimeout(600_000);

    test('both market sides sell: buyer-posture and seller-posture data are discovered, ordered, committed, and resolved', async ({ page }) => {
        const { streamSlug, itemIds } = await ensureDataMember(page);

        // The data seller's bond funding (dedicated index past the mint range).
        await mintTestTokens([DATA_SELLER], parseEther('1000'));

        const queryCommitted = () => committedOrders(DATA_BUYER);

        /** One data product bought through the UI, from the seller's page to
         *  the net positions after the resolve. `words` are the leg's own
         *  messages; `beforeCart` runs on the seller's page once the product
         *  is listed. */
        const buyDataProduct = async (product: typeof PRODUCTS[number], words: {
            listed: string; folded: string; previewed: string; committed: string; priced: string;
        }, beforeCart?: () => Promise<void>) => {
            const itemId = itemIds[product.posture];
            const committedBefore = (await queryCommitted()).length;
            const balances = await tradeBalances(DATA_BUYER, DATA_SELLER);

            // ── DISCOVERY: the data product is an item on the seller's page ──
            await openSellerPage(page, DATA_BUYER, DATA_SELLER);
            await expect(page.getByTestId(`btn-add-${itemId}`), words.listed).toBeVisible({ timeout: 30000 });
            await beforeCart?.();

            // ── CART → CHECKOUT ──
            await cartToCheckout(page, itemId);
            // The member binds two process designs, so the buyer picks: the data is
            // delivered under the data-stream process design.
            await page.getByTestId('select-method').selectOption(streamSlug);

            // The license terms are CATALOG-AUTHORED: checkout renders NO
            // data-license field for the buyer to type into.
            await expect(page.locator(`[data-testid^="checkout-field-"][data-testid*="${LICENSE_CLAUSE}"]`), words.folded).toHaveCount(0);
            // The buyer's transaction particulars: an access window and
            // encrypted delivery of the access credential.
            await checkoutField(page, keyOf('figaro-schedule'), 'windowStart').fill('2026-09-01T09:00');
            await checkoutField(page, keyOf('figaro-schedule'), 'windowEnd').fill('2026-10-01T09:00');
            await checkoutField(page, keyOf('figaro-content-handoff'), 'contentHandoff-encrypted-transfer').check();

            await page.getByTestId('btn-place-order').waitFor({ state: 'visible', timeout: 20000 });
            await placeOrder(page, 'buyer connected + order ready → "Place order"');
            // The pre-sign preview shows the FOLDED license scope — the agreement
            // the buyer signs carries the record owner's terms.
            await confirmPreview(page, (preview) => expect(preview, words.previewed).toContainText(product.license.licenseScope));
            await sendSealed(page);

            // ── THE DATA SELLER ACCEPTS on /orders ──
            await acceptNextOrder(page, DATA_SELLER, {
                onPreview: (preview) => expect(preview, 'the seller counter-signs the same folded terms').toContainText(product.license.licenseScope),
            });

            // ── CHAIN TRUTH: the commit and its bond deltas ──
            const event = await nextCommitted(queryCommitted, committedBefore, words.committed);
            expect(event.args.seller?.toLowerCase(), 'committed against the data seller')
                .toBe(DATA_SELLER.toLowerCase());
            await balances.expectBonded(event.args);

            // ── THE BUYER RESOLVES; net positions are the data sale ──
            await resolveProcess(page, DATA_BUYER, event.args.processId!);
            const payment = event.args.payment!;
            expect(payment, words.priced).toBe(parseEther(product.price));
            await balances.expectSettled(payment);
        };

        // Every order goes sealed to its recipient's published key: each wallet
        // this run sends an order to publishes one first, in this context.
        await publishSealingKeys(page, [DATA_SELLER]);
        await buyDataProduct(PRODUCTS[0], {
            listed: 'the buyer-posture data product is listed and orderable',
            folded: 'license terms are folded from the item, never typed by the buyer',
            previewed: 'the folded license scope is in the signed agreement',
            committed: 'a new OrderCommitted lands on-chain for the data buyer',
            priced: 'the commit carries the buyer-posture product\'s catalog price',
        });

        // ═══ LEG 2 — the SELLER-posture copy through the SAME UI: both market
        // sides sell. Fresh balance baselines; the cart still carries leg 1's
        // item — the persisted cart is cleared only by the member page, and
        // only on a different seller or a self-view, neither of which holds
        // here — so remove it first. ═══
        await buyDataProduct(PRODUCTS[1], {
            listed: 'the seller-posture data product is listed and orderable',
            folded: 'seller-posture license terms are folded from the item too',
            previewed: 'the seller-posture folded scope is in the agreement',
            committed: 'the second OrderCommitted lands on-chain',
            priced: 'the commit carries the seller-posture product\'s catalog price',
        }, async () => {
            const removeLeg1 = page.getByRole('button', { name: 'Remove one Flight records — live stream' });
            await expect(removeLeg1, "the cart still holds leg 1's item after its checkout").toBeVisible({ timeout: 30000 });
            await removeLeg1.click();
            await expect(page.getByTestId(`btn-add-${itemIds.buyer}`), "leg 1's item is out of the cart")
                .toBeVisible({ timeout: 15000 });
        });
    });
});
