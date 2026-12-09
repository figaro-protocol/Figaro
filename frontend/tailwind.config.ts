import type { Config } from "tailwindcss";
import plugin from "tailwindcss/plugin";
// Relative, not the `@/` alias: this config is loaded by Tailwind/Next's own
// TS loader (jiti), which resolves tsconfig paths only for the app graph.
import { colorTokens, colorUtilities, darkColorTokens, themeVariables } from "./lib/shared/designTokenValues";

const config: Config = {
    content: [
        "./pages/**/*.{js,ts,jsx,tsx,mdx}",
        "./components/**/*.{js,ts,jsx,tsx,mdx}",
        "./app/**/*.{js,ts,jsx,tsx,mdx}",
        // The theme module names the `dark` class the inline script sets, so
        // the `.dark` variables below are kept by content detection.
        "./lib/shared/theme.ts",
    ],
    // Class-based dark mode strategy (docs/DESIGN_TOKENS.md §1 "Dark theme").
    // The `(app)` and `(tools)` layouts put `dark` on `<html>` before first
    // paint when the visitor's choice resolves to dark
    // (`lib/shared/theme.ts`); the marketing pages never do.
    darkMode: 'class',
    theme: {
        extend: {
            // Per docs/DESIGN_TOKENS.md §1 (Color tokens).
            // DERIVED, never re-declared: every hex lives once, in
            // `lib/shared/designTokenValues.ts`, so the Tailwind utilities and
            // the raw-hex consumers (SVG strokes, QR, next/og) cannot drift.
            // Each utility reads a custom property (`rgb(var(--color-canvas) /
            // <alpha-value>)`); the base layer below writes the light values on
            // `:root` and the dark values on `.dark`.
            // The `bg./text./border.` namespacing in the spec is dropped because
            // Tailwind class generation uses role names directly (`bg-canvas`,
            // `text-muted`, `border-default`). Note the deliberate rename of
            // `text.*` to `ink.*` to avoid the `text-text-*` class collision
            // (Tailwind utility prefix `text-` + token key `text`).
            colors: colorUtilities,
            // ring-offset gaps draw in the page's own ground, not Tailwind's
            // default white — on canvas/subtle surfaces a white gap read as a
            // halo. canvas ≈ paper to the eye, so one
            // default serves every surface, in either theme; override per-site
            // only if a ring ever sits on a fill of the other lightness.
            ringOffsetColor: { DEFAULT: "rgb(var(--color-canvas))" },
            // Per docs/DESIGN_TOKENS.md §3 (Spacing tokens).
            // Six-step scale aliasing the muji-* values; named `xs..2xl` so
            // utilities read as `p-md`, `gap-lg`, `mt-2xl`. Page containers pad
            // with the default `px-6` (1.5rem, the value of `space.lg`).
            spacing: {
                xs: '0.5rem',
                sm: '0.75rem',
                md: '1rem',
                lg: '1.5rem',
                xl: '2.5rem',
                '2xl': '3.5rem',
            },
            // Per docs/DESIGN_TOKENS.md §3 (Measure). The paper column; every
            // other page type reads at the default `max-w-3xl`.
            maxWidth: {
                paper: '46rem',
            },
            // Per docs/DESIGN_TOKENS.md §4 (Radius tokens).
            // Spec ties `link`, `button`, `input` all to 0.75rem; deduplicated
            // here to a single `tile` key. `section` and `invariant`
            // keep their distinct roles.
            borderRadius: {
                section: '1.25rem',
                invariant: '1rem',
                tile: '0.75rem',   // shared by .muji-links a, button, input
            },
            // Per docs/DESIGN_TOKENS.md §2 (Typography tokens — Font stack).
            // Fonts are self-hosted from `app/fonts` via `next/font/local` in
            // `app/layout.tsx` and exposed as CSS variables so the Tailwind
            // stacks resolve to the shipped files at runtime. The default `sans` and `mono`
            // keys are also overridden so any `font-sans` / `font-mono`
            // consumer (including body inheritance) picks up the MUJI stack.
            fontFamily: {
                sans: [
                    'var(--font-noto-sans-jp)',
                    'var(--font-inter)',
                    'Helvetica Neue',
                    'Arial',
                    'sans-serif',
                ],
                mono: [
                    'var(--font-jetbrains-mono)',
                    'ui-monospace',
                    'SFMono-Regular',
                    'Menlo',
                    'monospace',
                ],
            },
            // Per docs/DESIGN_TOKENS.md §2 (Type scale).
            // Each entry is [size, { lineHeight, letterSpacing, fontWeight }]
            // so a single utility (e.g. `text-heading-h1`) carries the full
            // metric set without needing a chain of utilities.
            fontSize: {
                'heading-h1': ['2rem', { lineHeight: '1.25', letterSpacing: '0.005em', fontWeight: '600' }],
                'heading-h2': ['1.5rem', { lineHeight: '1.3', letterSpacing: '0.005em', fontWeight: '600' }],
                'heading-h3': ['1.125rem', { lineHeight: '1.4', letterSpacing: '0.005em', fontWeight: '600' }],
                'body-lead': ['1.125rem', { lineHeight: '1.6', letterSpacing: '0.005em', fontWeight: '400' }],
            },
            // Per docs/DESIGN_TOKENS.md §5 (Shadow tokens).
            // Only the section-card shadow is named; link and invariant cards
            // are explicitly shadow-less and use Tailwind's existing `shadow-none`.
            boxShadow: {
                section: '0 2px 8px 0 rgba(0, 0, 0, 0.03)',
            },
        },
    },
    plugins: [
        // The two themes as custom properties, one value per token, both
        // written from `designTokenValues.ts`. `color-scheme` lets the
        // browser draw its own controls and scrollbars in the same theme.
        plugin(({ addBase }) => {
            addBase({
                ":root": { ...themeVariables(colorTokens), "color-scheme": "light" },
                ".dark": { ...themeVariables(darkColorTokens), "color-scheme": "dark" },
            });
        }),
    ],
};

export default config;
