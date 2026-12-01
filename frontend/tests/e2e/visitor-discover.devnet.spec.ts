/**
 * The visitor's world — /discover as a stranger meets it.
 *
 * Every other devnet spec seeds its own seller and finds it by an id it
 * computed, so a green suite proved nothing about the world populate leaves.
 * This spec seeds NOTHING and connects NO wallet: it opens /discover the way a
 * first visitor does and asserts the populate sellers are there — each
 * surfacing because its profile binds a reference assembly populate anchored.
 *
 * Chain facts are read out of band, never from the screen that shows them:
 * each populate seller's latest profile, fetched from the registry → IPFS,
 * carries at least one binding whose slug is anchored in the list of keys under the process design kind.
 *
 * Requires Anvil + ./scripts/deploy-local.sh + populate-test-data + Kubo + :3100.
 */
import { test, expect } from '@playwright/test';
import { mnemonicToAccount } from 'viem/accounts';
import { discoverAnchoredAssemblies, memberProfileBindings } from './devnet-helpers';

const ANVIL_MNEMONIC = 'test test test test test test test test test test test junk';
/** populate-test-data.mjs owns anvil[5..12]; the names are its rows. */
const POPULATE_SELLERS = [
    [5, 'Northside Stationers'], [6, 'Ridgeway Hardware'], [7, "Meridian Books"], [8, 'Cardinal Couriers'],
    [9, 'Linden Florist'], [10, 'Copperline Parts'], [11, 'Fernhill Nursery'], [12, 'Sterling Goods'],
] as const;

test.describe('/discover as a visitor (devnet)', () => {
    test('every populate seller is bound to an anchored reference assembly', async () => {
        const anchored = new Set((await discoverAnchoredAssemblies()).map((a) => a.processDesignHash.toLowerCase()));
        expect(anchored.size, 'populate anchored at least one assembly').toBeGreaterThan(0);
        for (const [index, name] of POPULATE_SELLERS) {
            const address = mnemonicToAccount(ANVIL_MNEMONIC, { addressIndex: index }).address;
            const bindings = await memberProfileBindings(address);
            expect(bindings.length, `${name} (anvil[${index}]) binds an assembly`).toBeGreaterThan(0);
            expect(
                bindings.some((b) => anchored.has(b.processDesignHash?.toLowerCase())),
                `${name}'s binding names an anchored assembly`,
            ).toBe(true);
        }
    });

    test('a visitor with no wallet sees the populate sellers', async ({ page }) => {
        await page.goto('/discover', { waitUntil: 'domcontentloaded' });

        const cards = page.getByTestId('member-card');
        await expect(cards.first(), 'at least one seller card renders for a visitor').toBeVisible({ timeout: 30_000 });
        await expect(page.getByTestId('discover-empty-cta'), 'the empty state is not shown').toHaveCount(0);
        for (const [, name] of POPULATE_SELLERS) {
            await expect(page.getByText(name, { exact: false }).first(), `${name} is on the page`).toBeVisible();
        }
    });

    test('the visitor path logs no console or page error', async ({ page }) => {
        const errors: string[] = [];
        page.on('pageerror', (e) => errors.push(e.message));
        page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });

        await page.goto('/discover', { waitUntil: 'domcontentloaded' });
        await expect(page.getByTestId('member-card').first()).toBeVisible({ timeout: 30_000 });

        expect(errors, 'no console or page error on the visitor path').toEqual([]);
    });
});
