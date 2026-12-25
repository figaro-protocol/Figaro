/**
 * tradelensScenario.ts — the Tradelens genesis scenario's shared vocabulary,
 * used by BOTH legs of the e2e pair (scenario-tradelens author/publish/sign;
 * tradelens-runtime accept/witness/resolve). The decided composition lives in
 * the project_tradelens_processDesign memory; /papers/after-tradelens is
 * narrative, never spec.
 *
 * Wallets: buyer = anvil[14]; the six sellers (anvil[41..46], this
 * scenario's own) re-assert their profiles idempotently each run. The shipper's binding designates the five sub-order co-sellers
 * — the per-clause commit-order cursor maps merchant-process →
 * [inspector, forwarder, customs] and courier-process → [carrier, inland].
 */
import { expect } from '@playwright/test';
import type { Page, Locator } from '@playwright/test';
import { mnemonicToAccount } from 'viem/accounts';
import { type Hex } from 'viem';
import {
    discoverAnchoredProcessDesigns, designerPinnedToken, memberProfileBindings, keyOf, anchoredProcessDesignHash, isBindingOf, publishSealingKeys, pinnedCatalogOf, confirmAgreementPreviews,
    checkoutField,
} from './devnet-helpers';
import { ANVIL_ACCOUNTS, ANVIL_KEYS, ANVIL_MNEMONIC } from '../anvilAccounts';
import { openCheckout, placeOrder, sendSealed, seedOneItemSeller } from './devnet-steps';

const key = (i: number) => mnemonicToAccount(ANVIL_MNEMONIC, { addressIndex: i });

export const TRADELENS_BUYER = ANVIL_ACCOUNTS[14] as Hex;
// anvil[41..46] — the six sellers, dedicated to this scenario: each holds a
// member profile the scenario writes, and a wallet another spec also
// registered would have its profile replaced by whichever spec ran last.
const SELLER_INDEX = { shipper: 41, inspector: 42, forwarder: 43, carrier: 44, customs: 45, inland: 46 } as const;
export const SHIPPER = key(SELLER_INDEX.shipper);
export const INSPECTOR = key(SELLER_INDEX.inspector);
export const FORWARDER = key(SELLER_INDEX.forwarder);
export const CARRIER = key(SELLER_INDEX.carrier);
export const CUSTOMS = key(SELLER_INDEX.customs);
export const INLAND = key(SELLER_INDEX.inland);

/** The scenario's clauses by the names their specs carry. */
const CLAUSE_NAMES = {
    cargo: 'figaro-cargo',
    incoterms: 'figaro-incoterms',
    custody: 'figaro-chain-of-custody',
    acceptance: 'figaro-acceptance-criteria',
    law: 'figaro-applicable-law',
    kleros: 'figaro-arbitration-kleros',
    geo: 'figaro-geolocation',
    merchant: 'figaro-merchant-process',
    courier: 'figaro-courier-process',
    coldChain: 'figaro-cold-chain',
    emissions: 'figaro-emissions',
    freightClass: 'figaro-freight-class',
    handoff: 'figaro-handoff',
    proximity: 'figaro-proximity-policy',
    consent: 'figaro-consent',
} as const;

/** The scenario's clause KEYS — each read locates its key by name over the
 *  specs `primeRegisteredClauseSpecs` loaded from the chain (prime first). */
export const C = Object.defineProperties(
    {} as Record<keyof typeof CLAUSE_NAMES, Hex>,
    Object.fromEntries(Object.entries(CLAUSE_NAMES).map(([role, name]) => [
        role, { get: () => keyOf(name), enumerable: true },
    ])),
);

/** Catalog prices per seller — fixed items; the chain total is their sum.
 *  COMMIT order (root first, then topological): shipper, inspector,
 *  forwarder, carrier, customs, inland. */
export const PRICES = {
    shipper: '7', inspector: '0.1', forwarder: '0.3',
    carrier: '0.6', customs: '0.2', inland: '0.25',
} as const;
export const COMMIT_ORDER: Array<{ who: { address: Hex }; label: keyof typeof PRICES }> = [
    { who: SHIPPER, label: 'shipper' },
    { who: INSPECTOR, label: 'inspector' },
    { who: FORWARDER, label: 'forwarder' },
    { who: CARRIER, label: 'carrier' },
    { who: CUSTOMS, label: 'customs' },
    { who: INLAND, label: 'inland' },
];
export const DEVICE = { lat: 51.9244, lon: 4.4777, destination: 'u15pk4' } as const;

