// The settings of a static export that both Next builds (frontend/, docs-site/)
// share: each spreads them into its config.

import { commitId } from "./build-commit.mjs";

export const STATIC_EXPORT = {
    reactStrictMode: true,

    // Emit a static export to `out/` on `next build`: a plain file tree,
    // servable from any CDN or static host with no Node.js runtime.
    output: "export",

    // Directory-per-route export shape: each route emits `<route>/index.html`
    // (not `<route>.html`), and every canonical URL carries a trailing slash.
    // This is the only shape that resolves on EVERY static host with no
    // rewrite config — Cloudflare Pages / Netlify serve the directory index
    // and redirect the slashless form, IPFS gateways resolve only
    // directory + index.html, and a bare nginx `$uri/` try_files hits it.
    // Under the flat `.html` shape (trailingSlash: false), `/why/` 404s on
    // hosts without a rewrite layer — external links that pick up a slash
    // are lost. `frontend/scripts/serve-export.mjs`
    // resolves both shapes, so the e2e webServer needs no change.
    trailingSlash: true,

    // next/image's default loader needs a server to optimize on demand; a
    // static export has none, so images are served as-authored.
    images: {
        unoptimized: true,
    },

    // The build id is the commit the tree was built from, so two builds of one
    // commit carry the same id in every file that names it. Next's default is a
    // random id for each build, which makes two builds of one commit differ.
    // Outside a git checkout the default stands (build-commit.mjs).
    generateBuildId: async () => commitId(),
};
