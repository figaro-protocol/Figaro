/**
 * theme.mobile.spec.ts — the app's three themes, as the browser draws them.
 *
 * The theme control (`components/ui/ThemeControl.tsx`) chooses light, dark
 * or the system's theme; the `dark` class on `<html>` turns the palette over,
 * and the palette is written as custom properties on `:root` and `.dark`
 * (`tailwind.config.ts`, from `lib/shared/designTokenValues.ts`). The page's
 * own background and text are `bg-canvas` and `text-ink-primary`
 * (`app/globals.css`). For each choice this spec asserts that the computed
 * background and text colors of the page equal the `--color-canvas` and
 * `--color-ink-primary` values the browser holds for that theme, read from
 * the custom properties themselves, and that the dark values differ from the
 * light ones, so a theme that never turned over cannot pass.
 *
 * It runs in the `mobile` project: the colors are CSS that jsdom does not
 * compute. The page is `/orders` in a mock session (`?e2e=mock`), which reads
 * nothing from the chain, as `navigation.mobile.spec.ts` uses it.
 */
import { test, expect, type Page } from '@playwright/test';
import { waitForReactHydration } from './test-helpers';

const PAGE = '/orders?e2e=mock';
const CONTROL = 'select[data-testid="theme-control"]';

interface Drawn {
    dark: boolean;
    canvasToken: string;
    inkToken: string;
    background: string;
    text: string;
}

/** The page's computed colors beside the token values the browser holds now. */
async function drawn(page: Page): Promise<Drawn> {
    return page.evaluate(() => {
        const root = getComputedStyle(document.documentElement);
        // A token is written as the space-separated channels `rgb()` takes.
        const token = (name: string) => `rgb(${root.getPropertyValue(name).trim().split(/\s+/).join(', ')})`;
        const body = getComputedStyle(document.body);
        return {
            dark: document.documentElement.classList.contains('dark'),
            canvasToken: token('--color-canvas'),
            inkToken: token('--color-ink-primary'),
            background: body.backgroundColor,
            text: body.color,
        };
    });
}

async function open(page: Page): Promise<void> {
    await page.goto(PAGE, { waitUntil: 'load' });
    await waitForReactHydration(page, CONTROL);
}

async function choose(page: Page, choice: 'system' | 'light' | 'dark'): Promise<void> {
    await page.locator(CONTROL).selectOption(choice);
    await expect(page.locator(CONTROL)).toHaveValue(choice);
}

/** The page draws exactly the tokens of the theme in force. */
function expectDrawnFromTokens(d: Drawn): void {
    expect(d.canvasToken).toMatch(/^rgb\(\d+, \d+, \d+\)$/);
    expect(d.inkToken).toMatch(/^rgb\(\d+, \d+, \d+\)$/);
    expect(d.background).toBe(d.canvasToken);
    expect(d.text).toBe(d.inkToken);
}

test.describe('Themes: light, dark and the system\'s', () => {
    test('each choice draws the page from that theme\'s tokens, and the dark tokens differ from the light ones', async ({ page }) => {
        await page.emulateMedia({ colorScheme: 'light' });
        await open(page);

        await choose(page, 'light');
        await expect.poll(async () => (await drawn(page)).dark).toBe(false);
        const light = await drawn(page);
        expectDrawnFromTokens(light);

        await choose(page, 'dark');
        await expect.poll(async () => (await drawn(page)).dark).toBe(true);
        const dark = await drawn(page);
        expectDrawnFromTokens(dark);
        expect(dark.canvasToken).not.toBe(light.canvasToken);
        expect(dark.inkToken).not.toBe(light.inkToken);

        // The stored choice is on <html> before first paint after a reload.
        await page.reload({ waitUntil: 'load' });
        expect((await drawn(page)).dark).toBe(true);
        expectDrawnFromTokens(await drawn(page));
        await waitForReactHydration(page, CONTROL);

        // The system's theme follows the system's preference, both ways.
        await choose(page, 'system');
        await page.emulateMedia({ colorScheme: 'dark' });
        await expect.poll(async () => (await drawn(page)).dark).toBe(true);
        const systemDark = await drawn(page);
        expectDrawnFromTokens(systemDark);
        expect(systemDark.canvasToken).toBe(dark.canvasToken);

        await page.emulateMedia({ colorScheme: 'light' });
        await expect.poll(async () => (await drawn(page)).dark).toBe(false);
        const systemLight = await drawn(page);
        expectDrawnFromTokens(systemLight);
        expect(systemLight.canvasToken).toBe(light.canvasToken);
    });
});
