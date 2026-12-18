#!/usr/bin/env node
/**
 * The marketing pages ship no wallet code.
 *
 * Reads a Next production build (`next build` with `output: 'export'`). The
 * routes come from the build's own lists: one `page_client-reference-manifest.js`
 * per page under `<build>/server/app/`, whose path names the page's route
 * groups. The chunks come from what each page asks the browser for: the
 * prerendered HTML of the route (`<build>/server/app/<path>.html`, one file per
 * generated parameter of a dynamic route), every `static/chunks/….js` it names,
 * in a `<script src>` or in the flight payload that tells React which chunks
 * each client component needs. A route with no HTML file fails the check.
 *
 * Next's per-page lists are not read for the chunks: a page's list joins those
 * of every layout at its path with the route groups removed, so a marketing
 * page's list also holds the `(app)` and `(tools)` layouts' client components,
 * which the page never requests.
 *
 * In those chunks it searches markers of the wallet stack that survive
 * minification: package-unique error names and string literals of wagmi,
 * wagmi's connector set, EIP-6963 discovery and viem's wallet client. The
 * word WalletConnect is no marker: it is in viem's RPC error classes
 * (`WalletConnectSessionSettlementError`), which a public client carries.
 * The QR connector's marker is the storage key of the visitor's project id
 * (`frontend/lib/shared/walletConnectSetting.ts`): its loader reads it, so a
 * page that carries the loader, and so its dynamic import, carries the key.
 *
 * A marker only counts if it can fire: the script first searches the chunks
 * of every `(app)` and `(tools)` page, and fails when a marker is found in
 * none of them (the build moved, the marker no longer survives).
 *
 * `frontend/tests/lib/marketingWalletScopeFileLevel.test.ts` holds the import
 * graph. This check holds what that test cannot see: a computed `import()`, a
 * package that bundles wagmi without declaring it, and a client component
 * that a marketing layout and a wallet layout both import directly, which
 * Next lists on the marketing page with the wallet layout's chunks
 * (`frontend/components/shared/WalletTierFooter.tsx`).
 *
 * Usage: node scripts/check-marketing-bundle-no-wallet.mjs [buildDir]
 *        node scripts/check-marketing-bundle-no-wallet.mjs --self-test
 * buildDir defaults to frontend/.next (run `next build` first).
 * Exit 0: no hit. Exit 1: a hit, a marker with no witness, or a route with no
 * HTML of its own. Exit 2: usage.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isProgram } from "./run-as-program.mjs";

export const MARKERS = [
    ["wagmi", "WagmiProviderNotFoundError"],
    ["wagmi core", "ConnectorNotConnectedError"],
    ["wagmi core", "ConnectorChainMismatchError"],
    ["wagmi connectors", "metaMask"],
    ["wagmi connectors", "coinbaseWallet"],
    ["EIP-6963 discovery", "eip6963:announceProvider"],
    ["viem wallet client", "wallet_watchAsset"],
    ["QR wallet connector", "figaro.walletconnect-project-id"],
];

function walk(dir, keep) {
    const out = [];
    const go = (d) => {
        for (const e of fs.readdirSync(d, { withFileTypes: true })) {
            const full = path.join(d, e.name);
            if (e.isDirectory()) go(full);
            else if (keep(e.name)) out.push(full);
        }
    };
    if (fs.existsSync(dir)) go(dir);
    return out;
}

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The HTML files of a route, as paths relative to `server/app`: route groups removed, a dynamic segment matching any. */
function htmlPattern(route) {
    const segments = route.split("/").filter((s) => s && !/^\(.+\)$/.test(s));
    if (segments.length === 0) return /^index\.html$/;
    const parts = segments.map((s) =>
        /^\[\[?\.\.\./.test(s) ? ".+" : /^\[.+\]$/.test(s) ? "[^/]+" : escape(s),
    );
    return new RegExp(`^${parts.join("/")}\\.html$`);
}

/** Every `static/chunks/….js` an HTML file names, decoded. */
function namedChunks(html) {
    const out = new Set();
    for (const m of html.matchAll(/static\/chunks\/[^"'\\\s<>]+?\.js/g)) out.add(decodeURIComponent(m[0]));
    return out;
}

/** Map of route -> { files, chunks }: the HTML files of each page and the chunks they name. */
export function routeChunks(buildDir) {
    const appDir = path.join(buildDir, "server", "app");
    const htmls = walk(appDir, (n) => n.endsWith(".html")).map((f) => path.relative(appDir, f).split(path.sep).join("/"));
    const pages = walk(appDir, (n) => n === "page_client-reference-manifest.js").map((file) => {
        const route = "/" + path.relative(appDir, path.dirname(file)).split(path.sep).join("/");
        return { route, pattern: htmlPattern(route), dynamic: (route.match(/\[/g) ?? []).length };
    });
    const routes = new Map(pages.map(({ route }) => [route, { files: [], chunks: new Set() }]));
    // Next refuses two routes of different groups at one path, so an HTML file
    // is one route's; a static route outranks a dynamic one that also matches.
    for (const h of htmls) {
        const owner = pages.filter((p) => p.pattern.test(h)).sort((a, b) => a.dynamic - b.dynamic)[0];
        if (!owner) continue;
        const entry = routes.get(owner.route);
        entry.files.push(h);
        namedChunks(fs.readFileSync(path.join(appDir, h), "utf8")).forEach((c) => entry.chunks.add(c));
    }
    for (const entry of routes.values()) entry.chunks = [...entry.chunks].sort();
    return routes;
}

const isMarketing = (r) => r === "/(marketing)" || r.startsWith("/(marketing)/");
const isApp = (r) => r.startsWith("/(app)") || r.startsWith("/(tools)");

export function check(buildDir, log = console.log) {
    const routes = routeChunks(buildDir);
    const cache = new Map();
    const text = (c) => {
        if (!cache.has(c)) {
            const f = path.join(buildDir, c);
            cache.set(c, fs.existsSync(f) ? fs.readFileSync(f, "utf8") : null);
        }
        return cache.get(c);
    };
    let failed = false;
    const appChunks = new Set();
    for (const [r, { chunks }] of routes) if (isApp(r)) chunks.forEach((c) => appChunks.add(c));
    if (appChunks.size === 0) {
        log("FAIL: no (app) or (tools) page with HTML found in the build; no marker can be witnessed");
        return 1;
    }
    for (const [label, marker] of MARKERS) {
        const witness = [...appChunks].find((c) => text(c)?.includes(marker));
        if (!witness) {
            log(`FAIL: marker "${marker}" (${label}) is in no chunk of an (app) or (tools) page; the check cannot fire on it`);
            failed = true;
        }
    }
    const marketing = [...routes].filter(([r]) => isMarketing(r)).sort(([a], [b]) => a.localeCompare(b));
    if (marketing.length === 0) {
        log("FAIL: no (marketing) route found in the build");
        return 1;
    }
    let hits = 0;
    let pages = 0;
    for (const [route, { files, chunks }] of marketing) {
        if (files.length === 0) {
            log(`FAIL: ${route}: the build holds no prerendered HTML for this route`);
            failed = true;
            continue;
        }
        pages += files.length;
        for (const c of chunks) {
            const t = text(c);
            if (t === null) {
                log(`FAIL: ${route}: chunk ${c} is named by its HTML and is not on disk`);
                failed = true;
                continue;
            }
            for (const [label, marker] of MARKERS)
                if (t.includes(marker)) {
                    log(`HIT: ${route}: chunk ${c} holds "${marker}" (${label})`);
                    hits++;
                    failed = true;
                }
        }
    }
    log(`${marketing.length} marketing routes (${pages} HTML files), ${routes.size - marketing.length} others, ${appChunks.size} app chunks as witness, ${hits} hits`);
    if (process.env.FIGARO_BUNDLE_CHECK_VERBOSE)
        for (const [r, { files, chunks }] of marketing) log(`  ${r}: ${files.length} HTML, ${chunks.length} chunks`);
    return failed ? 1 : 0;
}

/** A fixture build: one (marketing) and one (app) route; `leak` makes the marketing HTML name a chunk with a marker. */
function fixture(leak) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bundle-check-"));
    const w = (rel, body) => {
        fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
        fs.writeFileSync(path.join(dir, rel), body);
    };
    const man = (key) =>
        `globalThis.__RSC_MANIFEST=(globalThis.__RSC_MANIFEST||{});globalThis.__RSC_MANIFEST["${key}"]={}`;
    const page = (chunks) =>
        `<html><body>${chunks.map((c) => `<script src="/_next/${c}" async=""></script>`).join("")}` +
        `<script>self.__next_f.push([1,"2:I[1,[\\"7\\",\\"static/chunks/m.js\\"],\\"X\\"]"])</script></body></html>`;
    w("static/chunks/main.js", "console.log(1)");
    w("static/chunks/m.js", "console.log(2)");
    w("static/chunks/w.js", 'throw new Error("WagmiProviderNotFoundError")');
    w("static/chunks/a.js", MARKERS.map(([, m]) => `"${m}"`).join(";"));
    w("static/chunks/app/(marketing)/page-1.js", "");
    w("static/chunks/app/(app)/orders/page-2.js", "");
    w("server/app/(marketing)/page_client-reference-manifest.js", man("/(marketing)/page"));
    w("server/app/(app)/orders/page_client-reference-manifest.js", man("/(app)/orders/page"));
    w("server/app/index.html", page(["static/chunks/main.js", "static/chunks/app/(marketing)/page-1.js", ...(leak ? ["static/chunks/w.js"] : [])]));
    w("server/app/orders.html", page(["static/chunks/main.js", "static/chunks/app/(app)/orders/page-2.js", "static/chunks/a.js"]));
    return dir;
}

function selfTest() {
    const quiet = () => {};
    const dirs = [];
    const run = (make, logger = quiet) => {
        const d = make();
        dirs.push(d);
        return check(d, logger);
    };
    const clean = run(() => fixture(false));
    const leaked = run(() => fixture(true), console.log);
    // An (app) chunk that lacks a marker fails on the witness rule.
    const unwitnessed = run(() => {
        const d = fixture(false);
        fs.writeFileSync(path.join(d, "static/chunks/a.js"), "nothing");
        return d;
    });
    // A marketing route whose HTML is missing fails: nothing was read for it.
    const noHtml = run(() => {
        const d = fixture(false);
        fs.rmSync(path.join(d, "server/app/index.html"));
        return d;
    });
    for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
    const ok = clean === 0 && leaked === 1 && unwitnessed === 1 && noHtml === 1;
    console.log(
        `self-test: clean=${clean} (want 0), leaked=${leaked} (want 1), no witness=${unwitnessed} (want 1), ` +
            `no HTML=${noHtml} (want 1): ${ok ? "pass" : "FAIL"}`,
    );
    return ok ? 0 : 1;
}

if (isProgram(import.meta.url)) {
    const arg = process.argv[2];
    if (arg === "--self-test") process.exit(selfTest());
    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
    const dir = path.resolve(arg ?? path.join(root, "frontend", ".next"));
    if (!fs.existsSync(path.join(dir, "server", "app"))) {
        console.error(`no build at ${dir}: run \`next build\` in frontend/ first`);
        process.exit(2);
    }
    process.exit(check(dir));
}
