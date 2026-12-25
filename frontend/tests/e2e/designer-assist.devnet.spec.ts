// lint-allow-no-chain-facts: drafts live in localStorage; this spec writes nothing to the chain.
/**
 * designer-assist.devnet.spec.ts
 *
 * COMPOSITION-ASSIST — the canvas's hand-off surface to the designer's own
 * agent (punch-list block 9). The world is the public ecosystem seam
 * (`figaro-process-designer` runs in the USER's runtime, for the user's
 * wallet); the canvas's job is the round-trip process design: export the current
 * draft as the canonical Process design JSON, and import a process design back
 * onto the live canvas as ordinary unsaved state.
 *
 * This spec proves the round-trip through the UI on both ends: compose a
 * two-order draft with a clause selection, export it from the assist panel,
 * reset the canvas blank, paste the exported process design back, and watch the
 * composition — nodes, clause selection, editorial name — return. The
 * exported JSON stands in for the agent leg: the process design IS the interface,
 * so a round-tripped export exercises exactly what an agent-composed
 * process design exercises.
 */
import { test, expect } from './devnet-multi-test';
import type { Hex } from 'viem';
import { keyOf, primeRegisteredClauseSpecs, openFreshDesigner, canvasOrders, openOrderRegistry, composeCommerceOn, registryClause, composeClauseOn } from './devnet-helpers';

let PROCESS_CLAUSE: Hex;
test.beforeAll(async () => {
    // Clause KEYS, located by the names their specs carry over the specs the
    // chain registered — never a hardcoded key.
    await primeRegisteredClauseSpecs();
    PROCESS_CLAUSE = keyOf('figaro-merchant-process');
});

test.describe('COMPOSITION-ASSIST — export the draft, import a process design, composing stays the designer\'s act (devnet)', () => {
    test.setTimeout(180_000);

    test('a composed draft round-trips through the assist panel', async ({ page }) => {
        // ── COMPOSE: root + one sub-order; select a clause on the sub. ──
        await openFreshDesigner(page);

        const canvas = canvasOrders(page);
        const orderNodes = canvas.nodes;
        const rootId = await canvas.soleRootId();
        await canvas.openRoot();
        const subId = await canvas.addUnder(rootId);

        // The root order composes the commerce clause, as any clause: an
        // order composing no clause does not build.
        await composeCommerceOn(page, [rootId]);

        await composeClauseOn(page, PROCESS_CLAUSE, subId);

        await page.getByTestId('designer-name-input').fill('Assist round trip');
        // The export is the process design publish would anchor.

        // ── EXPORT: the assist panel serializes the live draft. ──
        await page.getByTestId('designer-assist-open').click();
        await page.getByTestId('designer-assist-panel').waitFor({ state: 'visible', timeout: 10000 });
        const exported = await page.getByTestId('designer-assist-process-design').inputValue();
        // The handoff is the process design (one agreement per drawn order, each
        // binding an agreement by key) beside the agreements composed for it.
        const { processDesign, agreements } = JSON.parse(exported) as {
            processDesign: { name?: string; agreements: Array<{ id: string; agreementHash: string }> };
            agreements: Record<string, { clauses: Record<string, unknown> }>;
        };
        expect(processDesign.name, 'the editorial name rides the process design').toBe('Assist round trip');
        expect(processDesign.agreements, 'one agreement per drawn order').toHaveLength(2);
        expect(
            processDesign.agreements.some((entry) => PROCESS_CLAUSE in (agreements[entry.agreementHash]?.clauses ?? {})),
            'the drawer selection lands in the exported composition',
        ).toBe(true);

        // Close the panel, then RESET the canvas to blank — the import must
        // rebuild the composition from the process design alone.
        await page.keyboard.press('Escape');
        await page.getByTestId('designer-reset').click();
        await expect(orderNodes).toHaveCount(1, { timeout: 10000 });
        await expect(page.getByTestId('designer-name-input')).toHaveValue('');

        // ── IMPORT: paste the exported process design back (the agent-leg stand-in). ──
        await page.getByTestId('designer-assist-open').click();
        await page.getByTestId('designer-assist-panel').waitFor({ state: 'visible', timeout: 10000 });
        await page.getByTestId('designer-assist-import-input').fill(exported);
        await page.getByTestId('designer-assist-import').click();

        // The panel closes; the composition is back on the canvas.
        await expect(page.getByTestId('designer-assist-panel')).toHaveCount(0, { timeout: 10000 });
        await expect(orderNodes, 'both orders return from the process design').toHaveCount(2, { timeout: 10000 });
        await expect(page.getByTestId('designer-name-input')).toHaveValue('Assist round trip');

        // The clause selection survived: the non-root node's registry tab
        // shows the process design clause checked.
        const importedIds = await canvas.ids();
        await canvas.openRoot();
        let found = false;
        for (const id of importedIds) {
            await openOrderRegistry(page, id);
            if (await registryClause(page, PROCESS_CLAUSE).isChecked()) {
                found = true;
                break;
            }
        }
        expect(found, 'the imported composition carries the clause selection').toBe(true);
    });
});
