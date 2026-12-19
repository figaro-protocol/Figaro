#!/usr/bin/env node
// Finds what the teams whose cryptography Figaro uses have published lately
// (docs/CRYPTOGRAPHY.md), and writes one alert listing what no issue has
// listed before. Run daily by .github/workflows/cryptography-watch.yml.
//
//   node scripts/watch-cryptography.mjs --out <alerts.json> [--seen <issues.json>] [--days 30]
//
// It reads:
//   - every post of the Ethereum Foundation's blog. None is filtered out by
//     its words: there are a few a month, and a filter would miss the one
//     that names a curve nobody thought to list;
//   - every release and every published security advisory of REPOS.
//
// It judges nothing: a person or an agent reads each item against
// docs/CRYPTOGRAPHY.md. https://pq.ethereum.org has no feed and is not read.
//
// --seen is `gh issue list --json body` over the issues raised before, open
// and closed. An item whose address is in one of them is not listed again, so
// a day the run fails is caught up by the next. A source that cannot be read,
// or a feed with no post in it, fails the run.

import fs from "node:fs";
import { parseArgs } from "node:util";
import { isProgram } from "./run-as-program.mjs";

const BLOG = "https://blog.ethereum.org/feed.xml";

/** The repositories whose releases and advisories are read. */
export const REPOS = [
    "succinctlabs/sp1",
    "succinctlabs/sp1-contracts",
    "OpenZeppelin/openzeppelin-contracts",
    "paulmillr/noble-curves",
    "paulmillr/noble-hashes",
    "paulmillr/noble-post-quantum",
];

const field = (xml, tag) =>
    new RegExp(`<${tag}>\\s*(?:<!\\[CDATA\\[)?([\\s\\S]*?)(?:\\]\\]>)?\\s*</${tag}>`).exec(xml)?.[1].trim();

/** The posts of an RSS feed, as items. Throws when it holds none. */
export function feedItems(xml) {
    const posts = [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)].map(([, item]) => ({
        from: "Ethereum Foundation blog",
        title: field(item, "title"),
        url: field(item, "link"),
        date: new Date(field(item, "pubDate")),
    }));
    if (posts.length === 0) throw new Error(`${BLOG} holds no post: its format may have changed`);
    for (const p of posts) {
        if (!p.title || !p.url || Number.isNaN(p.date.getTime())) throw new Error(`${BLOG} holds a post that cannot be read`);
    }
    return posts;
}

/** The items dated on or after `since` whose address no earlier issue holds. */
export function unseen(items, since, seenBodies) {
    const seen = new Set(seenBodies.flatMap((body) => body.match(/https:\/\/[^\s<>)]+/g) ?? []));
    return items.filter((item) => item.date >= since && !seen.has(item.url)).sort((a, b) => b.date - a.date);
}

// A title is another team's text. Without these characters it can neither
// mention an account nor carry markup into the issue.
const plain = (text) => text.replace(/[@<>[\]`*_|#\\]/g, " ").replace(/\s+/g, " ").trim();

/** The alerts file's content: one alert for the run, or none. */
export function alertsFor(items, today) {
    if (items.length === 0) return [];
    const lines = items.map((i) => `- ${i.date.toISOString().slice(0, 10)}, ${plain(i.from)}: ${plain(i.title)}\n  <${i.url}>`);
    const count = items.length === 1 ? "1 item" : `${items.length} items`;
    return [{
        severity: "notice",
        key: "cryptography",
        title: `Cryptography: ${count} to read, ${today.toISOString().slice(0, 10)}`,
        body: "Published by the teams whose cryptography Figaro uses. Read each against `docs/CRYPTOGRAPHY.md`: "
            + "does it weaken something a row lists, or change what is done then? If so, correct the page. Then close this issue.\n\n"
            + lines.join("\n"),
    }];
}

async function read(url, headers) {
    const res = await fetch(url, { headers, signal: AbortSignal.timeout(60_000) });
    if (!res.ok) throw new Error(`GET ${url} answered ${res.status}`);
    return res;
}

async function repoItems(repo) {
    const headers = { Accept: "application/vnd.github+json" };
    if (process.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
    const api = `https://api.github.com/repos/${repo}`;
    const releases = await (await read(`${api}/releases?per_page=100`, headers)).json();
    const advisories = await (await read(`${api}/security-advisories?state=published&sort=published&direction=desc&per_page=100`, headers)).json();
    return [
        ...releases.map((r) => ({ from: `${repo} release`, title: r.name || r.tag_name, url: r.html_url, date: new Date(r.published_at) })),
        ...advisories.map((a) => ({ from: `${repo} security advisory (${a.severity})`, title: a.summary, url: a.html_url, date: new Date(a.published_at) })),
    ];
}

async function main() {
    const { values } = parseArgs({
        options: { out: { type: "string" }, seen: { type: "string" }, days: { type: "string", default: "30" } },
    });
    const days = Number(values.days);
    if (!values.out || !(days > 0)) throw new Error("--out <file> is needed, and --days is a number above zero");
    const seenBodies = values.seen ? JSON.parse(fs.readFileSync(values.seen, "utf8")).map((issue) => issue.body) : [];
    const now = new Date();
    const items = [feedItems(await (await read(BLOG)).text()), ...(await Promise.all(REPOS.map(repoItems)))].flat();
    const fresh = unseen(items, new Date(now.getTime() - days * 86_400_000), seenBodies);
    fs.writeFileSync(values.out, JSON.stringify(alertsFor(fresh, now), null, 2));
    console.log(`${items.length} items read, ${fresh.length} of the last ${days} days not listed before`);
    for (const i of fresh) console.log(`  ${i.date.toISOString().slice(0, 10)} ${i.from}: ${i.title}`);
}

if (isProgram(import.meta.url)) {
    main().catch((err) => {
        console.error(`watch-cryptography: ${err.message}`);
        process.exit(1);
    });
}
