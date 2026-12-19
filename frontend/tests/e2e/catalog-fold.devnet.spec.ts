/**
 * catalog-fold.devnet.spec.ts — the CATALOG→LEAF→DOCUMENT pipeline, end to end.
 *
 * The antecedent is permissionless-clause (a never-seen clause flows soup to nuts
 * generically); this is its sibling for the checkout FOLD. It proves the other
 * open-world half: physical product data a seller authors on its CATALOG
 * (mass, volume, packaged L×W×H) is DERIVED onto the committed cargo leaf at
 * checkout — by declared field, naming no clause — and then surfaces in the audit
 * bundle GENERICALLY (the same clause-evidence view + merkle verifier that
 * surfaces any leaf), with ZERO genre code. There is no "cargo page", no
 * hand-rolled BoL/invoice: the folded leaf is just another committed leaf,
 * rendered from its registered spec and hash-verified against the on-chain root.
 *
 *   catalog → the seller authors an item carrying mass/volume/dimensions
 *               through the REAL catalog form (the P1 floor inputs)
 *   compose   → an assembly carrying figaro-cargo is authored on the REAL canvas
 *   fold      → at checkout the fold sums mass/volume across the cart and writes
 *               the single-parcel packaged dimensions onto the cargo leaf
 *   commit    → a real bilateral order commits that agreement on-chain
 *   audit     → the committed cargo leaf surfaces in the GENERIC clause-evidence
 *               view (from its spec, no genre code), carries the FOLDED values,
 *               and the merkle verifier ties the whole tree to the on-chain root
 *
 * Self-contained + idempotent like the other devnet specs: onboards its OWN
 * seller (anvil[15], also assembly-chain's lead), composes its process
 * design, and leaves its state on-chain (no snapshot/revert — devnet is a
 * mainnet rehearsal). The composition is fixed, so a later run adopts the
 * process design the first run anchored (below).
 *
 * NOTE: figaro-cargo is a PROTOCOL clause (seeded at devup), so — unlike
 * permissionless-clause — no clause is registered here; the novelty under test is
 * the FOLD, not clause-agnosticism. figaro-cargo requires massGrams AND volumeMl,
 * so the authored item carries both (plus dimensions), and the fold writes all
 * three onto the leaf.
 *
 * Requires Anvil + ./scripts/deploy-local.sh + Kubo + the dev server (:3100).
 * figaro-cargo is a KNOWN, pre-populated clause, so this spec's composition is
 * FIXED — and assembly identity IS the composition (editorial names are
 * excluded from the processDesignHash). On the persistent devnet the first run
 * against a deployment ANCHORS the assembly; every later run ADOPTS it: the
 * publish leg reads the binding from the chain: unbound, it publishes and
 * reads the receipt; bound (first-write-wins), the Review screen closes publish
 * and names the anchored content-derived slug, which the spec adopts
 * (`publishOrAdoptReviewed`), then binds and orders against that slug.
 */
import { test, expect } from './devnet-multi-test';
import { type Hex } from 'viem';
import { privateKeyToAccount, mnemonicToAccount } from 'viem/accounts';
import { assertPinnedInIpfs, publishOrAdoptReviewed, keyOf, primeRegisteredClauseSpecs, composeCommerceOn, waitForConnected, openFreshDesigner, witnessedAgreementLocator, publishSealingKeys, reviewDraft, onboardSeller } from './devnet-helpers';
import { ANVIL_KEYS, ANVIL_MNEMONIC } from '../anvilAccounts';
import { acceptNextOrder, committedOrders, confirmPreview, openCheckout, placeOrder, sendSealed, tradeBalances } from './devnet-steps';

// Clause keys are located by the names their specs carry (`keyOf`), over
// the specs the chain registered — primed once per file.
test.beforeAll(async () => {
    await primeRegisteredClauseSpecs();
});



const BUYER = privateKeyToAccount(ANVIL_KEYS[0] as Hex).address; // anvil[0] — buyer + author
const seller = mnemonicToAccount(ANVIL_MNEMONIC, { addressIndex: 15 }); // anvil[15] — also assembly-chain's lead
const SELLER = seller.address;