/** THE SHAPE — how every consumer recognizes the process design on-chain without a
 *  slug: exactly six orders, one composing BOTH cold-chain AND
 *  chain-of-custody (the reefer carrier — no other anchored process design does),
 *  and no token pinned by its designer (`designerPinnedToken`: a twin
 *  gated by another token would share the rest of the shape). */
export async function findTradelensProcessDesign(): Promise<string | undefined> {
    const processDesigns = await discoverAnchoredProcessDesigns();
    return processDesigns.find((t) =>
        t.agreements.length === 6
        && designerPinnedToken(t) === undefined
        && t.agreements.some((o) => {
            const clauses = Object.keys(o.clauses ?? {});
            return clauses.includes(C.coldChain) && clauses.includes(C.custody);
        }),
    )?.slug;
}

/** Apply an action to EVERY order's control for a clause-field — several
 *  Tradelens orders share handoff/proximity/geolocation. */
async function forEachCheckoutField(
    page: Page,
    clauseKey: Hex,
    fieldPath: string,
    action: (control: Locator) => Promise<void>,
) {
    const controls = page.locator(`[data-testid^="checkout-field-"][data-testid$="-${clauseKey}-${fieldPath}"]`);
    const n = await controls.count();
    expect(n, `at least one checkout control for ${clauseKey}.${fieldPath}`).toBeGreaterThan(0);
    for (let i = 0; i < n; i++) await action(controls.nth(i));
}

/** The buyer's transaction particulars — every general-clause fill the
 *  six-order chain needs (process designs arrive value-free; catalog-sourced
 *  cargo/cold-chain/freight-class values fold from the items, never here). */
async function fillTradelensCheckout(page: Page): Promise<void> {
    await checkoutField(page, C.incoterms, 'incotermsRule-CIF').check();
    await checkoutField(page, C.incoterms, 'incotermsNamedPlace').fill('Port of Rotterdam');
    await checkoutField(page, C.custody, 'custodyScheme')
        .fill('ISO 17712 high-security bolt seal on ISO 6346 container');
    await checkoutField(page, C.acceptance, 'acceptanceBasis')
        .fill('AQL 2.5 per ISO 2859-1 against PO 4711');
    // Dispute resolution is the BUYER's choice at checkout, once for every
    // agreement of the process: a compact law TAG (the spec's format pattern —
    // the jurisdiction label, not prose), the forum, and the Kleros subcourt;
    // each is required once the designer composed the clause. The
    // property-transfer clause is designer-filled (design.fills) — nothing
    // for the buyer to fill there.
    await checkoutField(page, C.law, 'applicableLaw').fill('England-Wales');
    await checkoutField(page, C.law, 'forum').fill('LCIA-arbitration');
    await checkoutField(page, C.kleros, 'klerosCourt-general').check();
    // The emissions methodology is committed at signing by the parties — not
    // catalog-sourced (no block.checkout.catalogueFills on the spec).
    await forEachCheckoutField(page, C.emissions, 'standard', (c) => c.fill('EN 16258'));
    await forEachCheckoutField(page, C.handoff, 'handoff-face-to-face', (c) => c.check());
    await forEachCheckoutField(page, C.proximity, 'bands-zone-wifi', (c) => c.check());
    await forEachCheckoutField(page, C.geo, 'origin-device', (c) => c.click());
    await forEachCheckoutField(page, C.geo, 'origin', async (c) => {
        await expect(c).toHaveValue(/^[0-9b-hj-km-np-z]+$/, { timeout: 10000 });
    });
    await forEachCheckoutField(page, C.geo, 'destination', (c) => c.fill(DEVICE.destination));
    // Second instances (the carrier's custody leg, the inspector's acceptance
    // basis) — fill every remaining required free-text control.
    await forEachCheckoutField(page, C.custody, 'custodyScheme', async (c) => {
        if ((await c.inputValue()) === '') await c.fill('ISO 17712 high-security bolt seal on ISO 6346 container');
    });
    await forEachCheckoutField(page, C.acceptance, 'acceptanceBasis', async (c) => {
        if ((await c.inputValue()) === '') await c.fill('AQL 2.5 per ISO 2859-1 against PO 4711');
    });
}

/**
 * The importer-of-record signs the whole chain: the six sellers publish their
 * sealing keys, the buyer opens the shipper's checkout, fills the particulars,
 * places the order, confirms the six previews and sends the root sealed.
 * `beforeFill` and `afterFill` read the checkout around the fill.
 */
