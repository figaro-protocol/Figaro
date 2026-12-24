/**
 * The address the site is served at, with no trailing slash: the one reading of
 * `NEXT_PUBLIC_SITE_URL`. The deploying host names itself there; a build with
 * the variable unset resolves the sitemap's addresses and the link previews
 * against a stable placeholder, never a localhost default, so it does not fail.
 */
export function siteUrl(): string {
    return process.env.NEXT_PUBLIC_SITE_URL?.replace(/\/$/, "") || "https://figaro.example";
}
