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
 *   1. /assemblies/designer/new?fresh=1 — blank canvas, one root order.
 *   2. Open the drawer → registry tab → compose figaro-geolocation (awaited into
 *      existence: checkboxes render once the spec cache warms chain→IPFS).
 *   3. A clause with NO designer fills exposes NO field editors in the drawer
 *      — its fields are transaction particulars, authored by the buyer at
 *      checkout (the device affordance and precision clamp live there now;
 *      local-commerce and rate-pricing drive them). A clause declaring
 *      `block.design.fills` (figaro-consent) DOES expose editors for exactly
 *      those fields — the designer's tailoring affix.
 *   4. Save; discover the assigned draft handle from the hub's drafts list and
 *      reload via /assemblies/designer/edit?slug=<slug> — the geolocation checkbox is
 *      STILL CHECKED.
 *   5. Uncheck it, save, reload — STILL UNCHECKED. Both directions of a
 *      user-driven clause edit persist.
 *
 * A third test covers the REVIEW screen — the last surface a designer reads
 * before an irreversible anchor. Terms composed in the drawer (and at the
 * assembly level) must be stated there, on the client-side transition the
 * Review button performs, with no reload to re-hydrate anything: same chips,
 * same ticks, same composition identity as the canvas. The regression it
 * guards is a review that showed every order as "No terms yet" while the
 * draft — and the assembly publish would have anchored — carried them.
 *
 * Another test covers unsaved work: orders, an edge, a clause composed in the
 * drawer, an assembly term and the editorial identity (the description half
 * typed), with no Save. A reload brings every piece back, and so does leaving
 * for the designer hub and returning with the browser's back button: the
 * canvas resumes the new design's autosave on /assemblies/designer/new.
 * The same holds for a saved draft edited on /assemblies/designer/edit?slug=:
 * its unsaved edits come back from that draft's own autosave.
 *
 * A second test covers what a design fill's VALUE does to the composition:
 * the enum options render through the spec's own valueLabels (a labeled
 * choice, not a raw token), and changing the chosen value MOVES the canvas's
 * live composition identity — the designer sees that a regime variant is a
 * SIBLING assembly, not a setting on the one they are editing. Every enum
 * value is DISCOVERED from the rendered spec; nothing is hardcoded.
 *
 * Requires Anvil + ./scripts/deploy-local.sh + Kubo + the dev server.
 */
import { test, expect } from './devnet-multi-test';
import type { Hex } from 'viem';
import { keyOf, primeRegisteredClauseSpecs } from './devnet-helpers';
import type { Page } from '@playwright/test';
import { composedClauseChip } from './probeAssembly';

let GEO_CLAUSE_KEY: Hex;
let CONSENT_CLAUSE_KEY: Hex;
// A clause naming a design fill whose field is an ENUM — the disclosure regime.
// The clause + field are named (as the other design-fill specs name theirs);
// the VALUES are read off the live spec the drawer rendered.
let REGIME_CLAUSE_KEY: Hex;
const REGIME_FIELD = 'disclosure';
// The composition a beta tester drew: two order-scoped terms plus a
// dispute forum composed once for the whole assembly.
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
    const rootNode = page.locator('[data-testid^="order-node-"]:not([data-testid$="-delete"])').first();
    await rootNode.waitFor({ state: 'visible', timeout: 10000 });
    await rootNode.click();
    await page.getByTestId('agreement-drawer').waitFor({ state: 'visible', timeout: 10000 });
    await page.getByTestId('drawer-tab-registry').click();
    await page.getByTestId('drawer-section-registry').waitFor({ state: 'visible', timeout: 5000 });
    const box = page.getByTestId(`drawer-registry-clause-${GEO_CLAUSE_KEY}`);
    await expect(box, 'drawer surfaces the geo clause').toHaveCount(1, { timeout: 20000 });
    return box;
}

/** Save the draft, landing back on the designer hub, and DISCOVER the slug
 *  the canvas assigned from the hub's drafts list (drafts carry a random
 *  `asm-draft-*` handle since the content-derived-slug migration — the UI is
 *  the only source of it; a name-derived slug is a retired model). */
