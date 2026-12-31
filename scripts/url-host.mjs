#!/usr/bin/env node
// The printable part of a URL: its scheme and host, never its path, query or
// credentials. A keyed RPC URL carries its key in the path or the query, and
// the deploy and seeding logs are kept, so these scripts print a URL only
// through this function. A URL meant for readers, such as the keyless
// PUBLIC_RPC_URL a deployment record carries, may be printed whole.
//
//   urlHost("https://eth-sepolia.example.io/v2/KEY")  → "https://eth-sepolia.example.io"
//   withUrlHosts(text)  → text with every URL in it cut to its scheme and host
//   main().catch(failed("name"))  → the error so cut, and exit status 1
//   errorText(thrown)   → a thrown value as text, for a script that goes on
//
// From a shell script, the URL goes in on standard input, never on the command
// line, and the scheme and host come out on standard output:
//
//   printf '%s' "$RPC_URL" | node scripts/url-host.mjs

import fs from "node:fs";
import { isProgram } from "./run-as-program.mjs";

/** The scheme and host of `url` (the port kept, the user and password left
 *  out), or "(an unreadable URL)" when it does not parse. */
export function urlHost(url) {
    try {
        const u = new URL(String(url).trim());
        return `${u.protocol}//${u.host}`;
    } catch {
        return "(an unreadable URL)";
    }
}

/** `text` with every URL in it cut to its scheme and host (`urlHost`), for an
 *  error message that may quote the endpoint it failed on. */
export function withUrlHosts(text) {
    return String(text).replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s"'<>()]+/gi, (u) => urlHost(u));
}

/** What was thrown, as text: an error's message, or the value itself. */
export const errorText = (thrown) => (thrown instanceof Error ? thrown.message : String(thrown));

/** The end of a script that failed: the error on standard error under the
 *  script's name, every URL in it cut to its scheme and host, and exit
 *  status 1. For `main().catch(failed("name"))`: an RPC error quotes the
 *  endpoint, whose path or query can carry a key. */
export function failed(name) {
    return (error) => {
        console.error(`❌ ${name}: ${withUrlHosts(errorText(error))}`);
        process.exit(1);
    };
}

if (isProgram(import.meta.url)) {
    process.stdout.write(`${urlHost(fs.readFileSync(0, "utf8"))}\n`);
}
