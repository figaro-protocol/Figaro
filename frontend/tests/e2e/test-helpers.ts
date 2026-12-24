import { Page } from '@playwright/test';
import { ANVIL_ACCOUNTS } from '../anvilAccounts';

export { ANVIL_ACCOUNTS };

/**
 * Whether React attaches, within `timeout`, to one of the first `limit`
 * elements matching `selector`. The signal is a `__reactFiber` /
 * `__reactProps` key on the DOM node: React writes these during hydration.
 */
export async function reactAttached(page: Page, selector: string, limit: number, timeout: number): Promise<boolean> {
    try {
        await page.waitForFunction(
            ([sel, max]: readonly [string, number]) => {
                const els = document.querySelectorAll(sel);
                for (let i = 0; i < Math.min(els.length, max); i++) {
                    if (Object.keys(els[i]).some((k) => k.startsWith('__reactFiber') || k.startsWith('__reactProps'))) return true;
                }
                return false;
            },
            [selector, limit] as const,
            { timeout },
        );
        return true;
    } catch {
        return false;
    }
}

/**
 * Wait for a React-rendered element to be hydrated. The signal is the
 * presence of a `__reactFiber` / `__reactProps` key on the DOM node;
 * React attaches these during hydration, so their presence proves the
 * element's event handlers are active and the element is ready to
 * receive synthetic clicks.
 *
 * Use this before clicking any `"use client"` button that was reached
 * via `goto` (which only waits for the `load` event, not hydration).
 * Pre-hydration clicks land focus on the button but don't fire the
 * React `onClick` — a common flake pattern documented in
 * the `reference_e2e_flake_patterns` memory.
 */
export async function waitForReactHydration(
    page: Page,
    selector: string,
    timeout = 10000,
): Promise<void> {
    if (!(await reactAttached(page, selector, 1, timeout))) {
        // THROW — never swallow. A swallowed timeout returns success for a page that
        // never hydrated, and the spec clicks a dead button: the assertion after it
        // either flakes or passes vacuously. A hydration timeout is a real failure —
        // of the app, the selector, or the fixture — and the caller must see it.
        const present = await page.locator(selector).count().catch(() => 0);
        throw new Error(
            `waitForReactHydration: "${selector}" did not hydrate within ${timeout}ms ` +
            `(${present} element(s) matched the selector in the DOM). ` +
            `${present === 0
                ? 'Nothing matched — the selector is wrong, or the page never rendered it.'
                : 'It rendered but React never attached — the page likely errored during hydration; check the browser console.'}`,
        );
    }
}

/** Open `url`, wait for its load, then for the element `selector` to be hydrated (`waitForReactHydration`). */
export async function gotoHydrated(page: Page, url: string, selector: string): Promise<void> {
    await page.goto(url, { waitUntil: 'load' });
    await waitForReactHydration(page, selector);
}

/**
 * Every console error and page error the page emits from now on, in the
 * array returned: call it before the navigation whose errors count.
 */
export function collectConsoleErrors(page: Page): string[] {
    const errors: string[] = [];
    page.on('console', (msg) => {
        if (msg.type() === 'error') errors.push(msg.text());
    });
    page.on('pageerror', (err) => errors.push(String(err)));
    return errors;
}
