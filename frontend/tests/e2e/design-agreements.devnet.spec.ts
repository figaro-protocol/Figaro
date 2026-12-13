/**
 * design-agreements.devnet.spec.ts
 *
 * `/communities/agreements?hash=` reads one registered process design's
 * agreements as terms, with no wallet. The design is DISCOVERED from the
 * chain (`Registered` under the process design kind → its pin → each
 * agreement's registered agreement, verified by key), never named; the clause
 * titles come from the specs the list of keys anchors under the clause kind,
 * fetched and verified out of band. The page's agreement count and clause
 * titles are held to those chain facts, never to what another screen claims.
 * The two answers on closing stand at the top of the page.
 *
 * Requires Anvil + ./deploy-local.sh + frontend/scripts/populate-test-data.mjs
 * (which anchors the reference process designs).
 */
import { test, expect } from '@playwright/test';
import type { Hex } from 'viem';
import { KEY_REGISTRY_ABI, PROCESS_DESIGN_KIND } from '@figaro-protocol/sdk';
import { getClauseSpec } from '@/lib/shared/clauseSpecSource';
import { discoverAnchoredAssemblies, localPublicClient, primeRegisteredClauseSpecs, readLocalDeploymentConfig } from './devnet-helpers';

test.describe('The agreements of a process design (devnet) — read as terms, with no wallet', () => {
    test('a registered design shows the answers on closing, each of its agreements and every clause title its anchored specs carry', async ({ page }) => {
        await primeRegisteredClauseSpecs();
        const discovered = await discoverAnchoredAssemblies();
        expect(discovered.length, 'no anchored process designs on this devnet — run populate-test-data first').toBeGreaterThan(0);

        // CHAIN FACT: the subject is a design the list of keys binds under the
        // process design kind and its key, read out of band.
        const design = discovered[discovered.length - 1];
        const [, registeredAt] = await localPublicClient().readContract({
            address: readLocalDeploymentConfig().keyRegistry as Hex,
            abi: KEY_REGISTRY_ABI,
            functionName: 'bindings',
            args: [PROCESS_DESIGN_KIND, design.processDesignHash],
        }) as readonly [Hex, bigint, boolean, string];
        expect(registeredAt, 'the design is bound in the list of keys').toBeGreaterThan(0n);

        // The titles the page must show, from the anchored specs: every clause
        // of the whole design's terms and of each agreement whose spec loaded.
        const clauseKeys = [
            ...Object.keys(design.hydrated.assembly.processClauses ?? {}),
            ...design.agreements.flatMap((a) => Object.keys(a.clauses)),
        ];
        const expectedTitles = clauseKeys
            .map((key) => getClauseSpec(key)?.title)
            .filter((title): title is string => title !== undefined)
            .sort();
        expect(expectedTitles.length, 'the design composes clauses whose anchored specs load').toBeGreaterThan(0);

        await page.goto(`/communities/agreements?hash=${design.processDesignHash}`);
        await expect(page.getByTestId('design-close-buyer')).toBeVisible({ timeout: 30_000 });
        await expect(page.getByTestId('design-close-all')).toBeVisible();
        await expect(page.getByTestId('design-no-clock')).toBeVisible();
        await expect(page.getByTestId('design-forum')).toBeVisible();
        await expect(page.getByTestId('design-agreement')).toHaveCount(design.agreements.length, { timeout: 30_000 });
        await expect.poll(async () => (await page.getByTestId('design-clause-title').allTextContents()).sort(), { timeout: 30_000 })
            .toEqual(expectedTitles);
        await expect(page.getByRole('link', { name: 'More on a buyer who never closes' })).toHaveAttribute('href', /\/agents\/worked-example\/?$/);
    });
});
