import { Page } from '@playwright/test';
import { ANVIL_ACCOUNTS } from '../anvilAccounts';

export { ANVIL_ACCOUNTS };

/**
 * Who uses which of the local chain's 47 accounts (indices 0 to 46) in the
 * browser specs. `profile` names the specs that WRITE the account's member
 * profile or its bindings; `also` names the other uses (a buyer, a party to a
 * direct-call order, a registrant). An account with more than one name under
 * `profile` is shared by specs that each write their whole profile again
 * before they read it, on one worker: add no spec there that reads a profile
 * it did not just write. A new spec takes an index this table does not hold
 * (none is left below 47: derive a key with `specKey` and fund it), or adds
 * itself here. A spec's own derived wallets (`specKey`) are not listed.
 */
export const DEVNET_WALLET_ROLES: Readonly<Record<number, { profile?: readonly string[]; also?: string }>> = {
    0: { also: 'the fixture\'s default buyer, the author and registrant of most specs, the token minter' },
    1: { profile: ['sign-gate-design'], also: 'crawl.stranger\'s wallet parameter' },
    2: { also: 'buyer: local-commerce' },
    3: { profile: ['member-withdraw'], also: 'buyer: rate-pricing, swap-funded-checkout' },
    4: { also: 'buyer: buyer-assigned, kit-diamond; author: clause-authoring; token sink: swap-funded-checkout; the helpers\' gas wallet' },
    5: { profile: ['populate-test-data'], also: 'seller read by signed-unsent-order' },
    6: { profile: ['populate-test-data', 'buyer-assigned', 'rfq-checkout', 'mixed-pairing', 'dispatch-race'], also: 'the four add the same delivery binding' },
    7: { profile: ['populate-test-data', 'local-commerce'] },
    8: { profile: ['populate-test-data', 'local-commerce', 'process-design-chain', 'kit-diamond'], also: 'each adds its own binding beside the others' },
    9: { profile: ['populate-test-data'], also: 'designer: agreement-withdraw' },
    10: { profile: ['populate-test-data'] },
    11: { profile: ['populate-test-data', 'process-design-chain', 'kit-diamond'], also: 'each adds its own binding beside the others' },
    12: { profile: ['populate-test-data', 'kit-diamond'] },
    13: { profile: ['members-onboarding'], also: 'WIZARD_MEMBER: seller read by links-only-trade, sign-countersign, swap-funded-checkout, verification-coverage; buyer: booking-window' },
    14: { profile: ['checkout-process-design-choice', 'permissionless-clause'], also: 'buyer: rfq-checkout, mixed-pairing, dispatch-race, the tradelens pair; direct-call seller: party-transfer, private-filings, attestations-compared' },
    15: { profile: ['process-design-chain', 'catalog-fold'] },
    16: { profile: ['clause-coverage'] },
    17: { profile: ['kit-diamond'] },
    18: { also: 'registrant: process-design-withdraw' },
    19: { profile: ['process-design-withdraw', 'clause-authoring', 'content-delivery'] },
    20: { profile: ['booking-window'] },
    21: { profile: ['booking-window'] },
    22: { profile: ['freelancer-chain'] },
    23: { profile: ['freelancer-chain'] },
    24: { profile: ['freelancer-chain'] },
    25: { profile: ['dispatch-race'] },
    26: { profile: ['dispatch-race'] },
    27: { profile: ['rfq-checkout'] },
    28: { profile: ['rfq-checkout'] },
    29: { profile: ['mixed-pairing'] },
    30: { profile: ['mixed-pairing'] },
    31: { profile: ['orders-accept'] },
    32: { profile: ['data-purchase-ui'] },
    33: { profile: ['members-wizard-catalog'] },
    34: { profile: ['equipment-hire'] },
    35: { profile: ['member-page'] },
    36: { profile: ['data-market'], also: 'seller: agreement-compose, which registers it only when absent' },
    37: { profile: ['data-market'] },
    38: { profile: ['member-edit-ui'] },
    39: { profile: ['rate-pricing'] },
    40: { profile: ['rate-pricing'], also: 'direct-call buyer: credential-presentation-runtime' },
    41: { profile: ['the tradelens pair'], also: 'direct-call seller: credential-presentation-runtime' },
    42: { profile: ['the tradelens pair'] },
    43: { profile: ['the tradelens pair'] },
    44: { profile: ['the tradelens pair'] },
    45: { profile: ['the tradelens pair'] },
    46: { profile: ['the tradelens pair'] },
};

/** The member the registration wizard's spec (`members-onboarding`) registers, account 13, in lowercase: the seller other specs read. */
export const WIZARD_MEMBER = ANVIL_ACCOUNTS[13].toLowerCase() as `0x${string}`;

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

/** Print the page's errors, and its console's warnings and errors, tagged with the spec: a read that fails in the browser names itself in the run's output. */
export function echoPageErrors(page: Page, tag: string): void {
    page.on('pageerror', (err) => console.log(`[${tag}][pageerror] ${err.message}`));
    page.on('console', (msg) => {
        if (msg.type() === 'warning' || msg.type() === 'error') console.log(`[${tag}][console.${msg.type()}] ${msg.text().slice(0, 300)}`);
    });
}
