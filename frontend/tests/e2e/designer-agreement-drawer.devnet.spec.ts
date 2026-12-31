// lint-allow-no-chain-facts: drafts live in localStorage; this spec writes nothing to the chain.
/**
 * designer-agreement-drawer.devnet.spec.ts
 *
 * AgreementDrawer clause composition persists — and design time is
 * STRUCTURAL. The drawer's registry tab lists every
 * clause the live the list of keys (clause kind) holds (chain → IPFS); checking a clause
 * composes it onto the selected order, and the composition must survive the
 * save + reload round-trip — through the UI on both ends:
 *
 *   1. /processes/designer/new?fresh=1 — blank canvas, one root order.
 *   2. Open the drawer → registry tab → compose figaro-geolocation (awaited into
 *      existence: checkboxes render once the spec cache warms chain→IPFS).
 *   3. A clause with NO designer fills exposes NO field editors in the drawer
 *      — its fields are transaction particulars, authored by the buyer at
 *      checkout (the device affordance and precision clamp live there now;
 *      local-commerce and rate-pricing drive them). A clause declaring
 *      `block.design.fills` (figaro-consent) DOES expose editors for exactly
 *      those fields — the designer's tailoring affix.
 *   4. Save; discover the assigned draft handle from the hub's drafts list and
 *      reload via /processes/designer/edit?slug=<slug> — the geolocation checkbox is
 *      STILL CHECKED.
 *   5. Uncheck it, save, reload — STILL UNCHECKED. Both directions of a
 *      user-driven clause edit persist.
 *
 * A third test covers the REVIEW screen — the last surface a designer reads
 * before an irreversible anchor. Terms composed in the drawer (and at the
 * process design level) must be stated there, on the client-side transition the
 * Review button performs, with no reload to re-hydrate anything: same chips,
 * same ticks, same composition identity as the canvas. The regression it
 * guards is a review that showed every order as "No terms yet" while the
 * draft — and the process design publish would have anchored — carried them.
 *
 * Another test covers unsaved work: orders, an edge, a clause composed in the
 * drawer, a process design clause and the editorial identity (the description half
 * typed), with no Save. A reload brings every piece back, and so does leaving
 * for the designer hub and returning with the browser's back button: the
 * canvas resumes the new design's autosave on /processes/designer/new.
 * The same holds for a saved draft edited on /processes/designer/edit?slug=:
 * its unsaved edits come back from that draft's own autosave.
 *
 * A second test covers what a design fill's VALUE does to the composition:
 * the enum options render through the spec's own valueLabels (a labeled
 * choice, not a raw token), and changing the chosen value MOVES the canvas's
 * live composition identity — the designer sees that a regime variant is a
 * SIBLING process design, not a setting on the one they are editing. Every enum
 * value is DISCOVERED from the rendered spec; nothing is hardcoded.
 *
 * Requires Anvil + ./scripts/deploy-local.sh + Kubo + the dev server.
 */
import { test, expect } from './devnet-multi-test';
import type { Hex } from 'viem';
import { keyOf, primeRegisteredClauseSpecs, canvasOrders, openOrderRegistry, registryClause, DESIGNER_HUB_PATH, waitForDesignerCanvas, openNewDesign, reviewDraft, saveDraft, reopenDraft, drawerClause, composeClause, composeProcessDesignClause, processDesignClause, readDrafts, reviewedProcessDesignHash, expectNoEmptyNodes } from './devnet-helpers';
import type { Page } from '@playwright/test';
import { NEW_DESIGN_AUTOSAVE_KEY } from '@/lib/designer/syntheticDesignStore';
import { composedClauseChip } from './probeProcessDesign';

let GEO_CLAUSE_KEY: Hex;
let CONSENT_CLAUSE_KEY: Hex;
// A clause naming a design fill whose field is an ENUM — the disclosure regime.
// The clause + field are named (as the other design-fill specs name theirs);
// the VALUES are read off the live spec the drawer rendered.
let REGIME_CLAUSE_KEY: Hex;
const REGIME_FIELD = 'disclosure';
// The composition a beta tester drew: two order-scoped terms plus a
// dispute forum composed once for the whole process design.
let SCHEDULE_CLAUSE_KEY: Hex;
let ACCEPTANCE_CLAUSE_KEY: Hex;
let FORUM_CLAUSE_KEY: Hex;
test.beforeAll(async () => {
    // Clause KEYS, located by the names their specs carry over the specs the
    // chain registered — never a hardcoded key.
    await primeRegisteredClauseSpecs();
    GEO_CLAUSE_KEY = keyOf('figaro-geolocation');
    CONSENT_CLAUSE_KEY = keyOf('figaro-consent');
    REGIME_CLAUSE_KEY = keyOf('figaro-data-terms');
    SCHEDULE_CLAUSE_KEY = keyOf('figaro-schedule');
    ACCEPTANCE_CLAUSE_KEY = keyOf('figaro-acceptance-criteria');
    FORUM_CLAUSE_KEY = keyOf('figaro-arbitration-kleros');
});

