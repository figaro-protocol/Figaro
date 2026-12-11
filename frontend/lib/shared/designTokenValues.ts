/**
 * lib/shared/designTokenValues.ts
 *
 * The MUJI palette as raw hex strings — the SINGLE source for every color
 * token, in two themes: `colorTokens` (light, the canonical one) and
 * `darkColorTokens`, with the same keys. `tailwind.config.ts` writes each theme as CSS custom properties
 * (`themeVariables`: light on `:root`, dark on `.dark`) and points every
 * color utility at its property (`colorUtilities`), so a value edited here
 * changes the Tailwind utilities, the raw-hex consumers and both themes at
 * once; there is never a second, hand-maintained copy to drift.
 *
 * Why a JS module at all: some consumers cannot take a Tailwind class.
 * SVG canvases (React Flow edge `stroke` / marker `color`), `<canvas>`
 * painters, QR encoders and `next/og` image routes all need a literal
 * hex at render time. Those sites are the reason this file exists — they
 * are NOT license to hardcode hexes elsewhere (no component carries a
 * hardcoded hex; the fix for such a site is to import from here).
 *
 * A `focus:outline-none` is written only beside a `focus-visible:` indicator
 * that replaces it.
 *
 * Dependency-free by contract: this module is loaded by the Tailwind
 * config through jiti/esbuild before any path alias, bundler or React
 * runtime exists. Never add an import to it.
 */

export const colorTokens = {
    // ── Surfaces ────────────────────────────────────────────────────────
    // Grounds, never text: `text-paper`, `text-subtle` and `text-canvas` are
    // invisible or nearly so on the canvas. The one text use is `text-paper`
    // on a dark fill.
    canvas: '#f5f5f2',
    paper: '#ffffff',
    surface: '#ffffff',
    subtle: '#f0ede5',
    'subtle-hover': '#e6e2d8',

    // ── Borders ─────────────────────────────────────────────────────────
    // `default-strong` measures 2.14:1 on canvas and 2.34:1 on paper, under
    // WCAG 1.4.11's 3:1. It serves only where another channel marks the
    // control (the base `button` rule pairs it with a `bg-subtle` fill and a
    // label). Where a border alone carries a boundary or a state, use a 3:1
    // value: `focus`, an `ink-*` or a status token.
    default: '#e0dccf',
    'default-strong': '#b3a98f',

    // ── Ink (text) ──────────────────────────────────────────────────────
    // Namespaced `ink.*` rather than `text.*` to avoid the `text-text-*`
    // utility-prefix collision. `muted` is text: the `info` hue darkened
    // until it clears WCAG 1.4.3's 4.5:1 on `subtle`, the darkest surface
    // prose sits on (4.56:1; canvas 4.88:1, paper 5.33:1) — the value of
    // `info-fg`, by the same derivation. `heading` is the tawny amber at
    // unchanged hue and saturation (hsl 29 60%), darkened by the same rule
    // (subtle 4.57:1; canvas 4.89:1, paper 5.35:1).
    ink: {
        heading: '#985d26',
        primary: '#3a322a',
        body: '#5a4f42',
        muted: '#726a5e',
        faint: '#a89e8d',
    },

    // ── Focus ───────────────────────────────────────────────────────────
    // Held at the hue and saturation of `default-strong` (hsl 43 19%) and
    // darkened to L 46% so the ring clears WCAG 1.4.11's 3:1 floor on every
    // surface a ring lands on — including `subtle-hover`, the darkest
    // (3.05:1). Not an alias of `default-strong`, which stays light because
    // it is a BORDER against text, not an indicator.
    focus: '#8c7f5f',

    // ── Accent ──────────────────────────────────────────────────────────
    // Traditional MUJI aizome indigo; the single CTA-only contrast color.
    // `text-accent` on the canvas is not legible as prose at small sizes:
    // keep it for short labels.
    accent: '#2a578f',

    // ── Status ──────────────────────────────────────────────────────────
    // Two channels per status. The bare token is the FILL/border/ring/icon
    // channel (≥3:1, WCAG 1.4.11). The `-fg` companion is the TEXT channel:
    // the same hue and saturation darkened until it clears 4.5:1 (WCAG
    // 1.4.3) on `subtle`, the darkest surface prose sits on — which leaves
    // canvas and paper with margin. `error-fg` aliases `error` because the
    // terracotta already clears the text floor at its own lightness.
    // `warning-fg` is solved one step further, against its own tint: it is
    // the text of every `bg-warning/10` and `/20` status surface, and the
    // ocher fill darkens the ground it sits on. Same hue and saturation
    // (hsl 36 57%), darkened to L 30% so it clears 4.55:1 on `bg-warning/20`
    // over `subtle` (4.56:1; on `/10` over canvas, the banner case, 5.41:1).
    // A status surface tints its fill at `/10` or `/20` and frames it with a
    // hairline at `/30`–`/40`. The bare `border-<status>` is kept for where the
    // border alone carries the state (an invalid input marked only by
    // `aria-invalid`).
    success: '#6b7a4a',
    'success-fg': '#637044',
    warning: '#a8762d',
    'warning-fg': '#7a5621',
    error: '#9c4a3c',
    'error-fg': '#9c4a3c',
    info: '#857c6e',
    'info-fg': '#726a5e',

    // ── Scrim ───────────────────────────────────────────────────────────
    // The veil behind a modal or the mobile drawer, always drawn at an alpha
    // (`bg-scrim/40`). Light: the primary ink. Dark: black, since the dark
    // theme's primary ink is light and would fog the page instead of
    // dimming it.
    scrim: '#3a322a',
} as const;

