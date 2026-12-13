/**
 * navigation.mobile.spec.ts — mock-mobile project.
 *
 * Exercises the MobileNav chrome on a narrow viewport (Pixel 5 via
 * playwright.config.ts mock-mobile project): hamburger is visible, desktop
 * nav is hidden, drawer opens and closes, sections are an accordion
 * (collapsed by default, the current route's section pre-expanded), and
 * navigation closes the drawer.
 */
import { test, expect, type Page, type Locator } from '@playwright/test';
import { NAV_LINKS } from '../../components/shared/navLinks';
import { waitForReactHydration } from './test-helpers';

const hrefRe = (href: string) => new RegExp(`^${href.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/?$`);

/**
 * Navigate to an app page and wait for the hamburger button to be
 * hydrated. `MobileNav` is a `"use client"` component — clicking the
 * hamburger before React attaches its `onClick` handler lands focus
 * on the button but never fires `setIsOpen`, leaving the drawer
 * unmounted and the test flaky.
 */
async function gotoAppNavHydrated(page: Page): Promise<void> {
    await page.goto('/orders?e2e=mock', { waitUntil: 'load' });
    await waitForReactHydration(page, 'button[aria-label="Toggle mobile menu"]');
}

/** Expand a drawer section and return its panel (the disclosure it controls). */
async function expandSection(drawer: Locator, name: string): Promise<Locator> {
    const trigger = drawer.getByRole('button', { name, exact: true });
    if ((await trigger.getAttribute('aria-expanded')) !== 'true') {
        await trigger.click();
    }
    await expect(trigger).toHaveAttribute('aria-expanded', 'true');
    const panelId = await trigger.getAttribute('aria-controls');
    return drawer.locator(`#${panelId}`);
}