/** Open the (sole) root order's drawer on its registry tab and return the
 *  geo checkbox, awaited into existence (chain→IPFS spec warm). */
async function openGeoToggle(page: Page) {
    await canvasOrders(page).openRoot();
    await openOrderRegistry(page);
    return drawerClause(page, GEO_CLAUSE_KEY, 'drawer surfaces the geo clause');
}

/** The composition's identity as the canvas states it: its slug and hash, or the reason the build refuses it. */
async function statedIdentity(page: Page): Promise<string> {
    const identity = page.getByTestId('designer-composition-identity');
    await expect(identity).toBeVisible({ timeout: 30000 });
    // textContent, as toHaveText reads it: innerText adds line breaks between blocks.
    const stated = ((await identity.textContent()) ?? '').trim();
    expect(stated.length, 'the canvas states the composition identity').toBeGreaterThan(0);
    return stated;
}

/** What the canvas of unsaved work held before the designer left it. */
interface LeftWork { orderIds: string[]; name: string; description: string; identity: string }

/** The canvas holds the unsaved work again: its orders, its name and half-typed description, its identity, and the geo clause composed on the root. */
async function expectWorkBack(page: Page, when: string, left: LeftWork): Promise<void> {
    await waitForDesignerCanvas(page);
    const canvas = canvasOrders(page);
    await expect(canvas.nodes, `${when}: every order is back`).toHaveCount(left.orderIds.length, { timeout: 10000 });
    expect((await canvas.ids()).sort(), `${when}: the same orders`).toEqual([...left.orderIds].sort());
    await expect(page.getByTestId('designer-name-input'), `${when}: the name`).toHaveValue(left.name);
    await expect(page.getByTestId('designer-description-input'), `${when}: the half-typed description`).toHaveValue(left.description);
    await expect(page.getByTestId('designer-composition-identity'), `${when}: the same composition identity`).toHaveText(left.identity, { timeout: 30000 });
    await expect(await openGeoToggle(page), `${when}: the clause composed on the root`).toBeChecked();
}

/** The designer reloads the canvas at `route`, then leaves for the hub and comes back with the browser's back button: `back` reads the canvas each time. */
async function reloadThenComeBack(page: Page, route: RegExp, back: (when: string) => Promise<void>): Promise<void> {
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(page).toHaveURL(route);
    await back('after a reload');

    await page.goto(DESIGNER_HUB_PATH, { waitUntil: 'domcontentloaded' });
    await expect(page.getByTestId('designer-canvas-toolbar')).toHaveCount(0);
    await page.goBack({ waitUntil: 'domcontentloaded' });
    await expect(page).toHaveURL(route);
    await back('after the back button');
}

