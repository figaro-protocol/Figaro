// lint-allow-no-chain-facts: the design leg keeps its draft in localStorage; this spec writes nothing to the chain.
/**
 * credential-presentation.devnet.spec.ts
 *
 * The design leg of a credential presentation, through the UI. A clause
 * whose committed field declares the presentation request format is found
 * among the clauses the list of keys holds (chain → IPFS), by its declared
 * format, never by a name; the designer composes it on a fresh order, and the
 * drawer renders the request's own input (holder, standard, what must be
 * shown, the issuers) rather than a text box. Text that breaks the format is
 * refused with the reason; a whole request is accepted, and it survives save
 * and reload.
 *
 * The counterparty's outcome on /sign, the holder's attach panel there, the
 * stage attestation and the audit page's check run again are
 * `credential-presentation-runtime.devnet.spec.ts`, over orders built out of
 * band. The buyer's attach panel at checkout needs a registered process
 * design that composes such a clause; the devnet seed carries none, so the
 * unit suite holds it (`tests/components/CommitmentSharePanelPresentations.test.tsx`).
 *
 * Requires Anvil + ./scripts/deploy-local.sh + Kubo + the dev server, and the
 * clauses the seed registers.
 */
import { test, expect } from './devnet-multi-test';
import type { Hex } from 'viem';
import { PRESENTATION_REQUEST_FORMAT, type ClauseSpec } from '@figaro-protocol/sdk/clauses';
import { keyOf, primeRegisteredClauseSpecs } from './devnet-helpers';
import { specSource } from '@/lib/shared/clauseSpecSource';

/** The registered clause that declares one committed field of the request
 *  format and names it among its designer fills, with that field's name. */
let REQUEST_CLAUSE: { key: Hex; field: string };

test.beforeAll(async () => {
    await primeRegisteredClauseSpecs();
    // Located by the name its spec carries over the specs the chain
    // registered, then checked by its declared format: the test fails, never
    // skips, when no registered clause declares the format.
    const key = keyOf('figaro-credential-proof');
    const spec = specSource().get(key) as ClauseSpec | undefined;
    const field = spec?.fields.find((f) => f.type === 'string' && f.format === PRESENTATION_REQUEST_FORMAT);
    expect(field, 'a registered clause declares a committed field of the presentation request format').toBeTruthy();
    REQUEST_CLAUSE = { key, field: field!.name };
});

test.describe('A credential presentation request at design time (devnet)', () => {
    test.setTimeout(180_000);

    test('the designer fills the request from its parts; a broken part is refused; the request survives save and reload', async ({ page }) => {
        await page.goto('/processes/designer/new?fresh=1&e2e=devnet', { waitUntil: 'domcontentloaded' });
        await page.getByTestId('designer-canvas-toolbar').waitFor({ timeout: 30000 });
        await page.getByTestId('designer-saved-hint').waitFor({ timeout: 15000 });

        const rootNode = page.locator('[data-testid^="order-node-"]:not([data-testid$="-delete"])').first();
        await rootNode.click();
        await page.getByTestId('agreement-drawer').waitFor({ state: 'visible', timeout: 10000 });
        await page.getByTestId('drawer-tab-registry').click();
        const toggle = page.getByTestId(`drawer-registry-clause-${REQUEST_CLAUSE.key}`);
        await expect(toggle, 'the drawer surfaces the clause').toHaveCount(1, { timeout: 20000 });
        await toggle.check();

        const base = `drawer-field-${REQUEST_CLAUSE.key}-${REQUEST_CLAUSE.field}`;
        await expect(page.getByTestId(`${base}-standard`), 'the request renders its own input, by format').toBeVisible({ timeout: 10000 });
        await page.getByTestId(`${base}-holder-seller`).check();
        await page.getByTestId(`${base}-standard`).fill('ietf-sd-jwt-vc');
        await page.getByTestId(`${base}-query`).fill('{ not json');
        await expect(page.getByTestId(`${base}-refused`), 'a query that is not JSON is refused').toContainText('$.query');
        await page.getByTestId(`${base}-query`).fill('{"id":"license","format":"dc+sd-jwt","claims":[{"path":["licensed"]}]}');
        await page.getByTestId(`${base}-issuers`).fill('https://issuer.example');
        await expect(page.getByTestId(`${base}-refused`), 'a whole request is accepted').toHaveCount(0);

        await page.getByTestId('designer-save').click();
        await page.waitForURL(/\/processes\/designer\/?(\?|$)/, { timeout: 15000 });
        const row = page.locator('[data-testid^="draft-row-"]').first();
        await row.waitFor({ state: 'visible', timeout: 15000 });
        const slug = (await row.getAttribute('data-testid'))!.replace(/^draft-row-/, '');

        await page.goto(`/processes/designer/edit?slug=${slug}&e2e=devnet`, { waitUntil: 'domcontentloaded' });
        await page.getByTestId('designer-canvas-toolbar').waitFor({ timeout: 30000 });
        await page.locator('[data-testid^="order-node-"]:not([data-testid$="-delete"])').first().click();
        await page.getByTestId('agreement-drawer').waitFor({ state: 'visible', timeout: 10000 });
        await page.getByTestId('drawer-tab-registry').click();
        await expect(page.getByTestId(`${base}-standard`), 'the request survives save and reload').toHaveValue('ietf-sd-jwt-vc', { timeout: 20000 });
        await expect(page.getByTestId(`${base}-issuers`)).toHaveValue('https://issuer.example');
    });
});
