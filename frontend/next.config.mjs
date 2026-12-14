import { execSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import * as viemChains from "viem/chains";
// `next/constants` has no ESM export map entry in this Next version, so the
// phase is matched by its documented literal value.
const PHASE_PRODUCTION_BUILD = 'phase-production-build';

/** @type {import('next').NextConfig} */

// BUILD-TIME SAFETY GATE.
//
// The test-helper / test-signer paths (?e2e=mock, the injected test private key,
// the fake dev provider) are all gated OFF in code by a `NODE_ENV==='production'`
// check — BUT those gates pivot on `NEXT_PUBLIC_*` flags that are compiled INTO
// the bundle at build time. A `.env.local` carrying `NEXT_PUBLIC_ENABLE_TEST_HELPERS=true`
// is gitignored, so a clean CI build is safe; but a production build accidentally
// run from a developer's working tree would inline `true` and ship a reachable
// mock/test path. No runtime check can catch a compile-time inline, so it must be
// caught here, at build time, and FAIL LOUD.
//
// The Playwright e2e harness legitimately runs a production build WITH these flags;
// it opts in explicitly via `FIGARO_ALLOW_TEST_HELPERS=1`. A real deploy build
// never sets that escape, so a stray test flag aborts the build.
// The gate binds to the PRODUCTION-BUILD PHASE only: `next build` is the sole
// invocation that compiles env flags into a bundle. Other config loads in a
// production NODE_ENV (`next start`) inline nothing and pass.
function assertNoTestFlagsInProductionBuild() {
    const TEST_FLAGS = [
        'NEXT_PUBLIC_ENABLE_TEST_HELPERS',
        'NEXT_PUBLIC_USE_TEST_SIGNER',
        'NEXT_PUBLIC_TEST_PRIVATE_KEY',
        'NEXT_PUBLIC_DEV_ADDRESS',
        // Moves the e2e devnet sessions off the mock bus onto a real XMTP
        // broker (lib/data/handoff/channel.ts); harness-only.
        'NEXT_PUBLIC_E2E_HANDOFF_CHANNEL',
    ];
    const allowed = process.env.FIGARO_ALLOW_TEST_HELPERS === '1';
    if (!allowed) {
        const leaked = TEST_FLAGS.filter((f) => {
            const v = process.env[f];
            return v !== undefined && v !== '' && v !== '0' && v !== 'false';
        });
        if (leaked.length > 0) {
            throw new Error(
                `Refusing to build: test-helper flag(s) set in a production build: ${leaked.join(', ')}. ` +
                `These inline into the bundle and expose ?e2e=mock / the test signer. Unset them for a deploy ` +
                `build (or set FIGARO_ALLOW_TEST_HELPERS=1 for the e2e harness).`,
            );
        }
    }
}

// The XMTP network a build coordinates over is DEPLOYMENT CONFIG, compiled in:
// `dev` (XMTP's public dev network, whose inboxes every developer on earth
// shares) or `production` (testnet and mainnet). Unset, the running code reads
// `dev` — right for `next dev`, silently wrong for a deploy. So a production
// build must name it. The third value the code takes, `local` (a broker on the
// build machine, with NEXT_PUBLIC_XMTP_API_URL naming it), is the e2e
// harness's: a deploy build that names it is refused here like any other test
// setting. The e2e harness builds (FIGARO_ALLOW_TEST_HELPERS=1) coordinate over
// the mock bus or name the network themselves, and are not deploys.
function assertXmtpNetworkNamedInProductionBuild() {
    if (process.env.FIGARO_ALLOW_TEST_HELPERS === '1') return;
    const env = (process.env.NEXT_PUBLIC_XMTP_ENV ?? '').trim();
    if (env !== 'dev' && env !== 'production') {
        throw new Error(
            `Refusing to build: NEXT_PUBLIC_XMTP_ENV is ${env ? `"${env}"` : 'unset'}. A production build names the XMTP ` +
            `network it coordinates over — "production" for testnet and mainnet, "dev" for a build that is not a deploy. ` +
            `"local" is the e2e harness's (FIGARO_ALLOW_TEST_HELPERS=1).`,
        );
    }
}

// The IPFS node a build names (`NEXT_PUBLIC_IPFS_API_URL`) is compiled in, so
// every visitor of that build would pin through that one node. The devnet and
// the e2e harness name their local Kubo; a build for a public chain names
// none: each wallet pins through its own node or a service it chooses
// (`lib/shared/ipfsService.ts` `activePublishTarget`). The chain is told as
// `lib/shared/chains.ts` `chainNamed` tells it: `NEXT_PUBLIC_CHAIN` unset is
// the devnet, and a name is a key of viem's registry. A registry chain whose
// RPC is the loopback (anvil, foundry, hardhat, localhost) is a local chain;
// every other is public. The e2e harness (FIGARO_ALLOW_TEST_HELPERS=1) is not
// a deploy and keeps its local node.
function isPublicChainBuild() {
    const name = (process.env.NEXT_PUBLIC_CHAIN ?? '').trim();
    if (!name) return false;
    const chain = viemChains[name];
    // A name the registry does not hold is refused by `chainNamed` when the
    // bundle loads; here it is not a local chain, so it counts as public.
    if (typeof chain !== 'object' || chain === null || !('id' in chain)) return true;
    const rpcs = chain.rpcUrls?.default?.http ?? [];
    return !rpcs.some((u) => /^https?:\/\/(127\.0\.0\.1|localhost)(:|\/|$)/.test(u));
}

function assertNoIpfsNodeInPublicChainBuild() {
    if (process.env.FIGARO_ALLOW_TEST_HELPERS === '1') return;
    const node = (process.env.NEXT_PUBLIC_IPFS_API_URL ?? '').trim();
    if (node && isPublicChainBuild()) {
        throw new Error(
            `Refusing to build: NEXT_PUBLIC_IPFS_API_URL is "${node}" in a build for the public chain ` +
            `"${process.env.NEXT_PUBLIC_CHAIN}". Every visitor would pin through that one node; a public build names ` +
            `none, and each wallet pins through its own node or a service it chooses. Unset it for this build.`,
        );
    }
}

// The site's own chain endpoints are compiled in: `NEXT_PUBLIC_RPC_URL_BY_CHAIN`
// is a JSON object from a chain's number to the free public endpoint every
// visitor of that chain reads through unless it entered its own, or to a list
// of them tried in order (`lib/shared/publicClient.ts` `siteRpcUrlsFor`). A chain the map leaves out
// has no site endpoint, and its reads are refused. So a build refuses a map
// it cannot read, and an entry equal to a private endpoint of its
// environment: the endpoints that serve the deploys and the scripts carry a
// provider's key, and a compiled-in key is published to every visitor. It
// sees only what its shell exported and what the frontend's settings files
// hold. The single-chain `NEXT_PUBLIC_RPC_URL` it replaced is refused, so a
// build that still names it does not ship with no endpoint unnoticed.
const PRIVATE_RPC_VARIABLES = ['RPC_URL', 'SEPOLIA_RPC_URL', 'MAINNET_RPC_URL'];
const PRIVATE_RPC_LIST_VARIABLE = 'FIGARO_ANALYST_CROSSCHECK_RPC_URLS';

const sameEndpoint = (a, b) => a.trim().replace(/\/+$/, '') === b.trim().replace(/\/+$/, '');

function assertSiteRpcMapInProductionBuild() {
    if ((process.env.NEXT_PUBLIC_RPC_URL ?? '').trim()) {
        throw new Error(
            'Refusing to build: NEXT_PUBLIC_RPC_URL is set, and no page reads it. Name the site\'s endpoint for each ' +
            'chain in NEXT_PUBLIC_RPC_URL_BY_CHAIN, a JSON object from the chain\'s number to the address ' +
            '(\'{"11155111":"https://…"}\').',
        );
    }
    const raw = (process.env.NEXT_PUBLIC_RPC_URL_BY_CHAIN ?? '').trim();
    if (!raw) return;
    let map;
    try {
        map = JSON.parse(raw);
    } catch {
        map = undefined;
    }
    if (typeof map !== 'object' || map === null || Array.isArray(map)) {
        throw new Error(
            'Refusing to build: NEXT_PUBLIC_RPC_URL_BY_CHAIN is not a JSON object from a chain\'s number to an ' +
            'address (\'{"11155111":"https://…"}\').',
        );
    }
    const privates = [
        ...PRIVATE_RPC_VARIABLES.map((name) => [name, process.env[name] ?? '']),
        ...(process.env[PRIVATE_RPC_LIST_VARIABLE] ?? '').split(',').map((url) => [PRIVATE_RPC_LIST_VARIABLE, url]),
    ].filter(([, url]) => url.trim() !== '');
    const isHttp = (url) => typeof url === 'string' && /^https?:\/\//.test(url.trim());
    for (const [chainId, entry] of Object.entries(map)) {
        // An entry is one address, or a list of them tried in order.
        const urls = Array.isArray(entry) ? entry : [entry];
        if (!/^[1-9]\d*$/.test(chainId) || urls.length === 0 || !urls.every(isHttp)) {
            throw new Error(
                `Refusing to build: NEXT_PUBLIC_RPC_URL_BY_CHAIN has the entry "${chainId}", which is not a chain's ` +
                'number naming an http(s) address or a non-empty list of them.',
            );
        }
        for (const url of urls) {
            // The private endpoint is never printed: it carries a key.
            const match = privates.find(([, priv]) => sameEndpoint(priv, url));
            if (match) {
                throw new Error(
                    `Refusing to build: NEXT_PUBLIC_RPC_URL_BY_CHAIN names, for chain ${chainId}, the endpoint ${match[0]} ` +
                    'holds. That endpoint is private and would be published to every visitor; name a free public one.',
                );
            }
        }
    }
}

// STATIC EXPORT.The frontend is a protocol surface with ZERO server routes —
// every page reads chain + IPFS client-side (reads-at-edge). `output: 'export'`
// prerenders each route to static HTML at build time (real content for
// curl/crawlers) and ships it as a plain file tree in `out/`, servable from any
// CDN or static host with no Node.js runtime.
//
// What a static export CANNOT do, and where each moved:
//   - Server `headers()` / CSP  → the hosting/CDN layer. Per-request CSP
//     nonces need middleware, which is incompatible with output: export;
//     a static deploy applies a hash- or 'unsafe-inline'-based CSP +
//     the HSTS/X-Frame/etc. headers at the edge. The full policy that must
//     be reproduced there is `public/_headers`, which ships in the export.
//   - `redirects()` / `rewrites()` → the hosting layer. The RPC transport
//     points straight at the chain endpoint in every environment (see
//     `lib/shared/publicClient.ts`).
//   - Dynamic route segments over open-world ids → query params. An id (any
//     processId / seller address / assembly slug) is unknowable at build time,
//     so `generateStaticParams` cannot enumerate it. The id-bearing routes read
//     it client-side from a query param behind a Suspense boundary:
//       /orders/view?process=<id>   /audit/view?process=<id>
//       /s/view?seller=<addr>       /s/checkout?seller=<addr>
//       /processes/designer/{view,edit}?slug=<slug>

const nextConfig = {
    reactStrictMode: true,

    // Emit a static export to `out/` on `next build`.
    output: 'export',

    // Directory-per-route export shape: each route emits `<route>/index.html`
    // (not `<route>.html`), and every canonical URL carries a trailing slash.
    // This is the only shape that resolves on EVERY static host with no
    // rewrite config — Cloudflare Pages / Netlify serve the directory index
    // and redirect the slashless form, IPFS gateways resolve only
    // directory + index.html, and a bare nginx `$uri/` try_files hits it.
    // Under the flat `.html` shape (trailingSlash: false), `/why/` 404s on
    // hosts without a rewrite layer — external links that pick up a slash
    // are lost. `scripts/serve-export.mjs`
    // resolves both shapes, so the e2e webServer needs no change.
    trailingSlash: true,

    // next/image's default loader needs a server to optimize on demand; a
    // static export has none, so images are served as-authored.
    images: {
        unoptimized: true,
    },

    // Build directory. Defaults to `.next`. The Playwright e2e webServer sets
    // NEXT_DISTDIR=.next-e2e so its build cache is isolated from the developer's
    // interactive :3000 build (`.next`); the static `out/` tree is separate
    // from either build cache.
    distDir: process.env.NEXT_DISTDIR || '.next',

    // The build id is the commit the tree was built from, so two builds of one
    // commit carry the same id in every file that names it. Next's default is a
    // random id for each build, which makes two builds of one commit differ
    // (`.github/workflows/site-reproducible-build.yml` compares them). Outside a
    // git checkout the default stands.
    generateBuildId: async () => {
        try {
            return execSync('git rev-parse HEAD', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim() || null;
        } catch {
            return null;
        }
    },

    webpack: (config) => {
        config.resolve.alias = {
            ...(config.resolve.alias || {}),
            '@react-native-async-storage/async-storage': false,
            'pino-pretty': false,
        };
        config.resolve.fallback = {
            ...config.resolve.fallback,
            fs: false,
            net: false,
            tls: false,
            crypto: false,
            stream: false,
            http: false,
            https: false,
            zlib: false,
            path: false,
            os: false,
            '@react-native-async-storage/async-storage': false,
            'pino-pretty': false,
        };
        config.externals.push("pino-pretty", "lokijs", "encoding");
        // yoga-layout (via @react-pdf/renderer) reads import.meta.url, which
        // webpack inlines as the builder's absolute file path; the served
        // bundle must name no machine (scripts/webpack/strip-import-meta-url.cjs).
        config.module.rules.push({
            test: /yoga-layout[\\/]dist[\\/]binaries[\\/]yoga-wasm-base64-esm\.js$/,
            loader: fileURLToPath(new URL("./scripts/webpack/strip-import-meta-url.cjs", import.meta.url)),
        });
        return config;
    },
};

export default function config(phase) {
    if (phase === PHASE_PRODUCTION_BUILD) {
        assertNoTestFlagsInProductionBuild();
        assertXmtpNetworkNamedInProductionBuild();
        assertNoIpfsNodeInPublicChainBuild();
        assertSiteRpcMapInProductionBuild();
    }
    return nextConfig;
}
