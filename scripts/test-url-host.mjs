#!/usr/bin/env node
// The printable part of an RPC URL, as scripts/url-host.mjs gives it.
//
//   node --test scripts/test-url-host.mjs
//
// Cases: a key in the path, a key in the query, userinfo, a port, and a local
// URL each print as scheme and host (and port) alone, with no part of the
// secret; the shell entry point, fed the URL on standard input, prints the
// same; text that quotes a URL is cut the same way; an unreadable URL prints
// no part of its input.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { urlHost, withUrlHosts } from "./url-host.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SECRET = "s3cr3tK3y";

const CASES = [
    { name: "key in the path", url: `https://eth-sepolia.example.io/v2/${SECRET}`, want: "https://eth-sepolia.example.io" },
    { name: "key in the query", url: `https://rpc.example.io/?apikey=${SECRET}`, want: "https://rpc.example.io" },
    { name: "userinfo", url: `https://user:${SECRET}@rpc.example.io/path`, want: "https://rpc.example.io" },
    { name: "a port", url: `https://rpc.example.io:8443/v1/${SECRET}`, want: "https://rpc.example.io:8443" },
    { name: "a local URL", url: "http://127.0.0.1:8545", want: "http://127.0.0.1:8545" },
];

for (const c of CASES) {
    test(`urlHost: ${c.name}`, () => {
        const out = urlHost(c.url);
        assert.equal(out, c.want);
        assert.ok(!out.includes(SECRET));
        assert.ok(!out.includes("user"));
    });

    test(`the shell entry point: ${c.name}`, () => {
        const r = spawnSync("node", [path.join(HERE, "url-host.mjs")], { input: c.url, encoding: "utf8" });
        assert.equal(r.status, 0);
        assert.equal(r.stdout, `${c.want}\n`);
        assert.ok(!r.stdout.includes(SECRET));
    });
}

test("withUrlHosts cuts every URL a message quotes", () => {
    const out = withUrlHosts(`failed on https://rpc.example.io/v2/${SECRET} and http://h.example.io/?k=${SECRET}`);
    assert.equal(out, "failed on https://rpc.example.io and http://h.example.io");
    assert.ok(!out.includes(SECRET));
});

test("an unreadable URL prints none of its input", () => {
    const out = urlHost(`not a url ${SECRET}`);
    assert.ok(!out.includes(SECRET));
});

test("a script that fails prints its error with no key, and ends with status 1", () => {
    const program = `import { failed } from ${JSON.stringify(new URL("./url-host.mjs", import.meta.url).href)};
        Promise.reject(new Error("HTTP request failed. URL: https://rpc.example.io/v2/${SECRET}")).catch(failed("a-script"));`;
    const r = spawnSync(process.execPath, ["--input-type=module", "-e", program], { encoding: "utf8" });
    assert.equal(r.status, 1);
    assert.equal(r.stderr, "❌ a-script: HTTP request failed. URL: https://rpc.example.io\n");
});
