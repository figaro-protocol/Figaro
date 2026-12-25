# docs-site — the builders' documentation

The builder's manual for the Figaro Protocol, rendered as a static site. The public site (`frontend/`) presents the protocol; this one is for the people and the software agents who build on it. It is a separate app with its own dependencies; nothing in `frontend/` or `sdk/` depends on it.

## What renders here

The manual is written here, for a builder: every page under `site/` is the manual's own, and `site/` also holds the sidebar map (`meta.json` per section). Beside those pages the site renders the public agent prompts (`ecosystem-agents/*.md`), which live where they are and are copied in at build time by `scripts/assemble-content.mjs`; it adds the frontmatter fumadocs needs and rewrites repo-relative links (to the sibling page when the target is also rendered here, to GitHub otherwise). `docs/`, the internal build reference, is never rendered, and the script refuses a copied page that links into it. The typedoc output under `frontend/public/sdk-api/` is copied into `public/sdk-api/` the same way, so the export carries the API reference at `/sdk-api/`. To add or reorder a page, edit `site/` and its `meta.json`; to render another prompt, edit the `SOURCES` table in the script.

`$…$` in a source is LaTeX (remark-math + rehype-katex); the sources are compiled as plain markdown, so braces and angle brackets in prose stay literal.

## Build

```bash
# from the repository root: the API reference the process design copies in
npm ci --workspace sdk
npm run docs --workspace sdk

cd docs-site
npm install
npm run build      # runs the processDesign first, then `next build`; the site lands in out/
npm run dev        # assembles, then serves with hot reload
```

`content/`, `public/sdk-api/`, `out/`, `.next/`, and `.source/` are generated and ignored.

## Deploy shape

`out/` is a plain static file tree (`output: 'export'`, `trailingSlash: true` — every route is `<route>/index.html`), servable from any static host under its own subdomain with no rewrite layer and no Node.js runtime. Search runs client-side over an index prerendered into the export.
