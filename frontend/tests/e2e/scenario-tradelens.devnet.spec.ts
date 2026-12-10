/**
 * scenario-tradelens.devnet.spec.ts
 *
 * TRADELENS GENESIS ASSEMBLY — the design-canvas scenario leg (families
 * 6 freight + 7 cold-chain/regulated + 10 cross-border + recourse; the
 * decided composition lives in the project_tradelens_assembly memory;
 * /papers/after-tradelens is NARRATIVE, never spec; shared vocabulary in
 * tradelensScenario.ts — the runtime leg consumes the same assembly).
 *
 * Six orders, importer-of-record as root buyer on every one (FigaroCore star):
 *   agreement-0 root  shipper-of-record   cargo, incoterms, chain-of-custody,
 *                                     acceptance-criteria, applicable-law,
 *                                     arbitration-kleros, property-transfer (the three
 *                                     assembly terms), geolocation
 *   agreement-1 p:0   inspection service  merchant-process, acceptance-criteria
 *   agreement-2 p:0   freight forwarder   merchant-process, geolocation
 *   agreement-3 p:2   ocean carrier       courier-process, cold-chain, chain-of-custody,
 *                 (reefer)            emissions, freight-class, handoff,
 *                                     proximity-policy, geolocation
 *   agreement-4 p:3   customs agent       merchant-process, consent (affixed filing terms)
 *   agreement-5 p:4   inland carrier      courier-process, handoff, proximity-policy,
 *                                     geolocation
 *
 * This leg drives the REAL designer UI all the way to the IPFS pin +
 * the list of keys (process design kind) anchor (persisted — the same publish a builder performs on
 * mainnet; idempotent by SHAPE discovery, never a slug), onboards + binds the
 * six sellers, and checks out as the buyer through SIGN + relay with the
 * derived chain total asserted. The runtime leg
 * (tradelens-runtime.devnet.spec.ts) consumes the anchored assembly and
 * carries the value legs.
 */
import { test, expect, gotoAsWallet } from './devnet-multi-test';
import { planSubOrderSellers } from '@figaro-protocol/sdk';
import { mnemonicToAccount } from 'viem/accounts';
import { createPublicClient, createWalletClient, http, parseAbi, parseUnits, type Hex } from 'viem';
import {
    LOCAL_ANVIL,
    RPC_URL,
    confirmAgreementPreviews,
    discoverAnchoredAssemblies,
    expectRelayedOrder,
    readLocalDeploymentConfig,
    memberProfileBindings,
    waitForConnected,
    publishOrAdoptReviewed,
    primeRegisteredClauseSpecs,
    isBindingOf,
    composeCommerceOn,
    openFreshDesigner,
    publishSealingKeys,
} from './devnet-helpers';
import {
    C,
    COMMIT_ORDER,
    PRICES,
    CARRIER,
    CUSTOMS,
    DEVICE,
    FORWARDER,
    INLAND,
    INSPECTOR,
    SHIPPER,
    TRADELENS_BUYER as BUYER,
    fillTradelensCheckout,
    findTradelensAssembly,
    seedTradelensSellers,
} from './tradelensScenario';

// Clause keys (`C`) are located by the names their specs carry, over the
// specs the chain registered — primed once per file.
test.beforeAll(async () => {
    await primeRegisteredClauseSpecs();
});

const ANVIL_MNEMONIC = 'test test test test test test test test test test test junk';

// Per-node clause plan, keyed by draw order (root first). Parents encode the
// chain: 1←0, 2←0, 3←2, 4←3, 5←4. Clause keys read lazily (after priming).
const nodePlan = (): Array<{ parent: number | null; clauses: Hex[] }> => [
    { parent: null, clauses: [C.cargo, C.incoterms, C.custody, C.acceptance, C.geo] },
    { parent: 0, clauses: [C.merchant, C.acceptance] },
    { parent: 0, clauses: [C.merchant, C.geo] },
    { parent: 2, clauses: [C.courier, C.coldChain, C.custody, C.emissions, C.handoff, C.proximity, C.geo] },
    { parent: 3, clauses: [C.merchant, C.consent] },
    { parent: 4, clauses: [C.courier, C.freightClass, C.handoff, C.proximity, C.geo] },
];