test.describe('Mobile navigation (Pixel 5)', () => {
    test('hamburger is visible and desktop nav is hidden', async ({ page }) => {
        await gotoAppNavHydrated(page);

        const hamburger = page.getByRole('button', { name: 'Toggle mobile menu' });
        await expect(hamburger).toBeVisible();

        // Desktop nav container is CSS-hidden below the md breakpoint. Assert
        // it is ATTACHED first — toBeHidden() passes vacuously for a testid
        // that doesn't exist, so a stray rename of `desktop-nav` elsewhere
        // would silently turn this into a no-op assertion instead of a failure.
        const desktopNav = page.getByTestId('desktop-nav');
        await expect(desktopNav).toBeAttached();
        await expect(desktopNav).toBeHidden();
    });

    test('clicking hamburger opens the drawer, close button closes it', async ({ page }) => {
        await gotoAppNavHydrated(page);

        const hamburger = page.getByRole('button', { name: 'Toggle mobile menu' });
        await hamburger.click();

        const drawer = page.getByRole('dialog', { name: 'Mobile navigation' });
        await expect(drawer).toBeVisible();

        // Every registered nav link lives behind the Publication section now —
        // the drawer opens collapsed, so the section is a tap away, not a scroll.
        const publication = await expandSection(drawer, 'Publication');
        for (const link of NAV_LINKS) {
            await expect(publication.getByRole('link', { name: link.label })).toHaveAttribute('href', hrefRe(link.href));
        }

        await page.getByRole('button', { name: 'Close menu' }).click();
        await expect(drawer).toBeHidden();
    });

    test('clicking a drawer link navigates and closes the drawer', async ({ page }) => {
        await gotoAppNavHydrated(page);

        await page.getByRole('button', { name: 'Toggle mobile menu' }).click();
        const drawer = page.getByRole('dialog', { name: 'Mobile navigation' });
        await expect(drawer).toBeVisible();

        // The (app) drawer lists the three publication doorways by their
        // section labels — /terms is the 'Build' doorway there.
        const publication = await expandSection(drawer, 'Publication');
        await publication.getByRole('link', { name: 'Build', exact: true }).click();

        await expect(page).toHaveURL(/\/terms\/?$/);
        // useEffect on pathname change closes the drawer
        await expect(drawer).toBeHidden({ timeout: 5000 });
    });

    // The visitor report : the flat drawer ran well past the fold.
    // Closed, it is one row per section — the whole map fits the viewport with
    // nothing to scroll, which is the point of the accordion.
    test('the closed drawer fits the viewport without scrolling', async ({ page }) => {
        // A door page: its own door opens on arrival.
        await page.goto('/participate', { waitUntil: 'load' });
        await waitForReactHydration(page, 'button[aria-label="Toggle mobile menu"]');
        await page.getByRole('button', { name: 'Toggle mobile menu' }).click();

        const drawer = page.getByRole('dialog', { name: 'Mobile navigation' });
        await expect(drawer).toBeVisible();

        // The group holding the landing opens on arrival; close it, so what is
        // measured is the drawer at rest. Only the group triggers carry
        // aria-expanded inside the drawer.
        const triggers = drawer.locator('button[aria-expanded]');
        expect(await triggers.count()).toBeGreaterThan(1);
        const open = drawer.locator('button[aria-expanded="true"]');
        if (await open.count()) await open.first().click();
        for (const trigger of await triggers.all()) {
            await expect(trigger).toHaveAttribute('aria-expanded', 'false');
        }

        const overflow = await drawer.locator('nav').evaluate(
            (el) => el.scrollHeight - el.clientHeight,
        );
        expect(overflow, 'the collapsed section list does not overflow its scroll area').toBeLessThanOrEqual(0);
    });

    // Wayfinding is comprehension. The marketing tier's desktop nav is the
    // section-doorway publication row; on mobile that row was the ONLY way in, so
    // every page behind a doorway was reachable only by scrolling to the footer.
    // The drawer now carries the whole marketing map — a stranger's first visit
    // is usually a phone, so this is the entry path that has to work.
    test('the marketing drawer opens the whole map, not just the doorways', async ({ page }) => {
        // From the home page the drawer is the three doors, all shut; a door opens
        // to its pages, the door page first.
        await page.goto('/', { waitUntil: 'load' });
        await waitForReactHydration(page, 'button[aria-label="Toggle mobile menu"]');
        await page.getByRole('button', { name: 'Toggle mobile menu' }).click();
        const drawer = page.getByRole('dialog', { name: 'Mobile navigation' });
        await expect(drawer).toBeVisible();
        // Three doors plus the Your wallet group the drawer spreads from the wallet's menu.
        await expect(drawer.locator('button[aria-expanded]')).toHaveCount(4);
        await expect(drawer.locator('button[aria-expanded="true"]')).toHaveCount(0);
        const research = await expandSection(drawer, 'Research');
        await research.getByRole('link', { name: 'Research', exact: true }).click();
        await expect(page).toHaveURL(/\/research\/?$/);
        await expect(drawer).toBeHidden({ timeout: 5000 });

        // A page from BEHIND each doorway, and one of the wallet's. Labels track navLinks.ts (the one nav source): the
        // invariants page is labeled by its own metadata.title, and the papers
        // are reached through Working Groups — the corpus is unbounded, so the
        // working-groups page IS the index (no /papers index exists).
        for (const [landing, section, label, href] of [
            ['/research', 'Research', 'Invariants', '/invariants'],
            ['/research', 'Your wallet', 'Data explorer', '/data/explore'],
            ['/terms', 'Build', 'Clauses', '/clauses'],
            ['/terms', 'Build', 'Software agents', '/agents'],
            ['/participate', 'Participate', 'One process, amount by amount', '/agents/worked-example'],
            ['/terms', 'Build', 'Builder manual', '/docs/'],
        ] as const) {
            await page.goto(landing, { waitUntil: 'load' });
            await waitForReactHydration(page, 'button[aria-label="Toggle mobile menu"]');
            await page.getByRole('button', { name: 'Toggle mobile menu' }).click();
            const panel = await expandSection(drawer, section);
            await expect(
                panel.getByRole('link', { name: label }),
                `${label} is reachable from the marketing drawer`,
            ).toHaveAttribute('href', hrefRe(href));
            await page.keyboard.press('Escape');
            await expect(drawer).toBeHidden();
        }

        // And it navigates, closing behind itself.
        await page.goto('/research', { waitUntil: 'load' });
        await waitForReactHydration(page, 'button[aria-label="Toggle mobile menu"]');
        await page.getByRole('button', { name: 'Toggle mobile menu' }).click();
        const researchAgain = await expandSection(drawer, 'Research');
        await researchAgain.getByRole('link', { name: 'Invariants' }).click();
        await expect(page).toHaveURL(/\/invariants\/?$/);
        await expect(drawer).toBeHidden({ timeout: 5000 });
    });

    // The reader lands where they already are: reopening the drawer on a page
    // shows that page's own section already open, with the doorway marked.
    test('the drawer pre-expands the section holding the current route', async ({ page }) => {
        await page.goto('/invariants', { waitUntil: 'load' });
        await waitForReactHydration(page, 'button[aria-label="Toggle mobile menu"]');

        await page.getByRole('button', { name: 'Toggle mobile menu' }).click();
        const drawer = page.getByRole('dialog', { name: 'Mobile navigation' });
        const research = drawer.getByRole('button', { name: 'Research', exact: true });
        await expect(research).toHaveAttribute('aria-expanded', 'true');
        await expect(research).toHaveAttribute('aria-current', 'true');
        await expect(drawer.getByRole('link', { name: 'Invariants' })).toHaveAttribute('aria-current', 'page');
        await expect(drawer.getByRole('button', { name: 'Build', exact: true })).toHaveAttribute('aria-expanded', 'false');
    });

    test('backdrop click closes the drawer', async ({ page }) => {
        await gotoAppNavHydrated(page);

        await page.getByRole('button', { name: 'Toggle mobile menu' }).click();
        const drawer = page.getByRole('dialog', { name: 'Mobile navigation' });
        await expect(drawer).toBeVisible();

        // The drawer (z-50) overlays the backdrop (z-40), so a real pointer
        // click at the backdrop's geometric center lands on the drawer.
        // dispatchEvent fires the React onClick handler directly on the
        // intended element regardless of z-order — matching the user
        // intent (tap outside the drawer to close).
        await page.getByTestId('mobile-nav-backdrop').dispatchEvent('click');
        await expect(drawer).toBeHidden();
    });
});

