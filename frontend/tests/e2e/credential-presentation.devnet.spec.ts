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
import { primeRegisteredClauseSpecs, openOrderRegistry, canvasOrders, openNewDesign, saveDraft, reopenDraft, credentialProofClause, composeClauseOn } from './devnet-helpers';

/** The registered clause that declares a committed field of the request
 *  format, with that field's name. */
let REQUEST_CLAUSE: { key: Hex; request: string };

test.beforeAll(async () => {
    await primeRegisteredClauseSpecs();
    REQUEST_CLAUSE = credentialProofClause();
});

test.describe('A credential presentation request at design time (devnet)', () => {
    test.setTimeout(180_000);

    test('the designer fills the request from its parts; a broken part is refused; the request survives save and reload', async ({ page }) => {
        await openNewDesign(page);

        await canvasOrders(page).openRoot();
        await composeClauseOn(page, REQUEST_CLAUSE.key, undefined, 'the drawer surfaces the clause');

        const base = `drawer-field-${REQUEST_CLAUSE.key}-${REQUEST_CLAUSE.request}`;
        await expect(page.getByTestId(`${base}-standard`), 'the request renders its own input, by format').toBeVisible({ timeout: 10000 });
        await page.getByTestId(`${base}-holder-seller`).check();
        await page.getByTestId(`${base}-standard`).fill('ietf-sd-jwt-vc');
        await page.getByTestId(`${base}-query`).fill('{ not json');
        await expect(page.getByTestId(`${base}-refused`), 'a query that is not JSON is refused').toContainText('$.query');
        await page.getByTestId(`${base}-query`).fill('{"id":"license","format":"dc+sd-jwt","claims":[{"path":["licensed"]}]}');
        await page.getByTestId(`${base}-issuers`).fill('https://issuer.example');
        await expect(page.getByTestId(`${base}-refused`), 'a whole request is accepted').toHaveCount(0);

        const slug = await saveDraft(page);

        await reopenDraft(page, slug);
        await canvasOrders(page).openRoot();
        await openOrderRegistry(page);
        await expect(page.getByTestId(`${base}-standard`), 'the request survives save and reload').toHaveValue('ietf-sd-jwt-vc', { timeout: 20000 });
        await expect(page.getByTestId(`${base}-issuers`)).toHaveValue('https://issuer.example');
    });
});