test.describe('Designer AgreementDrawer (devnet)', () => {
    test.setTimeout(180_000);

    test('toggling the geo clause persists through save and reload — both directions; editors gate on design.fills', async ({ page }) => {
        await openNewDesign(page);

        // ── Compose geo ON, save, reload — the composition survives ─────────
        const geoToggle = await openGeoToggle(page);
        await expect(geoToggle, 'geo is NOT default-composed on a fresh order').not.toBeChecked();
        await geoToggle.check();

        // ── Design time is STRUCTURAL: a GENERAL clause exposes NO field
        //    editors here — its geohashes are the buyer's, at checkout. ──
        await expect(
            page.getByTestId(`drawer-field-${GEO_CLAUSE_KEY}-origin`),
            'a general clause renders no design-time field editor',
        ).toHaveCount(0);
        await expect(
            page.getByTestId(`drawer-field-${GEO_CLAUSE_KEY}-destination`),
            'a general clause renders no design-time field editor',
        ).toHaveCount(0);

        // ── A clause declaring designer fills (consent — block.design.fills:
        //    ["documents"]) DOES render its editors: the affix repeater is the
        //    designer's act. ──
        await composeClause(page, CONSENT_CLAUSE_KEY, 'drawer surfaces the consent clause');
        await expect(
            page.getByTestId(`drawer-field-${CONSENT_CLAUSE_KEY}-documents-add`),
            'a designer-fills clause renders its design-time editors (the tailoring affix)',
        ).toBeVisible({ timeout: 10000 });
        await registryClause(page, CONSENT_CLAUSE_KEY).uncheck();

        const slug = await saveDraft(page);

        await reopenDraft(page, slug);
        const geoAfterOn = await openGeoToggle(page);
        await expect(geoAfterOn, 'the composed geo clause survives save + reload').toBeChecked();

        // ── Toggle OFF, save, reload — the removal survives too ─────────────
        await geoAfterOn.uncheck();
        const slugAfterResave = await saveDraft(page);
        expect(slugAfterResave, 're-saving keeps the same draft handle').toBe(slug);

        await reopenDraft(page, slug);
        const geoAfterOff = await openGeoToggle(page);
        await expect(geoAfterOff, 'the removed geo clause stays removed after reload').not.toBeChecked();
    });

    test('unsaved work on the canvas survives a reload, and leaving the page and coming back with the back button', async ({ page }) => {
        await openNewDesign(page);

        // ── Orders and an edge: two children under the root, the second also
        //    following the first (the add-parent affordance). ────────────────
        const canvas = canvasOrders(page);
        const rootId = await canvas.soleRootId();
        const bId = await canvas.addUnder(rootId);
        const cId = await canvas.addUnder(rootId);
        await page.getByTestId(`select-add-parent-${cId}`).selectOption(bId);

        // ── A clause composed on the root in the drawer ───────────────────────
        const geoToggle = await openGeoToggle(page);
        await geoToggle.check();

        // ── A process-design-scoped term ──────────────────────────────────────────
        await composeProcessDesignClause(page, FORUM_CLAUSE_KEY);

        // ── The editorial identity; the description left half typed, no blur ─
        const name = `Reload keeps work ${Date.now()}`;
        await page.getByTestId('designer-name-input').fill(name);
        await page.getByTestId('designer-summary-input').fill('Two legs, one join');
        await page.getByTestId('designer-description-input').pressSequentially('The buyer rec');

        const left: LeftWork = { orderIds: [rootId, bId, cId], name, description: 'The buyer rec', identity: await statedIdentity(page) };

        // Nothing was saved as a named draft: this is unsaved work.
        expect((await readDrafts(page)).index, 'no Save was pressed').toHaveLength(0);

        await reloadThenComeBack(page, /\/processes\/designer\/new/, async (when) => {
            await expectWorkBack(page, when, left);
            // The edges, read out of the autosave the canvas wrote.
            const follows = await page.evaluate((key) => {
                const raw = window.localStorage.getItem(key);
                const snap = raw ? JSON.parse(raw) as { orders: Array<{ orderHash: string; follows?: string[] }> } : null;
                return Object.fromEntries((snap?.orders ?? []).map((o) => [o.orderHash, o.follows ?? []]));
            }, NEW_DESIGN_AUTOSAVE_KEY);
            expect(follows[cId], `${when}: the third order still follows the root and the second`).toEqual([rootId, bId]);
            expect(follows[bId], `${when}: the second order still follows the root`).toEqual([rootId]);
            await expect(page.getByTestId('designer-summary-input'), `${when}: the summary`).toHaveValue('Two legs, one join');
            await expect(processDesignClause(page, FORUM_CLAUSE_KEY), `${when}: the process design clause`).toBeChecked({ timeout: 20000 });
        });
    });

    test('unsaved edits to a saved draft survive a reload, and leaving the page and coming back with the back button', async ({ page }) => {
        await openNewDesign(page);

        // ── A saved draft: one root order and a name ─────────────────────────
        const savedName = `Edit route keeps work ${Date.now()}`;
        await page.getByTestId('designer-name-input').fill(savedName);
        const slug = await saveDraft(page);
        await reopenDraft(page, slug);
        await expect(page.getByTestId('designer-name-input'), 'the draft opens as saved').toHaveValue(savedName);

        // ── Unsaved edits: a second order, a clause composed on the root, a
        //    new name and a half-typed description, no blur and no Save ──────
        const canvas = canvasOrders(page);
        const rootId = await canvas.soleRootId();
        const childId = await canvas.addUnder(rootId);
        const geoToggle = await openGeoToggle(page);
        await geoToggle.check();
        const editedName = `${savedName}, edited`;
        await page.getByTestId('designer-name-input').fill(editedName);
        await page.getByTestId('designer-description-input').pressSequentially('The buyer rec');

        const left: LeftWork = { orderIds: [rootId, childId], name: editedName, description: 'The buyer rec', identity: await statedIdentity(page) };

        // The saved draft still holds what was saved: the edits are unsaved.
        expect((await readDrafts(page)).saved[slug]?.name, 'no Save was pressed after the edits').toBe(savedName);

        await reloadThenComeBack(page, new RegExp(`/processes/designer/edit\\?slug=${slug}`), (when) => expectWorkBack(page, when, left));
    });

    test('an enum design fill renders its spec labels, and changing its value moves the composition identity', async ({ page }) => {
        await openNewDesign(page);

        // The canvas states its composition identity as soon as there is a
        // composition to identify — derived from the same walk publish
        // anchors. The designer composes the commerce clause first, as any
        // clause: nothing is written in.
        await canvasOrders(page).openRoot();
        await openOrderRegistry(page);
        await expect(page.getByTestId('drawer-mandatory-article'), 'no clause is written in without a choice').toHaveCount(0);
        await composeClause(page, keyOf('figaro-commerce'), 'the drawer offers the commerce clause as a checkbox');
        const hashReadout = page.getByTestId('designer-process-design-hash');
        const before = await reviewedProcessDesignHash(page, 'the identity readout carries the full process design hash');

        // Compose the regime clause on the root order.
        await composeClause(page, REGIME_CLAUSE_KEY, 'the drawer surfaces the regime clause');

        // The design fill renders as a LABELED choice. Its options — and their
        // raw tokens — come off the live spec: each radio's testid carries the
        // token, and the option's label span titles it.
        const group = page.getByTestId(`drawer-field-${REGIME_CLAUSE_KEY}-${REGIME_FIELD}-group`);
        await expect(group, 'the enum design fill renders a choice').toBeVisible({ timeout: 10000 });
        const radios = group.locator('input[type="radio"]');
        const optionCount = await radios.count();
        expect(optionCount, 'the regime offers a choice').toBeGreaterThan(1);

        const tokens: string[] = [];
        let humanized = 0;
        for (let i = 0; i < optionCount; i++) {
            const testId = await radios.nth(i).getAttribute('data-testid');
            const token = testId!.replace(`drawer-field-${REGIME_CLAUSE_KEY}-${REGIME_FIELD}-`, '');
            tokens.push(token);
            // The DISPLAY is the spec's valueLabels; the raw token survives as
            // the tooltip (and as the committed value).
            const option = group.locator(`label:has([data-testid="${testId}"]) span[title="${token}"]`);
            await expect(option, `${token} labels through the spec`).toHaveCount(1);
            const shown = (await option.innerText()).trim();
            expect(shown.length, `${token} renders some display text`).toBeGreaterThan(0);
            if (shown !== token) humanized++;
        }
        // At least one option reads as prose rather than its wire token — the
        // spec's labels are actually applied, not just declared. (A spec MAY
        // label a value with its own token, so this is a set-level assertion,
        // not per-option.)
        expect(humanized, 'the spec valueLabels reach the designer').toBeGreaterThan(0);

        // Pick the first regime — the identity moves off the fill-less baseline.
        await page.getByTestId(`drawer-field-${REGIME_CLAUSE_KEY}-${REGIME_FIELD}-${tokens[0]}`).check();
        await expect(hashReadout).not.toHaveAttribute('title', before, { timeout: 10000 });
        const first = await hashReadout.getAttribute('title');

        // Pick a DIFFERENT regime — same clauses, same topology, one changed
        // design fill: a different process design hash, i.e. a sibling process design.
        await page.getByTestId(`drawer-field-${REGIME_CLAUSE_KEY}-${REGIME_FIELD}-${tokens[1]}`).check();
        await expect(
            hashReadout,
            'flipping a design fill is a DIFFERENT process design, visibly — not a silent mutation of the same one',
        ).not.toHaveAttribute('title', first!, { timeout: 10000 });

        // Editorial prose is excluded from the composition subset — renaming
        // must leave the identity exactly where it is.
        const afterRegime = await hashReadout.getAttribute('title');
        await page.getByTestId('designer-name-input').fill('A completely different name');
        await expect(page.getByTestId('designer-name-input')).toHaveValue('A completely different name');
        await expect(
            hashReadout,
            'editorial prose is hash-excluded — renaming never forks identity',
        ).toHaveAttribute('title', afterRegime!);
    });

    test('the Review screen states exactly the terms the canvas composed — chips, ticks, and the same identity', async ({ page }) => {
        await openNewDesign(page);

        // ── Compose two terms on the root order, through the drawer ──────────
        const canvas = canvasOrders(page);
        await canvas.nodes.first().waitFor({ state: 'visible', timeout: 10000 });
        const orderId = await canvas.nodes.first().getAttribute('data-order-id');
        expect(orderId, 'the canvas node carries its order id').toBeTruthy();
        await canvas.openRoot();
        await openOrderRegistry(page);
        for (const clauseKey of [SCHEDULE_CLAUSE_KEY, ACCEPTANCE_CLAUSE_KEY]) {
            await composeClause(page, clauseKey, `the drawer surfaces ${clauseKey}`);
        }

        // ── Compose one PROCESS-DESIGN-scoped term — a dispute forum, composed once
        //    for the whole design and folded into every agreement at checkout ──
        await composeProcessDesignClause(page, FORUM_CLAUSE_KEY);

        // The canvas states the composition on the node itself — the reading the
        // review must reproduce. Each chip carries its clause's name and key as its tooltip.
        const canvasChips = page.locator(`[data-testid="node-clauses-${orderId}"] span[title]`);
        await expect(canvasChips, 'the canvas node states both composed terms').toHaveCount(2, { timeout: 10000 });

        // The identity the canvas shows is the one the review must show.
        const canvasHash = await reviewedProcessDesignHash(page, 'the canvas states a full process design hash');

        // Publishing needs the editorial identity; Review is the gate before it.
        // ── Review: the CLIENT-SIDE transition, with no reload to re-hydrate ──
        await reviewDraft(page, {
            name: `Review fidelity ${Date.now()}`,
            summary: 'The review states what the canvas holds.',
            description: 'Two order terms and one process design clause, composed through the UI.',
        });
        await expect(page.getByTestId('view-source-badge')).toContainText('review', { timeout: 30000 });

        // No order may read as termless when the canvas composed its terms.
        await expectNoEmptyNodes(page, 'the review never says "no terms yet" for an order the canvas composed');
        const reviewChips = page.locator(`[data-testid="node-clauses-${orderId}"] span[title]`);
        await expect(reviewChips, 'the review states both composed terms on the same order').toHaveCount(2, { timeout: 20000 });
        // Both terms are the registrations the drawer offered, by key.
        for (const clauseKey of [SCHEDULE_CLAUSE_KEY, ACCEPTANCE_CLAUSE_KEY]) {
            await expect(
                composedClauseChip(page, clauseKey, orderId!),
                `the review names ${clauseKey} on the order that composed it`,
            ).toHaveCount(1);
        }

        // The process-design-scoped term travels too — invisible here, it would be
        // anchored unread.
        await expect(
            processDesignClause(page.getByTestId('view-process-design-clauses'), FORUM_CLAUSE_KEY),
            'the review states the process-design-scoped term the canvas composed',
        ).toBeChecked({ timeout: 20000 });

        // The drawer agrees with the chips: the composed clauses are ticked.
        await canvas.open(orderId!);
        await page.getByTestId('drawer-tab-registry').click();
        for (const clauseKey of [SCHEDULE_CLAUSE_KEY, ACCEPTANCE_CLAUSE_KEY]) {
            await expect(
                registryClause(page, clauseKey),
                `the review drawer shows ${clauseKey} composed`,
            ).toBeChecked({ timeout: 20000 });
        }

        // One process design, one hash: the identity reviewed is the identity composed.
        await expect(
            page.getByTestId('designer-process-design-hash'),
            'the review carries the canvas composition, byte for byte',
        ).toHaveAttribute('title', canvasHash, { timeout: 20000 });

        // …and publish is reachable, because the reviewed bytes ARE the draft's.
        await expect(page.getByTestId('review-confirm-publish')).toBeEnabled({ timeout: 30000 });
        await expect(page.getByTestId('review-composition-error')).toHaveCount(0);
    });
});
