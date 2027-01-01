#!/usr/bin/env node
/**
 * estate-crawl.mjs — hygiene crawl of the PUBLIC estate the repo-side guards
 * structurally cannot see: the deployed site and the registered/pinned
 * documents. It serves the hygiene audit ("Sorry"/"dutch auction"
 * reports reproduced on no surface; this keeps that provable).
 *
 * What it checks, with the same residue class the pre-commit vocab guard
 * enforces in-repo (lint-no-closed-world-vocab.sh FAIL_RESIDUE) plus the
 * estate's retired-term list:
 *   1. SITE  — every sitemap route's HTML and machine-facing index.txt,
 *              plus /llms.txt and /_headers.
 *   2. PINS  — every contentURI registered in the list of keys under the clause kind /
 *              the list of keys (process design kind) / MembersRegistry (event enumeration from
 *              deploymentBlock), fetched through the IPFS gateway.
 *
 * Read-only everywhere. Exit 1 on any hit so the end-of-session hygiene turn
 * can gate on it.
 *
 * Env:
 *   ESTATE_SITE_URL — site origin (default https://figaro-protocol.pages.dev;
 *                     the apex hostname is filtered on the maintainer's LAN)
 *   RPC_URL         — chain RPC. publicnode intermittently returns EMPTY
 *                     eth_getLogs results with no error
 *                     — prefer the Infura endpoint from ~/.figaro-deploy.env.
 *   ESTATE_RECORD   — deployment record (default deployments/11155111.json)
 *   ESTATE_GATEWAY  — IPFS gateway origin (default the record-era Pinata
 *                     gateway; ipfs.io fallback is automatic)
 *   ESTATE_SKIP_PINS=1 — site-only crawl (no RPC needed)
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createPublicClient, http } from "viem";
import {
    KEY_REGISTRY_ABI,
    MEMBERS_REGISTRY_ABI,
    DEFAULT_LOG_CHUNK_SIZE,
    fetchLogsChunked,
    parseIpfsUri,
} from "@figaro-protocol/sdk";
import { contentUrl } from "../../scripts/check-deployment-held-values.mjs";
import { SEPOLIA_PUBLIC_RPC_URL } from "../../scripts/sepolia-rpc.mjs";

// The canonical ABIs, never hand-written fragments: a fabricated ABI never
// errors — it just sees nothing (lint-no-handwritten-kernel-abis.sh).
const eventItem = (abi, name) => abi.find((e) => e.type === "event" && e.name === name);

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const SITE = (process.env.ESTATE_SITE_URL ?? "https://figaro-protocol.pages.dev").replace(/\/$/, "");
const RECORD = path.resolve(ROOT, process.env.ESTATE_RECORD ?? "deployments/11155111.json");
const GATEWAY = (process.env.ESTATE_GATEWAY ?? "https://silver-recent-capybara-403.mypinata.cloud").replace(/\/$/, "");
const FALLBACK_GATEWAY = "https://ipfs.io";

// Mirror of lint-no-closed-world-vocab.sh FAIL_RESIDUE (capital Sorry only —
// Lean's lowercase `sorry`-free claims are legitimate) + the estate's
// retired-term list. Extend both together.
const RESIDUE =
    /\bSorry\b|[Aa]s an AI|I apologi[sz]|I cannot assist|lorem ipsum|[Cc]oming soon|This is a placeholder|[Nn]ote to self/;
const RETIRED =
    /[Dd]utch[- ][Aa]uction|MatchPool|boostedTag|rpgfTag|\/sellers\/|\/dispute\/|\/integrate\/|[Ff]ulfil+ment/;

// Immutable Sepolia registrations carrying a since-retired word — first-write-
// wins makes the pin permanent; each entry needs a reason and a mainnet plan.
const PIN_ALLOWLIST = new Map([
    // figaro-merchant-process v1: the description's "order-fulfillment flow"
    // is ordinary English in a spec description — not the closed-world
    // stored-modality vocabulary the guard bans. Do not reword the seed;
    // the same bytes register on every network.
    ["QmfEt9p5GwY1RnhfcoY1PqKcBAEuce7SVhoaeYypx1gFYR", "fulfillment wording ruled fine as-is"],
]);

let hits = 0;
const flag = (where, kind, line) => {
    hits += 1;
    console.log(`[estate] ${where} — ${kind}: ${line.trim().slice(0, 160)}`);
};
const scan = (where, text) => {
    // Papers narrate the project's history and write ordinary English —
    // exempt from the retired-term class (mirrors the repo guard's papers
    // exemption); residue is never history and is checked everywhere.
    const papersExempt = where.startsWith("/papers/");
    for (const line of text.split("\n")) {
        if (RESIDUE.test(line)) flag(where, "residue", line);
        if (!papersExempt && RETIRED.test(line)) flag(where, "retired-term", line);
    }
};

const fetchText = async (url) => {
    const res = await fetch(url, { redirect: "follow" });
    if (!res.ok) return null;
    return await res.text();
};

/** A registered document's text, read where its URI says (`contentUrl`). */
const fetchUri = async (uri, gateway) => {
    const url = contentUrl(uri, gateway);
    return url ? fetchText(url) : null;
};

