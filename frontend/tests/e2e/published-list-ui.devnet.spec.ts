/**
 * published-list-ui.devnet.spec.ts
 *
 * Phase 5 item A8: the `PublishedList` surface on /processes/designer.
 * No devnet spec touched its two row actions before.
 *
 * The spec publishes a real process design through the canvas (the only way
 * to get a genuinely valid process design — publish derives it from a
 * live design snapshot, so hand-rolling the process design JSON
 * would test fork/inspect against a shape the designer never emits),
 * then exercises both `PublishedList` controls:
 *
 *   - Inspect (`published-inspect-<slug>`) → /processes/designer/view?slug=<slug>
 *   - Fork    (`published-fork-<slug>`)    → /processes/designer/edit?slug=<forkSlug>
 *
 * Additive UI-tier coverage over the published list.
 *
 * Requires Anvil + ./deploy-local.sh + Kubo.
 */
import { test, expect } from './devnet-multi-test';
import { publishProbeProcessDesign } from './probeProcessDesign';
import { discoverAnchoredProcessDesigns, DESIGNER_HUB_PATH } from './devnet-helpers';


test.describe('PublishedList fork + inspect (devnet)', () => {

    // Canvas → review → IPFS pin → on-chain tx, then two more nav round
    // trips. Comfortably past the 60s default.
    test.setTimeout(180_000);

    test('publish a process design, then Inspect and Fork it from PublishedList', async ({ page }) => {
        // Publish a per-run-unique process design via the REAL canvas — the nonce in the
        // probe clause id gives a fresh content-derived slug each run, so no
        // snapshot/revert (devnet is a mainnet rehearsal). PublishedList then reads
        // the Registered event for the connected wallet.
        const { slug } = await publishProbeProcessDesign(page);

        // ── The publish actually anchored, read back out-of-band ─────
        const anchored = (await discoverAnchoredProcessDesigns()).some((t) => t.slug === slug);
        expect(anchored, 'the published probe process design is anchored on the list of keys under the process design kind').toBe(true);

        // ── The row appears on the designer index ────────────────────
        await page.goto(DESIGNER_HUB_PATH, { waitUntil: 'domcontentloaded' });
        await page.getByTestId(`published-row-${slug}`).waitFor({ timeout: 30000 });

        // Fork is disabled until the process design fetch resolves
        // (`choice.state === "loaded"`). Waiting for it enabled proves
        // the IPFS-pinned process design was fetched and parsed.
        await expect(page.getByTestId(`published-fork-${slug}`)).toBeEnabled({ timeout: 30000 });

        // ── Inspect → /processes/designer/view?slug=<slug> ─────────────────
        await page.getByTestId(`published-inspect-${slug}`).click();
        await page.waitForURL(new RegExp(`/processes/designer/view/?\\?slug=${slug}`), { timeout: 15000 });
        await expect(page.getByTestId('process-design-view-page')).toBeVisible({ timeout: 30000 });

        // ── Back to the index, Fork → /processes/designer/edit?slug=<forkSlug> ──
        await page.goto(DESIGNER_HUB_PATH, { waitUntil: 'domcontentloaded' });
        await expect(page.getByTestId(`published-fork-${slug}`)).toBeEnabled({ timeout: 30000 });

        // No dialog: the fork lands under `${slug}-fork` (made unique) and goes
        // straight to the editor — a native prompt was a dead button to any
        // automated browser (beta r4).
        const forkSlug = `${slug}-fork`;
        await page.getByTestId(`published-fork-${slug}`).click();

        await page.waitForURL(new RegExp(`/processes/designer/edit/?\\?slug=${forkSlug}(-\\d+)?(&|$)`), { timeout: 15000 });
        // The forked draft hydrated into an editable canvas — not just a URL change.
        await page.getByTestId('designer-canvas-toolbar').waitFor({ timeout: 30000 });
    });
});