const CONSENT_DOC_TEXT =
    'Customs filing terms — the importer authorizes the agent to file entries on their behalf; the parties accept by signing the agreement root.';

test.describe('TRADELENS SCENARIO — six bonded value-adders, authored on the canvas, anchored, bound, signed (devnet)', () => {
    test.setTimeout(600_000);

    test('the composition publishes once, the six sellers bind, and the buyer signs the whole chain', async ({ page, context }) => {
        page.on('dialog', (dialog) => { void dialog.accept().catch(() => {}); });
        await context.grantPermissions(['geolocation']);
        await context.setGeolocation({ latitude: DEVICE.lat, longitude: DEVICE.lon });

        // ── AUTHOR (idempotent): discover by shape; absent → the real canvas. ──
        let slug = await findTradelensAssembly();
        // The canvas steps run only when the chain does not hold the design yet;
        // the check after them runs on every run.
        const authorTradelensAssembly = async (): Promise<string> => {
            await openFreshDesigner(page);

            const orderNodes = page.locator('[data-testid^="order-node-"]:not([data-testid$="-delete"])');
            await expect(orderNodes).toHaveCount(1, { timeout: 10000 });
            const nodeIds: string[] = [
                (await orderNodes.first().getAttribute('data-testid'))!.replace('order-node-', ''),
            ];
            const currentIds = async () => orderNodes.evaluateAll((els) =>
                els.map((el) => el.getAttribute('data-testid')!.replace('order-node-', '')));

            // Draw the five sub-orders in plan order — each add's new id is the
            // set difference, recorded so plan index i ↔ nodeIds[i].
            await orderNodes.first().click();
            await page.getByTestId('agreement-drawer').waitFor({ state: 'visible', timeout: 10000 });
            for (let i = 1; i < nodePlan().length; i++) {
                const parentId = nodeIds[nodePlan()[i].parent!];
                const before = new Set(await currentIds());
                await page.getByTestId(`btn-add-suborder-${parentId}`).click();
                await expect(orderNodes).toHaveCount(before.size + 1, { timeout: 10000 });
                const after = await currentIds();
                nodeIds.push(after.find((id) => !before.has(id))!);
            }

            // ASSEMBLY TERMS (design.scope: "assembly"): the dispute clauses
            // compose ONCE in the AssemblyTermsPanel with no values — the BUYER
            // chooses the law, the forum and the subcourt at checkout, once for
            // every agreement of the process (fillTradelensCheckout).
            await page.getByTestId(`assembly-terms-clause-${C.law}`).check();
            await page.getByTestId(`assembly-terms-clause-${C.kleros}`).check();

            // Each order composes the commerce clause, as any clause; then
            // each node's clauses through the drawer's registry tab.
            await composeCommerceOn(page, nodeIds);
            for (let i = 0; i < nodePlan().length; i++) {
                await page.getByTestId(`drawer-node-tab-${nodeIds[i]}`).click();
                await page.getByTestId('drawer-tab-registry').click();
                await page.getByTestId('drawer-section-registry').waitFor({ state: 'visible', timeout: 5000 });
                for (const clauseKey of nodePlan()[i].clauses) {
                    await page.getByTestId(`drawer-registry-clause-${clauseKey}`).check();
                }
                if (nodePlan()[i].clauses.includes(C.consent)) {
                    // The customs agent's filing terms — affixed through the
                    // repeater (pin → keccak anchor; the only fill path).
                    await page.getByTestId(`drawer-field-${C.consent}-documents-add`).click();
                    await page.getByTestId(`drawer-field-${C.consent}-documents-0-documentHash-affix`)
                        .setInputFiles({
                            name: 'customs-filing-terms.txt',
                            mimeType: 'text/plain',
                            buffer: Buffer.from(CONSENT_DOC_TEXT),
                        });
                    await page.getByTestId(`drawer-field-${C.consent}-documents-0-documentHash`)
                        .waitFor({ state: 'visible', timeout: 30000 });
                    await page.getByTestId(`drawer-field-${C.consent}-documents-0-documentVersion`).fill('1.0');
                    await page.getByTestId(`drawer-field-${C.consent}-documents-0-documentTitle`).fill('Customs filing terms');
                }
            }

            await page.getByTestId('designer-name-input').fill('Containerized import chain');
            await page.getByTestId('designer-summary-input').fill('Six bonded value-adders move a reefer container from shipper to consignee.');
            await page.getByTestId('designer-description-input').fill('The TradeLens perimeter as a permissionless bonded composition: shipper, pre-shipment inspection, freight forwarder, reefer ocean carrier, customs agent, and destination inland carrier — each independently bonded, resolved atomically by the importer-of-record.');
            await expect(page.getByTestId('designer-review')).toBeEnabled({ timeout: 5000 });
            await page.getByTestId('designer-review').click();
            await page.waitForURL(/\/processes\/designer\/view\/?\?slug=asm-/, { timeout: 15000 });
            const handle = page.url().match(/[?&]slug=(asm-[a-z0-9-]+)/)?.[1];
            expect(handle, 'review navigated to a draft handle').toBeTruthy();
            return await publishOrAdoptReviewed(page, handle!);
        };
        const published = slug ?? await authorTradelensAssembly();
        slug = await findTradelensAssembly();
        expect(slug, 'the published Tradelens assembly is discoverable by shape').toBe(published);

        // ── ONBOARD + BIND the six sellers (idempotent re-assert). ──
        const token = readLocalDeploymentConfig().tokenAddress!;
        expect(token, 'NEXT_PUBLIC_TOKEN_ADDRESS resolves — run ./deploy-local.sh').toBeTruthy();
        await seedTradelensSellers(slug!, token);

        // ── The binding cursor, asserted out-of-band before the UI leg: every
        //    sub-order's seller must resolve, in commit order, from the
        //    shipper's designations — a cursor mismatch stalls checkout with
        //    no visible error, so fail HERE with names instead. ──
        const anchored = (await discoverAnchoredAssemblies()).find((t) => t.slug === slug)!;
        const shipperBindings = await memberProfileBindings(SHIPPER.address as Hex);
        const plan = planSubOrderSellers({
            hydratedAssembly: anchored.hydrated,
            coSellerBindings: (shipperBindings.find((b) => isBindingOf(b, anchored.processDesignHash))?.coSellerBindings ?? [])
                .map((cb) => ({ clauseKey: cb.clauseKey as Hex, addresses: cb.addresses as `0x${string}`[] })),
        });
        expect(plan.map((p) => p.seller?.toLowerCase()), 'five sub-order sellers resolve in commit order').toEqual([
            INSPECTOR.address, FORWARDER.address, CARRIER.address, CUSTOMS.address, INLAND.address,
        ].map((a) => a.toLowerCase()));

        page.on('pageerror', (err) => console.log(`[tradelens][pageerror] ${err.message}`));
        page.on('console', (msg) => {
            if (msg.type() === 'error') console.log(`[tradelens][console.error] ${msg.text()}`);
        });

        // ── FUND the buyer (solvency gate: payment + bond in MOCK). ──
        const publicClient = createPublicClient({ chain: LOCAL_ANVIL, transport: http(RPC_URL) });
        const minter = createWalletClient({
            account: mnemonicToAccount(ANVIL_MNEMONIC, { addressIndex: 0 }), chain: LOCAL_ANVIL, transport: http(RPC_URL),
        });
        const mintHash = await minter.writeContract({
            address: token, abi: parseAbi(['function mint(address to, uint256 amount) external']),
            functionName: 'mint', args: [BUYER, parseUnits('1000', 18)],
        });
        await publicClient.waitForTransactionReceipt({ hash: mintHash });

        // Every order goes sealed to its recipient's published key: each wallet
        // this run sends an order to publishes one first, in this context.
        await publishSealingKeys(page, [...COMMIT_ORDER.map((c) => c.who.address)]);
        // ── CHECKOUT: the importer-of-record signs the whole chain. ──
        await gotoAsWallet(page, BUYER, `/s/view?seller=${SHIPPER.address}&e2e=devnet`);
        await page.getByTestId('member-detail-view').waitFor({ timeout: 30000 });
        await waitForConnected(page);
        const addBtn = page.locator('[data-testid^="btn-add-"]').first();
        await addBtn.waitFor({ state: 'visible', timeout: 20000 });
        await addBtn.click();
        await page.getByTestId('btn-review-order').click();
        await page.getByTestId('checkout-view').waitFor({ timeout: 20000 });
        await waitForConnected(page);

        // ── EVERY required term has a control, on EVERY order that composes it.
        //    A buyer reached this screen and read the six orders' terms as plain
        //    text — the clause specs load chain → IPFS and the review rendered
        //    against a half-warm cache, so "Place order" then came back as a
        //    validator path ("$.acceptanceBasis: required field is missing") for
        //    fields the form never offered. The expected COUNT is derived from
        //    the anchored assembly, never written down here. A text field's
        //    control is its input; an enum's (geocodeStandard) is its radio
        //    group, one per order, whatever the count of its values. ──
        const composingOrders = (clauseKey: Hex) =>
            (anchored.agreements as Array<{ clauses: Record<string, unknown> }>)
                .filter((o) => clauseKey in (o.clauses ?? {})).length;
        for (const [clauseKey, field] of [
            [C.acceptance, 'acceptanceBasis'],
            [C.custody, 'custodyScheme'],
            [C.incoterms, 'incotermsNamedPlace'],
            [C.emissions, 'standard'],
            [C.geo, 'origin'],
            [C.geo, 'destination'],
            [C.geo, 'geocodeStandard'],
        ] as const) {
            await expect
                .poll(
                    () => page.locator(
                        `input[data-testid^="checkout-field-"][data-testid$="-${clauseKey}-${field}"], `
                        + `div[data-testid^="checkout-field-"][data-testid$="-${clauseKey}-${field}-group"]`,
                    ).count(),
                    {
                        timeout: 30000,
                        message: `${clauseKey}.${field}: one editable control per composing order`,
                    },
                )
                .toBe(composingOrders(clauseKey));
        }
        // Nothing filled yet ⇒ the button names the state honestly instead of
        // offering a signature the validator will refuse.
        await expect(page.getByTestId('btn-place-order'), 'unfilled required terms block the sign gate')
            .toBeDisabled();
        await expect(page.getByTestId('checkout-missing-fills'), 'what is owed is named per order')
            .toContainText('Acceptance criteria', { timeout: 15000 });

        await fillTradelensCheckout(page);
        await expect(page.getByTestId('checkout-missing-fills'), 'every required term authored')
            .toHaveCount(0, { timeout: 15000 });

        // The derived chain total the buyer signs — six fixed items.
        await expect(page.getByTestId('cart-kit-total'), 'the total to all sellers is the six catalog prices summed')
            .toHaveText(/^8\.450*$/, { timeout: 20000 });

        const place = page.getByTestId('btn-place-order');
        await expect(place, 'buyer connected + assembly bound → "Place order"').toHaveText(/Place order/, { timeout: 20000 });
        await place.click();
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
        await page.getByTestId('buyer-share-panel').waitFor({ timeout: 60000 });
        // Sub-orders auto-relay at sign; the ROOT relays from the share panel
        // — the leg's bar is sign + RELAY.
        await page.getByTestId('send-commitment-sealed').click();
        await expect(page.getByTestId('commitment-send-status')).toBeVisible({ timeout: 30000 });
        // Out of band: each of the six orders the buyer signed and relayed
        // carries its seller's catalog price, under the buyer's signature.
        for (const { who, label } of COMMIT_ORDER) {
            await expectRelayedOrder(page, { buyer: BUYER, seller: who.address, payment: parseUnits(PRICES[label], 18) });
        }
    });
});