/** The shape of one theme: every key of `colorTokens`, each a `#rrggbb`. */
export type Palette = {
    [K in keyof typeof colorTokens]: (typeof colorTokens)[K] extends string
        ? string
        : { [J in keyof (typeof colorTokens)[K]]: string };
};

/**
 * The dark theme: the same roles at
 * the same hues, the lightness ramp turned over. Surfaces are warm near-blacks;
 * ink, focus, accent and status are lightened until each clears the floor of
 * its channel on every ground it sits on — text 4.5:1 (WCAG 1.4.3) on canvas,
 * paper and subtle and, for `-fg`, on its own `/10` and `/20` tint; focus and
 * fills 3:1 (WCAG 1.4.11). `text-paper` on `bg-ink-primary`, `bg-ink-body`,
 * `bg-error` and `bg-accent` keeps 4.5:1, since the fill and the text turn
 * over together. `frontend/tests/components/DesignTokenConformance.test.tsx`
 * holds every pair.
 *
 * @public `tailwind.config.ts` writes it as the `.dark` custom properties;
 * the build's config is no entry of the production graph.
 */
export const darkColorTokens: Palette = {
    canvas: '#1b1916',
    paper: '#23201c',
    surface: '#23201c',
    subtle: '#2c2823',
    'subtle-hover': '#36312a',

    default: '#3e382f',
    'default-strong': '#6e6554',

    ink: {
        heading: '#d9a066',
        primary: '#ede7dc',
        body: '#d2c9ba',
        muted: '#b3aa9b',
        faint: '#6c6457',
    },

    focus: '#a99c7c',

    accent: '#8fb2e0',

    success: '#8c9e62',
    'success-fg': '#a9b97f',
    warning: '#c4923f',
    'warning-fg': '#ddb06a',
    error: '#d27b6a',
    'error-fg': '#e19484',
    info: '#9a917f',
    'info-fg': '#b3aa9b',

    scrim: '#000000',
};

/** Every token as `[path, hex]`, its path the key with the ink group flattened (`ink-muted`). */
function entries(palette: Palette): Array<[string, string]> {
    return Object.entries(palette).flatMap(([key, value]) =>
        typeof value === 'string'
            ? [[key, value] as [string, string]]
            : Object.entries(value as Record<string, string>).map(([sub, hex]) => [`${key}-${sub}`, hex] as [string, string]),
    );
}

/** The custom property that carries a token's value: `--color-<path>`. */
function variableOf(path: string): string {
    return `--color-${path}`;
}

/** A `#rrggbb` as the space-separated channels `rgb()` takes with an alpha (`245 245 242`). */
function channelsOf(hex: string): string {
    return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(' ');
}

/** One theme as custom properties, `{ '--color-canvas': '245 245 242', … }`.
 *  @public `tailwind.config.ts` calls it for `:root` and `.dark`. */
export function themeVariables(palette: Palette): Record<string, string> {
    return Object.fromEntries(entries(palette).map(([path, hex]) => [variableOf(path), channelsOf(hex)]));
}

/** The palette's shape with each value a reference to its custom property, built by `toValue`. */
function referencesTo(toValue: (variable: string) => string) {
    const out: Record<string, string | Record<string, string>> = {};
    for (const [key, value] of Object.entries(colorTokens)) {
        out[key] =
            typeof value === 'string'
                ? toValue(variableOf(key))
                : Object.fromEntries(Object.keys(value).map((sub) => [sub, toValue(variableOf(`${key}-${sub}`))]));
    }
    return out as Palette;
}

/** The Tailwind color map: each utility reads its custom property, so the
 *  theme on `<html>` decides the color and an alpha modifier (`bg-warning/10`)
 *  still applies.
 *  @public `tailwind.config.ts` takes it as `theme.extend.colors`. */
export const colorUtilities = referencesTo((variable) => `rgb(var(${variable}) / <alpha-value>)`);

/** For a consumer that takes a CSS color in a `style` object (an SVG stroke,
 *  a React Flow marker or handle): the token as `rgb(var(--color-…))`, which
 *  follows the theme. A consumer that cannot read CSS at all (`next/og`, a QR
 *  encoder) takes the hex from `colorTokens`. */
export const colorVar = referencesTo((variable) => `rgb(var(${variable}))`);
