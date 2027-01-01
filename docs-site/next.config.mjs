import { createMDX } from 'fumadocs-mdx/next';
import { STATIC_EXPORT } from '../scripts/static-export.mjs';

const withMDX = createMDX();

// STATIC EXPORT, the settings frontend/next.config.mjs shares
// (scripts/static-export.mjs): `out/` is a plain file tree the deploy places at
// `/docs` on the main host (option A — no proxy, no subdomain). The `basePath`
// prefixes every route and asset URL with `/docs`, which is what makes the
// export self-consistent when served under that path.
/** @type {import('next').NextConfig} */
const config = {
    ...STATIC_EXPORT,
    basePath: '/docs',
};

export default withMDX(config);