async function saveDraft(page: Page): Promise<string> {
    await expect(page.getByTestId('designer-save')).toBeEnabled({ timeout: 5000 });
    await page.getByTestId('designer-save').click();
    // Save lands on the hub, preserving ?e2e=devnet in the query.
    await page.waitForURL(/\/assemblies\/designer\/?(\?|$)/, { timeout: 15000 });
    const row = page.locator('[data-testid^="draft-row-"]').first();
    await row.waitFor({ state: 'visible', timeout: 15000 });
    const testId = await row.getAttribute('data-testid');
    const slug = testId?.replace(/^draft-row-/, '');
    expect(slug, 'the hub lists the saved draft').toBeTruthy();
    return slug as string;
}

/** Reopen the saved draft in the editor. */
async function reopenDraft(page: Page, slug: string) {
    await page.goto(`/assemblies/designer/edit?slug=${slug}&e2e=devnet`, { waitUntil: 'domcontentloaded' });
    await page.getByTestId('designer-canvas-toolbar').waitFor({ timeout: 30000 });
}

test.describe('Designer AgreementDrawer (devnet)', () => {
    test.setTimeout(180_000);

    test('toggling the geo clause persists through save and reload — both directions; editors gate on design.fills', async ({ page }) => {
        await page.goto('/assemblies/designer/new?fresh=1&e2e=devnet', { waitUntil: 'domcontentloaded' });
        await page.getByTestId('designer-canvas-toolbar').waitFor({ timeout: 30000 });
        await page.getByTestId('designer-saved-hint').waitFor({ timeout: 15000 });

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
        const consentToggle = page.getByTestId(`drawer-registry-clause-${CONSENT_CLAUSE_KEY}`);
        await expect(consentToggle, 'drawer surfaces the consent clause').toHaveCount(1, { timeout: 20000 });
        await consentToggle.check();
        await expect(
            page.getByTestId(`drawer-field-${CONSENT_CLAUSE_KEY}-documents-add`),
            'a designer-fills clause renders its design-time editors (the tailoring affix)',
        ).toBeVisible({ timeout: 10000 });
        await consentToggle.uncheck();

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
        await page.goto('/assemblies/designer/new?fresh=1&e2e=devnet', { waitUntil: 'domcontentloaded' });
        await page.getByTestId('designer-canvas-toolbar').waitFor({ timeout: 30000 });
        await page.getByTestId('designer-saved-hint').waitFor({ timeout: 15000 });

        // ── Orders and an edge: two children under the root, the second also
        //    following the first (the add-parent affordance). ────────────────
        const orderNodes = page.locator('[data-testid^="order-node-"]:not([data-testid$="-delete"])');
        await expect(orderNodes).toHaveCount(1, { timeout: 10000 });
        const idsOf = () => orderNodes.evaluateAll((els) =>
            els.map((el) => el.getAttribute('data-testid')!.replace('order-node-', '')));
        const [rootId] = await idsOf();
        await page.getByTestId(`btn-add-suborder-${rootId}`).click();
        await expect(orderNodes).toHaveCount(2, { timeout: 10000 });
        const bId = (await idsOf()).find((id) => id !== rootId)!;
        await page.getByTestId(`btn-add-suborder-${rootId}`).click();
        await expect(orderNodes).toHaveCount(3, { timeout: 10000 });
        const cId = (await idsOf()).find((id) => id !== rootId && id !== bId)!;
        await page.getByTestId(`select-add-parent-${cId}`).selectOption(bId);

        // ── A clause composed on the root in the drawer ───────────────────────
        const geoToggle = await openGeoToggle(page);
        await geoToggle.check();

        // ── An assembly-scoped term ──────────────────────────────────────────
        const forumToggle = page.getByTestId(`assembly-terms-clause-${FORUM_CLAUSE_KEY}`);
        await expect(forumToggle, 'the assembly-terms panel surfaces the forum clause').toHaveCount(1, { timeout: 20000 });
        await forumToggle.check();

        // ── The editorial identity; the description left half typed, no blur ─
        const name = `Reload keeps work ${Date.now()}`;
        await page.getByTestId('designer-name-input').fill(name);
        await page.getByTestId('designer-summary-input').fill('Two legs, one join');
        await page.getByTestId('designer-description-input').pressSequentially('The buyer rec');

        // The composition's identity, as the canvas states it before leaving:
        // its slug and hash, or the reason the build refuses it.
        const identity = page.getByTestId('designer-composition-identity');
        await expect(identity).toBeVisible({ timeout: 30000 });
        // textContent, as toHaveText reads it: innerText adds line breaks between blocks.
        const identityBefore = ((await identity.textContent()) ?? '').trim();
        expect(identityBefore.length, 'the canvas states the composition identity').toBeGreaterThan(0);

        // Nothing was saved as a named draft: this is unsaved work.
        const namedDrafts = await page.evaluate(() => window.localStorage.getItem('figaro:designer:drafts'));
        expect(JSON.parse(namedDrafts ?? '[]') as unknown[], 'no Save was pressed').toHaveLength(0);

        const expectWorkBack = async (when: string) => {
            await page.getByTestId('designer-canvas-toolbar').waitFor({ timeout: 30000 });
            await page.getByTestId('designer-saved-hint').waitFor({ timeout: 15000 });
            await expect(orderNodes, `${when}: the three orders are back`).toHaveCount(3, { timeout: 10000 });
            expect((await idsOf()).sort(), `${when}: the same orders`).toEqual([rootId, bId, cId].sort());
            // The edges, read out of the autosave the canvas wrote.
            const follows = await page.evaluate(() => {
                const raw = window.localStorage.getItem('figaro:designer:autosave:new');
                const snap = raw ? JSON.parse(raw) as { orders: Array<{ orderHash: string; follows?: string[] }> } : null;
                return Object.fromEntries((snap?.orders ?? []).map((o) => [o.orderHash, o.follows ?? []]));
            });
            expect(follows[cId], `${when}: the third order still follows the root and the second`).toEqual([rootId, bId]);
            expect(follows[bId], `${when}: the second order still follows the root`).toEqual([rootId]);
            await expect(page.getByTestId('designer-name-input'), `${when}: the name`).toHaveValue(name);
            await expect(page.getByTestId('designer-summary-input'), `${when}: the summary`).toHaveValue('Two legs, one join');
            await expect(page.getByTestId('designer-description-input'), `${when}: the half-typed description`).toHaveValue('The buyer rec');
            await expect(
                page.getByTestId(`assembly-terms-clause-${FORUM_CLAUSE_KEY}`),
                `${when}: the assembly term`,
            ).toBeChecked({ timeout: 20000 });
            await expect(identity, `${when}: the same composition identity`).toHaveText(identityBefore, { timeout: 30000 });
            await expect(await openGeoToggle(page), `${when}: the clause composed on the root`).toBeChecked();
        };

        // ── Reload ───────────────────────────────────────────────────────────
        await page.reload({ waitUntil: 'domcontentloaded' });
        await expectWorkBack('after a reload');

        // ── Away to another route, then back with the browser's back button ──
        await page.goto('/assemblies/designer?e2e=devnet', { waitUntil: 'domcontentloaded' });
        await expect(page.getByTestId('designer-canvas-toolbar')).toHaveCount(0);
        await page.goBack({ waitUntil: 'domcontentloaded' });
        await expect(page).toHaveURL(/\/assemblies\/designer\/new/);
        await expectWorkBack('after the back button');
    });

    test('unsaved edits to a saved draft survive a reload, and leaving the page and coming back with the back button', async ({ page }) => {
        await page.goto('/assemblies/designer/new?fresh=1&e2e=devnet', { waitUntil: 'domcontentloaded' });
        await page.getByTestId('designer-canvas-toolbar').waitFor({ timeout: 30000 });
        await page.getByTestId('designer-saved-hint').waitFor({ timeout: 15000 });

        // ── A saved draft: one root order and a name ─────────────────────────
        const savedName = `Edit route keeps work ${Date.now()}`;
        await page.getByTestId('designer-name-input').fill(savedName);
        const slug = await saveDraft(page);
        await reopenDraft(page, slug);
        await page.getByTestId('designer-saved-hint').waitFor({ timeout: 15000 });
        await expect(page.getByTestId('designer-name-input'), 'the draft opens as saved').toHaveValue(savedName);

        // ── Unsaved edits: a second order, a clause composed on the root, a
        //    new name and a half-typed description, no blur and no Save ──────
        const orderNodes = page.locator('[data-testid^="order-node-"]:not([data-testid$="-delete"])');
        await expect(orderNodes).toHaveCount(1, { timeout: 10000 });
        const idsOf = () => orderNodes.evaluateAll((els) =>
            els.map((el) => el.getAttribute('data-testid')!.replace('order-node-', '')));
        const [rootId] = await idsOf();
        await page.getByTestId(`btn-add-suborder-${rootId}`).click();
        await expect(orderNodes).toHaveCount(2, { timeout: 10000 });
        const childId = (await idsOf()).find((id) => id !== rootId)!;
        const geoToggle = await openGeoToggle(page);
        await geoToggle.check();
        const editedName = `${savedName}, edited`;
        await page.getByTestId('designer-name-input').fill(editedName);
        await page.getByTestId('designer-description-input').pressSequentially('The buyer rec');

        const identity = page.getByTestId('designer-composition-identity');
        await expect(identity).toBeVisible({ timeout: 30000 });
        // textContent, as toHaveText reads it: innerText adds line breaks between blocks.
        const identityBefore = ((await identity.textContent()) ?? '').trim();
        expect(identityBefore.length, 'the canvas states the composition identity').toBeGreaterThan(0);

        // The saved draft still holds what was saved: the edits are unsaved.
        const storedName = await page.evaluate((s) => {
            const raw = window.localStorage.getItem(`figaro:designer:drafts:${s}`);
            return raw ? (JSON.parse(raw) as { name: string }).name : null;
        }, slug);
        expect(storedName, 'no Save was pressed after the edits').toBe(savedName);

        const expectEditsBack = async (when: string) => {
            await page.getByTestId('designer-canvas-toolbar').waitFor({ timeout: 30000 });
            await page.getByTestId('designer-saved-hint').waitFor({ timeout: 15000 });
            await expect(orderNodes, `${when}: both orders are back`).toHaveCount(2, { timeout: 10000 });
            expect((await idsOf()).sort(), `${when}: the same orders`).toEqual([rootId, childId].sort());
            await expect(page.getByTestId('designer-name-input'), `${when}: the edited name`).toHaveValue(editedName);
            await expect(page.getByTestId('designer-description-input'), `${when}: the half-typed description`).toHaveValue('The buyer rec');
            await expect(identity, `${when}: the same composition identity`).toHaveText(identityBefore, { timeout: 30000 });
            await expect(await openGeoToggle(page), `${when}: the clause composed on the root`).toBeChecked();
        };

        // ── Reload ───────────────────────────────────────────────────────────
        await page.reload({ waitUntil: 'domcontentloaded' });
        await expect(page).toHaveURL(new RegExp(`/assemblies/designer/edit\\?slug=${slug}`));
        await expectEditsBack('after a reload');

        // ── Away to another route, then back with the browser's back button ──
        await page.goto('/assemblies/designer?e2e=devnet', { waitUntil: 'domcontentloaded' });
        await expect(page.getByTestId('designer-canvas-toolbar')).toHaveCount(0);
        await page.goBack({ waitUntil: 'domcontentloaded' });
        await expect(page).toHaveURL(new RegExp(`/assemblies/designer/edit\\?slug=${slug}`));
        await expectEditsBack('after the back button');
    });

    test('an enum design fill renders its spec labels, and changing its value moves the composition identity', async ({ page }) => {
        await page.goto('/assemblies/designer/new?fresh=1&e2e=devnet', { waitUntil: 'domcontentloaded' });
        await page.getByTestId('designer-canvas-toolbar').waitFor({ timeout: 30000 });

        // The canvas states its composition identity as soon as there is a
        // composition to identify — derived from the same walk publish
        // anchors. The designer composes the commerce clause first, as any
        // clause: nothing is written in.
        const rootNode = page.locator('[data-testid^="order-node-"]:not([data-testid$="-delete"])').first();
        await rootNode.waitFor({ state: 'visible', timeout: 10000 });
        await rootNode.click();
        await page.getByTestId('agreement-drawer').waitFor({ state: 'visible', timeout: 10000 });
        await page.getByTestId('drawer-tab-registry').click();
        await expect(page.getByTestId('drawer-mandatory-article'), 'no clause is written in without a choice').toHaveCount(0);
        const commerceToggle = page.getByTestId(`drawer-registry-clause-${keyOf('figaro-commerce')}`);
        await expect(commerceToggle, 'the drawer offers the commerce clause as a checkbox').toHaveCount(1, { timeout: 30000 });
        await commerceToggle.check();
        const hashReadout = page.getByTestId('designer-assembly-hash');
        await expect(hashReadout).toBeVisible({ timeout: 30000 });
        const before = await hashReadout.getAttribute('title');
        expect(before, 'the identity readout carries the full assembly hash').toMatch(/^0x[0-9a-f]{64}$/);

        // Compose the regime clause on the root order.
        const regimeToggle = page.getByTestId(`drawer-registry-clause-${REGIME_CLAUSE_KEY}`);
        await expect(regimeToggle, 'the drawer surfaces the regime clause').toHaveCount(1, { timeout: 20000 });
        await regimeToggle.check();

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
        await expect(hashReadout).not.toHaveAttribute('title', before!, { timeout: 10000 });
        const first = await hashReadout.getAttribute('title');

        // Pick a DIFFERENT regime — same clauses, same topology, one changed
        // design fill: a different assembly hash, i.e. a sibling assembly.
        await page.getByTestId(`drawer-field-${REGIME_CLAUSE_KEY}-${REGIME_FIELD}-${tokens[1]}`).check();
        await expect(
            hashReadout,
            'flipping a design fill is a DIFFERENT assembly, visibly — not a silent mutation of the same one',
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
        await page.goto('/assemblies/designer/new?fresh=1&e2e=devnet', { waitUntil: 'domcontentloaded' });
        await page.getByTestId('designer-canvas-toolbar').waitFor({ timeout: 30000 });
        await page.getByTestId('designer-saved-hint').waitFor({ timeout: 15000 });

        // ── Compose two terms on the root order, through the drawer ──────────
        const rootNode = page.locator('[data-testid^="order-node-"]:not([data-testid$="-delete"])').first();
        await rootNode.waitFor({ state: 'visible', timeout: 10000 });
        const orderId = await rootNode.getAttribute('data-order-id');
        expect(orderId, 'the canvas node carries its order id').toBeTruthy();
        await rootNode.click();
        await page.getByTestId('agreement-drawer').waitFor({ state: 'visible', timeout: 10000 });
        await page.getByTestId('drawer-tab-registry').click();
        await page.getByTestId('drawer-section-registry').waitFor({ state: 'visible', timeout: 5000 });
        for (const clauseKey of [SCHEDULE_CLAUSE_KEY, ACCEPTANCE_CLAUSE_KEY]) {
            const box = page.getByTestId(`drawer-registry-clause-${clauseKey}`);
            await expect(box, `the drawer surfaces ${clauseKey}`).toHaveCount(1, { timeout: 20000 });
            await box.check();
        }

        // ── Compose one ASSEMBLY-scoped term — a dispute forum, composed once
        //    for the whole design and folded into every agreement at checkout ──
        const forumToggle = page.getByTestId(`assembly-terms-clause-${FORUM_CLAUSE_KEY}`);
        await expect(forumToggle, 'the assembly-terms panel surfaces the forum clause').toHaveCount(1, { timeout: 20000 });
        await forumToggle.check();

        // The canvas states the composition on the node itself — the reading the
        // review must reproduce. Each chip carries its clause's name and key as its tooltip.
        const canvasChips = page.locator(`[data-testid="node-clauses-${orderId}"] span[title]`);
        await expect(canvasChips, 'the canvas node states both composed terms').toHaveCount(2, { timeout: 10000 });

        // The identity the canvas shows is the one the review must show.
        const canvasHash = await page.getByTestId('designer-assembly-hash').getAttribute('title');
        expect(canvasHash, 'the canvas states a full assembly hash').toMatch(/^0x[0-9a-f]{64}$/);

        // Publishing needs the editorial identity; Review is the gate before it.
        await page.getByTestId('designer-name-input').fill(`Review fidelity ${Date.now()}`);
        await page.getByTestId('designer-summary-input').fill('The review states what the canvas holds.');
        await page.getByTestId('designer-description-input').fill('Two order terms and one assembly term, composed through the UI.');
        await expect(page.getByTestId('designer-review')).toBeEnabled({ timeout: 5000 });

        // ── Review: the CLIENT-SIDE transition, with no reload to re-hydrate ──
        await page.getByTestId('designer-review').click();
        await page.waitForURL(/\/assemblies\/designer\/view\/?\?slug=asm-/, { timeout: 15000 });
        await expect(page.getByTestId('view-source-badge')).toContainText('review', { timeout: 30000 });

        // No order may read as termless when the canvas composed its terms.
        await expect(
            page.locator('[data-testid^="node-clauses-empty-"]'),
            'the review never says "no terms yet" for an order the canvas composed',
        ).toHaveCount(0);
        const reviewChips = page.locator(`[data-testid="node-clauses-${orderId}"] span[title]`);
        await expect(reviewChips, 'the review states both composed terms on the same order').toHaveCount(2, { timeout: 20000 });
        // Both terms are the registrations the drawer offered, by key.
        for (const clauseKey of [SCHEDULE_CLAUSE_KEY, ACCEPTANCE_CLAUSE_KEY]) {
            await expect(
                composedClauseChip(page, clauseKey, orderId!),
                `the review names ${clauseKey} on the order that composed it`,
            ).toHaveCount(1);
        }

        // The assembly-scoped term travels too — invisible here, it would be
        // anchored unread.
        await expect(
            page.getByTestId('view-assembly-terms').getByTestId(`assembly-terms-clause-${FORUM_CLAUSE_KEY}`),
            'the review states the assembly-scoped term the canvas composed',
        ).toBeChecked({ timeout: 20000 });

        // The drawer agrees with the chips: the composed clauses are ticked.
        await page.locator(`[data-order-id="${orderId}"]`).first().click();
        await page.getByTestId('agreement-drawer').waitFor({ state: 'visible', timeout: 10000 });
        await page.getByTestId('drawer-tab-registry').click();
        for (const clauseKey of [SCHEDULE_CLAUSE_KEY, ACCEPTANCE_CLAUSE_KEY]) {
            await expect(
                page.getByTestId(`drawer-registry-clause-${clauseKey}`),
                `the review drawer shows ${clauseKey} composed`,
            ).toBeChecked({ timeout: 20000 });
        }

        // One assembly, one hash: the identity reviewed is the identity composed.
        await expect(
            page.getByTestId('designer-assembly-hash'),
            'the review carries the canvas composition, byte for byte',
        ).toHaveAttribute('title', canvasHash!, { timeout: 20000 });

        // …and publish is reachable, because the reviewed bytes ARE the draft's.
        await expect(page.getByTestId('review-confirm-publish')).toBeEnabled({ timeout: 30000 });
        await expect(page.getByTestId('review-composition-error')).toHaveCount(0);
    });
});