// ── 1. Site ─────────────────────────────────────────────────────────
const sitemap = await fetchText(`${SITE}/sitemap.xml`);
if (!sitemap) {
    console.error(`[estate] cannot fetch ${SITE}/sitemap.xml — is the site up?`);
    process.exit(2);
}
const routes = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => new URL(m[1]).pathname);
let siteMisses = 0;
for (const route of routes) {
    const html = await fetchText(`${SITE}${route}`);
    if (html === null) { siteMisses += 1; console.log(`[estate] ${route} — unfetchable`); continue; }
    scan(route, html);
    const txt = await fetchText(`${SITE}${route}index.txt`);
    if (txt !== null) scan(`${route}index.txt`, txt);
}
for (const extra of ["/llms.txt", "/_headers", "/robots.txt"]) {
    const body = await fetchText(`${SITE}${extra}`);
    if (body !== null) scan(extra, body);
}
console.log(`[estate] site: ${routes.length} routes crawled${siteMisses ? `, ${siteMisses} unfetchable` : ""}`);

// ── 2. Registered pins ──────────────────────────────────────────────
if (process.env.ESTATE_SKIP_PINS !== "1") {
    const record = JSON.parse(fs.readFileSync(RECORD, "utf8"));
    const client = createPublicClient({
        // 429 backoff: Infura throttles the chunked scan.
        transport: http(process.env.RPC_URL ?? SEPOLIA_PUBLIC_RPC_URL, {
            retryCount: 6,
            retryDelay: 1500,
        }),
    });
    const fromBlock = BigInt(record.deploymentBlock);
    const toBlock = await client.getBlockNumber();
    // The SDK's reader: chunks of DEFAULT_LOG_CHUNK_SIZE, asked again on
    // pruned history or a rate limit, and a log from any contract but the
    // one asked about refused.
    const collect = async (address, event, pick) => {
        const logs = await fetchLogsChunked(client, {
            address, fromBlock, toBlock, chunkSize: DEFAULT_LOG_CHUNK_SIZE, events: [event],
        });
        return logs.map(pick);
    };
    const sources = [
        // The list of keys: every kind's registrations in one stream.
        ["key", record.keyRegistry,
            eventItem(KEY_REGISTRY_ABI, "Registered"),
            (l) => l.args.contentURI],
        ["member", record.membersRegistry,
            eventItem(MEMBERS_REGISTRY_ABI, "MemberRegistered"),
            (l) => l.args.metadataURI],
        ["member-update", record.membersRegistry,
            eventItem(MEMBERS_REGISTRY_ABI, "MemberProfileUpdated"),
            (l) => l.args.metadataURI],
    ];
    let pinCount = 0;
    for (const [kind, address, event, pick] of sources) {
        // A record without this family's registry has none of its pins to
        // scan — never a log query without an address (that reads every
        // contract's logs).
        if (!address) { console.log(`[estate] ${kind} — no registry in the record, skipped`); continue; }
        const uris = (await collect(address, event, pick)).filter(Boolean);
        if (uris.length === 0 && kind === "key") {
            // publicnode's silent-empty failure mode: the list of keys can never be empty
            // on a seeded network — treat as an RPC fault, not a clean estate.
            console.error("[estate] zero Registered logs — suspect RPC (publicnode returns silent empties); set RPC_URL to the Infura endpoint");
            process.exit(2);
        }
        for (const uri of uris) {
            const named = parseIpfsUri(uri);
            // The CID and any path below it: the label, and the allow-list's key.
            const cid = named ? `${named.cid}${named.path}` : uri;
            const body =
                (await fetchUri(uri, GATEWAY)) ??
                (await fetchUri(uri, FALLBACK_GATEWAY));
            if (body === null) { flag(`${kind} ${cid}`, "unfetchable pin", uri); continue; }
            if (PIN_ALLOWLIST.has(cid)) {
                console.log(`[estate] ${kind} ${cid} — allowlisted (${PIN_ALLOWLIST.get(cid)})`);
                pinCount += 1;
                continue;
            }
            scan(`${kind} ${cid}`, body);
            pinCount += 1;
        }
    }
    console.log(`[estate] pins: ${pinCount} registered documents fetched and scanned`);
}

if (hits > 0) {
    console.log(`\n[estate] ${hits} hit(s) — the public estate carries residue or retired vocabulary.`);
    process.exit(1);
}
console.log("[estate] clean");