/**
 * The hydration gate. Beta readers saw "Minified React error #418" and "#423"
 * in the console on page load: the server HTML did not describe the DOM the
 * browser built, so React threw away the prerender and re-rendered the whole
 * root on the client.
 *
 * Deliberately WITHOUT `?e2e=devnet`. That flag mounts wagmi already-connected
 * through an init script, which is precisely the first paint a real visitor
 * never gets — a gate behind the flag would pass while the shipped page throws.
 * These loads are what a stranger's browser does.
 *
 * ZERO React errors, not "no error of a kind we listed": the assertion is on
 * the whole console, so the next hydration defect of any shape fails here.
 */
test.describe('The shell hydrates cleanly — no React error on load', () => {
    /** Every console error and page error a load produced. */
    async function consoleErrorsOnLoad(page: import('@playwright/test').Page, url: string): Promise<string[]> {
        const seen: string[] = [];
        page.on('console', (msg) => {
            if (msg.type() === 'error') seen.push(msg.text());
        });
        page.on('pageerror', (err) => seen.push(String(err)));
        await page.goto(url, { waitUntil: 'load' });
        // Hydration runs after load; wait for the shell's own client component
        // to attach before reading the console, or the gate passes vacuously.
        await waitForReactHydration(page, 'button[aria-label="Toggle mobile menu"]');
        return seen;
    }

    /** React's hydration failures, minified (#418/#423/#425) or not. */
    const REACT_HYDRATION = /Minified React error #(418|423|425)|Hydration failed|did not match|Text content does not match/i;

    test('the home page loads with no React error in the console', async ({ page }) => {
        const errors = await consoleErrorsOnLoad(page, '/');
        expect(errors.filter((e) => REACT_HYDRATION.test(e)), 'no hydration error').toEqual([]);
        expect(errors, `the home page load logged: ${errors.join(' | ')}`).toEqual([]);
    });

    test('a working-groups tag page loads with no React error in the console', async ({ page }) => {
        // A deep tag page: exercises the breadcrumb <nav> beside the hero's
        // lead <p> — the nesting the HTML parser is least forgiving about.
        const errors = await consoleErrorsOnLoad(page, '/working-groups/for/accounting-and-audit');
        expect(errors.filter((e) => REACT_HYDRATION.test(e)), 'no hydration error').toEqual([]);
        expect(errors, `the tag page load logged: ${errors.join(' | ')}`).toEqual([]);
    });
});
