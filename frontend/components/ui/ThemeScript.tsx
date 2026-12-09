import { THEME_INIT_SCRIPT } from "@/lib/shared/theme";

/**
 * The inline script that puts the visitor's stored theme on `<html>` before
 * first paint (`lib/shared/theme.ts` `THEME_INIT_SCRIPT`). The `(app)` and
 * `(tools)` layouts render it ahead of their providers, so the prerendered
 * page carries it and the page never flashes the other theme.
 *
 * Its body is a constant of this build and takes no input, which is why this
 * file may use the raw-HTML attribute (`eslint.config.mjs`). The static
 * export's post-build pass lists its SHA-256 in each page's
 * Content-Security-Policy (`scripts/csp-inline-hashes.mjs`), so it runs where
 * an injected script does not.
 */
export function ThemeScript() {
    return <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />;
}
