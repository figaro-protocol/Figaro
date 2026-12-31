// lint-allow-no-chain-facts: the design lives in the browser's storage until publish; this spec publishes nothing.
/**
 * designer-review-reload.devnet.spec.ts — the Review screen keeps the design
 * the canvas holds, on the client-side transition, through a reload, and
 * through the browser's back button to the canvas.
 *
 * The Review screen is the last reading a designer makes before an
 * irreversible anchor. It is asserted FIRST on the client-side transition the
 * Review button performs (`router.push`), before any `page.goto()` or reload
 * could hydrate it again from storage: what it states there is what the
 * canvas handed it. Then:
 *
 *   reload  the Review screen, loaded again from the draft the Review button
 *           saved, states the same orders, the same clauses on each, the same
 *           process-design-scoped term and the same composition hash.
 *   back    the browser's back button returns to the canvas
 *           (/processes/designer/new), which resumes the new design's
 *           autosave: the same orders, the same clauses, the same term, the
 *           same editorial identity and the same composition hash.
 *
 * The composition: a root order and a child order, a clause composed on each
 * in the drawer, one process-design-scoped term and the editorial identity. Every
 * clause key is located by name over the specs the chain registered.
 *
 * Requires Anvil + ./scripts/devup.sh (deploy + populate) + Kubo + :3100.
 */
import { test, expect } from './devnet-multi-test';
import type { Hex } from 'viem';
import { keyOf, primeRegisteredClauseSpecs, canvasOrders, waitForDesignerCanvas, openNewDesign, composeClauseOn, composeProcessDesignClause, processDesignClause, reviewDraft, reviewedProcessDesignHash, expectNoEmptyNodes } from './devnet-helpers';
import { composedClauseChip } from './probeProcessDesign';

let GEO_CLAUSE_KEY: Hex;
let SCHEDULE_CLAUSE_KEY: Hex;
let FORUM_CLAUSE_KEY: Hex;
test.beforeAll(async () => {
    await primeRegisteredClauseSpecs();
    GEO_CLAUSE_KEY = keyOf('figaro-geolocation');
    SCHEDULE_CLAUSE_KEY = keyOf('figaro-schedule');
    FORUM_CLAUSE_KEY = keyOf('figaro-arbitration-kleros');
});

test.describe('Designer Review keeps the design — client-side, reload, back (devnet)', () => {
    test.setTimeout(180_000);

    test('the Review screen states the canvas composition before any navigation, after a reload, and the back button returns the same design to the canvas', async ({ page }) => {
        await openNewDesign(page);

        // ── COMPOSE: a root and a child, a clause on each, one process design clause,
        //    the editorial identity. ──
        const canvas = canvasOrders(page);
        const rootId = await canvas.soleRootId();
        const childId = await canvas.addUnder(rootId);
        // The canvas holds two orders, so the drawer shows its per-order tabs.
        for (const [orderId, clauseKey] of [[rootId, GEO_CLAUSE_KEY], [childId, SCHEDULE_CLAUSE_KEY]] as const) {
            await canvas.open(orderId);
            await composeClauseOn(page, clauseKey, orderId);
        }
        await composeProcessDesignClause(page, FORUM_CLAUSE_KEY);

        const name = `Review keeps the design ${Date.now()}`;
        const summary = 'A root and a child order, each with its own term.';
        const description = 'Two orders, a clause on each, one dispute forum for the whole design.';

        // ── REVIEW: the client-side transition. What the canvas states before
        //    it: a chip per composed clause on its own order, and one
        //    composition hash. ──
        let canvasHash = '';
        const handle = await reviewDraft(page, { name, summary, description }, async () => {
            await expect(composedClauseChip(page, GEO_CLAUSE_KEY, rootId), 'the canvas states the root\'s clause').toHaveCount(1, { timeout: 10000 });
            await expect(composedClauseChip(page, SCHEDULE_CLAUSE_KEY, childId), 'the canvas states the child\'s clause').toHaveCount(1, { timeout: 10000 });
            canvasHash = await reviewedProcessDesignHash(page, 'the canvas states its composition');
        });

        /** The composition the Review screen states, read against the canvas. */
        const expectReviewStatesTheDesign = async (when: string) => {
            await expect(page.getByTestId('view-source-badge'), `${when}: the review screen`).toContainText('review', { timeout: 30000 });
            await expectNoEmptyNodes(page, `${when}: no order reads as termless`);
            await expect(composedClauseChip(page, GEO_CLAUSE_KEY, rootId), `${when}: the root's clause, on the root`).toHaveCount(1, { timeout: 30000 });
            await expect(composedClauseChip(page, SCHEDULE_CLAUSE_KEY, childId), `${when}: the child's clause, on the child`).toHaveCount(1, { timeout: 30000 });
            await expect(
                processDesignClause(page.getByTestId('view-process-design-clauses'), FORUM_CLAUSE_KEY),
                `${when}: the process-design-scoped term`,
            ).toBeChecked({ timeout: 30000 });
            await expect(page.getByTestId('view-summary'), `${when}: the summary`).toHaveText(summary);
            await expect(page.getByTestId('designer-process-design-hash'), `${when}: the composition hash the canvas showed`)
                .toHaveAttribute('title', canvasHash, { timeout: 30000 });
        };

        // The review, before any navigation of the page.
        await expectReviewStatesTheDesign('on the client-side transition');

        // ── RELOAD: the Review screen loads again from the saved draft. ──
        await page.reload({ waitUntil: 'domcontentloaded' });
        expect(new URL(page.url()).searchParams.get('slug'), 'the reload stays on the same draft').toBe(handle);
        await expectReviewStatesTheDesign('after a reload');

        // ── BACK: the browser's back button returns the design to the canvas. ──
        await page.goBack({ waitUntil: 'domcontentloaded' });
        await expect(page).toHaveURL(/\/processes\/designer\/new\/?(\?|$)/);
        await waitForDesignerCanvas(page);
        await expect(canvas.nodes, 'after the back button: both orders').toHaveCount(2, { timeout: 10000 });
        expect((await canvas.ids()).sort(), 'after the back button: the same orders').toEqual([rootId, childId].sort());
        await expect(composedClauseChip(page, GEO_CLAUSE_KEY, rootId), 'after the back button: the root\'s clause').toHaveCount(1, { timeout: 30000 });
        await expect(composedClauseChip(page, SCHEDULE_CLAUSE_KEY, childId), 'after the back button: the child\'s clause').toHaveCount(1, { timeout: 30000 });
        await expect(processDesignClause(page, FORUM_CLAUSE_KEY), 'after the back button: the process design clause')
            .toBeChecked({ timeout: 30000 });
        await expect(page.getByTestId('designer-name-input'), 'after the back button: the name').toHaveValue(name);
        await expect(page.getByTestId('designer-summary-input'), 'after the back button: the summary').toHaveValue(summary);
        await expect(page.getByTestId('designer-description-input'), 'after the back button: the description').toHaveValue(description);
        await expect(page.getByTestId('designer-process-design-hash'), 'after the back button: the same composition hash')
            .toHaveAttribute('title', canvasHash, { timeout: 30000 });
    });
});