// The authored physical facts — mass + volume (both required by figaro-cargo) and
// packaged dimensions. The fold sums mass/volume across the (single) cart line and,
// because it is a single parcel, writes the dimensions straight onto the leaf.
const MASS_G = 500;
const VOLUME_ML = 1000;
const LENGTH_MM = 300;
const WIDTH_MM = 200;
const HEIGHT_MM = 150;

test.describe('CATALOG→LEAF fold — physical catalog data derives onto the cargo leaf, surfaced generically (devnet)', () => {
    test.setTimeout(360_000);

    test('authored mass/volume/dimensions fold onto the committed cargo leaf and surface in the generic audit', async ({ page }) => {
        page.on('dialog', (dialog) => { void dialog.accept().catch(() => {}); });


        // ── COMPOSE: author a single-node assembly carrying figaro-cargo on the REAL
        //    canvas. The clause appears because the drawer read it from the live
        //    registry → IPFS (event-driven), exactly like any other clause. ──
        await openFreshDesigner(page);

        const rootNode = page.locator('[data-testid^="order-node-"]:not([data-testid$="-delete"])').first();
        await rootNode.waitFor({ state: 'visible', timeout: 10000 });
        await rootNode.click();
        await page.getByTestId('agreement-drawer').waitFor({ state: 'visible', timeout: 10000 });
        await page.getByTestId('drawer-tab-registry').click();
        await page.getByTestId('drawer-section-registry').waitFor({ state: 'visible', timeout: 5000 });
        // The designer composes the commerce clause, as any clause.
        await composeCommerceOn(page);
        // figaro-cargo — a protocol clause; composed exactly like any other.
        await page.getByTestId(`drawer-registry-clause-${keyOf('figaro-cargo')}`).check();

        // Stable editorial name: identity is the composition, not the name.
        const assemblyName = 'Cargo fold';
        const handle = await reviewDraft(page, {
            name: assemblyName,
            summary: 'Catalog→leaf fold: authored physical data lands on the cargo leaf.',
            description: 'Single-node assembly carrying figaro-cargo — the fold derives mass/volume/dimensions from the catalog.',
        });

        // Publish or ADOPT: the binding, read from the chain, decides — unbound,
        // the receipt names the content slug; bound (first-write-wins), the
        // Review screen names the anchored slug. Either way the slug comes from
        // the network's answer.
        const slug = await publishOrAdoptReviewed(page, handle);

        // ── CATALOG: onboard anvil[15] and author an item carrying mass, volume,
        //    and packaged dimensions through the REAL catalog form (the P1 floor
        //    inputs), binding the cargo assembly. Storage is metric. ──
        await onboardSeller(page, {
            wallet: SELLER,
            name: 'Cargo Seller',
            specialty: 'shipped goods',
            geohash: '9q8yyk8yu',
            slugs: [slug],
            product: { name: 'Boxed good', price: '1' },
            onCatalog: async () => {
                for (const [field, value] of Object.entries({ mass: MASS_G, volume: VOLUME_ML, length: LENGTH_MM, width: WIDTH_MM, height: HEIGHT_MM })) {
                    await page.locator(`[id^="item-"][id$="-${field}"]`).first().fill(String(value));
                }
            },
        });

        // ── COMMIT: the buyer orders the boxed good; at checkout the FOLD sums
        //    mass/volume and writes the packaged dimensions onto the cargo leaf. ──
        const committedBefore = (await committedOrders(BUYER)).length;
        // Bond-escrow baseline in the payment token — the value leg is asserted
        // as deltas after the commit (robust to persistent-devnet residue).
        const balances = await tradeBalances(BUYER, SELLER);
        // Every order goes sealed to its recipient's published key: each wallet
        // this run sends an order to publishes one first, in this context.
        await publishSealingKeys(page, [SELLER]);
        await openCheckout(page, BUYER, SELLER);
        await placeOrder(page);
        await confirmPreview(page);
        await sendSealed(page);

        // ── ACCEPT: the seller counter-signs → the order commits on-chain ──
        // This browser context relayed one order to this seller: exactly one
        // card, so the accept is this order's (a strict locator).
        await acceptNextOrder(page, SELLER, { only: true });

        const queryCommitted = () => committedOrders(BUYER);
        await expect.poll(async () => (await queryCommitted()).length, {
            timeout: 60000, message: 'a new OrderCommitted lands on-chain',
        }).toBe(committedBefore + 1);
        const committed = await queryCommitted();
        const event = committed[committed.length - 1];
        expect(event.args.seller?.toLowerCase(), 'committed against the cargo seller').toBe(SELLER.toLowerCase());
        const processId = event.args.processId!;
        const checkoutHash = event.args.checkoutHash as `0x${string}`;

        // ── Funds actually moved: buyer↓ buyerBond, seller↓ sellerBond, escrow↑
        //    both — read from the token contract, not the UI. ──
        await balances.expectBonded(event.args);

        // ── THE FOLD, PROVEN OUT-OF-BAND: fetch the committed agreement from IPFS (the
        //    network SSoT, not a local cache) and assert the cargo leaf carries the
        //    FOLDED physical values — mass + volume summed from the cart, the packaged
        //    dimensions written straight through (single parcel). The leaf is found by
        //    its committed clause key; the values are what the fold derived, not authored. ──
        const agreementUri = await witnessedAgreementLocator(page, checkoutHash, [BUYER, SELLER]);
        expect(agreementUri, 'the committed agreement has a network (IPFS) locator').toMatch(/^ipfs:\/\//);
        const agreementCid = agreementUri!.replace(/^ipfs:\/\//, '');
        await assertPinnedInIpfs(agreementCid);
        const ipfsApi = process.env.NEXT_PUBLIC_IPFS_API_URL ?? 'http://127.0.0.1:5001';
        const agreementJson = await (await fetch(`${ipfsApi}/api/v0/cat?arg=${agreementCid}`, { method: 'POST' })).text();
        const agreement = JSON.parse(agreementJson) as { clauses: { clause: string; data: Record<string, unknown> }[] };
        const cargo = agreement.clauses.find((s) => s.clause.toLowerCase() === keyOf('figaro-cargo'));
        expect(cargo, 'the committed tree carries a folded cargo leaf').toBeTruthy();
        expect(cargo!.data, 'the fold derived mass + volume + packaged dimensions onto the cargo leaf').toMatchObject({
            massGrams: MASS_G,
            volumeMl: VOLUME_ML,
            lengthMm: LENGTH_MM,
            widthMm: WIDTH_MM,
            heightMm: HEIGHT_MM,
        });

        // ── AUDIT — GENERIC (no genre code): the audit bundle surfaces the cargo leaf
        //    in the same clause-evidence view that surfaces any leaf, rendered from the
        //    registered figaro-cargo spec title. There is NO "cargo page", no BoL/invoice
        //    genre — the folded leaf is just another committed leaf. Then the merkle
        //    verifier recomputes the root over EVERY leaf to match the on-chain hash. ──
        await page.goto(`/audit/view?process=${processId}&e2e=devnet`, { waitUntil: 'domcontentloaded' });
        await page.getByTestId('audit-page').waitFor({ timeout: 30000 });
        await waitForConnected(page);

        const evidence = page.getByTestId('audit-clause-evidence');
        await evidence.waitFor({ state: 'visible', timeout: 30000 });
        await expect(evidence.getByText('Commerce terms'), 'the commerce leaf surfaces generically').toBeVisible({ timeout: 30000 });
        await expect(
            evidence.getByRole('heading', { name: 'Cargo', exact: true }),
            'the folded cargo leaf surfaces GENERICALLY by its spec title — no genre code',
        ).toBeVisible({ timeout: 15000 });

        // Merkle proof: the whole committed tree (cargo included) ties to the on-chain root.
        await page.getByTestId('verify-mode-agreement').click();
        await page.getByTestId('verify-agreement-input').fill(agreementJson);
        await page.getByTestId('verify-agreement-expected').fill(checkoutHash);
        await expect(
            page.getByTestId('verify-result-status'),
            'the recomputed root over every leaf — cargo included — matches the on-chain checkoutHash',
        ).toHaveText(/Matches expected hash/, { timeout: 15000 });
    });
});