export async function signTradelensChain(page: Page, read: { beforeFill?: () => Promise<void>; afterFill?: () => Promise<void> } = {}): Promise<void> {
    // Every order goes sealed to its recipient's published key: each wallet
    // this run sends an order to publishes one first, in this context.
    await publishSealingKeys(page, [...COMMIT_ORDER.map((c) => c.who.address)]);
    await openCheckout(page, TRADELENS_BUYER, SHIPPER.address);
    await read.beforeFill?.();
    await fillTradelensCheckout(page);
    await read.afterFill?.();
    await placeOrder(page);
    try {
        await confirmAgreementPreviews(page, 6);
    } catch (cause) {
        // The sign gate rejects silently into a transient toast — surface
        // whatever error text the page holds before rethrowing.
        const alerts = await page.locator('[role="alert"], [data-testid*="error"]').allTextContents();
        const modalOpen = await page.getByTestId('agreement-preview-modal').isVisible().catch(() => false);
        console.log(`[tradelens][stall] modalOpen=${modalOpen} alerts=${JSON.stringify(alerts)}`);
        throw cause;
    }
    // Sub-orders auto-relay at sign; the ROOT relays from the share panel.
    await sendSealed(page);
}

/** Onboard + bind the six sellers (idempotent re-assert): pinned catalog
 *  per seller (cargo master data on the shipper's ITEM — the fold channel;
 *  catalog-sourced cold-chain + freight-class on the carrier's), the
 *  shipper's binding carrying the five co-seller designations. */
export async function seedTradelensSellers(slug: string): Promise<void> {
    const processDesignHash = await anchoredProcessDesignHash(slug);
    const seed = (
        who: { address: Hex }, keyIndex: number, name: string, itemName: string, price: string,
        itemProps?: Record<string, unknown>,
        coSellerBindings: Array<{ clauseKey: Hex; addresses: string[] }> = [],
    ) => seedOneItemSeller(ANVIL_KEYS[keyIndex] as Hex, {
        name,
        description: `${name} — seeded by the Tradelens scenario pair`,
        item: {
            id: `tradelens-${itemName.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
            name: itemName,
            description: `${itemName} — Tradelens scenario`,
            price,
            category: 'freight',
            image: '🚢',
            ...(itemProps ?? {}),
        },
        symbol: 'MOCK',
        bindingId: `tradelens-${who.address.slice(2, 8).toLowerCase()}`,
        processDesignHash,
        coSellerBindings,
    });

    const conformant = async (): Promise<boolean> => {
        const bindings = await memberProfileBindings(SHIPPER.address as Hex);
        const b = bindings.find((x) => isBindingOf(x, processDesignHash));
        if (!b || !(b.coSellerBindings ?? []).some((cb) => cb.clauseKey.toLowerCase() === C.merchant && cb.addresses.length === 3)) return false;
        // The cargo master data must ride the ITEM level (massGrams/volumeMl)
        // — the channel figaro-cargo folds from; a clauseValues copy does NOT
        // fold. Re-seed a stale catalog.
        const { catalog } = await pinnedCatalogOf<{ items?: Array<{ massGrams?: number }> }>(SHIPPER.address as Hex);
        return (catalog?.items ?? []).some((i) => (i.massGrams ?? 0) > 0);
    };

    if (await conformant()) return;
    await seed(SHIPPER, SELLER_INDEX.shipper, 'Meridian Exports', 'Containerized cargo (invoice)', PRICES.shipper,
        { massGrams: 12_000_000, volumeMl: 33_000_000 },
        [
            { clauseKey: C.merchant, addresses: [INSPECTOR.address, FORWARDER.address, CUSTOMS.address] },
            { clauseKey: C.courier, addresses: [CARRIER.address, INLAND.address] },
        ]);
    await seed(INSPECTOR, SELLER_INDEX.inspector, 'Veritas Inspection', 'Pre-shipment inspection', PRICES.inspector);
    await seed(FORWARDER, SELLER_INDEX.forwarder, 'Atlas Forwarding', 'Freight coordination', PRICES.forwarder);
    await seed(CARRIER, SELLER_INDEX.carrier, 'Boreal Lines', 'Reefer ocean freight', PRICES.carrier, {
        clauseValues: {
            [C.coldChain]: { tempClass: 'refrigerated', tempMinC: 2, tempMaxC: 8, recordingIntervalSeconds: 900 },
        },
    });
    await seed(CUSTOMS, SELLER_INDEX.customs, 'Portside Customs Agents', 'Customs entry filing', PRICES.customs);
    await seed(INLAND, SELLER_INDEX.inland, 'Delta Drayage', 'Destination drayage', PRICES.inland, {
        clauseValues: {
            [C.freightClass]: { nmfcClass: '85' },
        },
    });
    await expect.poll(conformant, {
        timeout: 60000, message: "the shipper's pinned profile carries the binding + five designations + the item-level cargo master data",
    }).toBe(true);
}
