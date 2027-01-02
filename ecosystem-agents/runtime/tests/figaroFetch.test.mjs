/**
 * figaro-fetch run as an agent runs it, against a chain and a gateway on
 * loopback: what its data block names as the content's origin, and the block its
 * read of the registries starts at.
 */

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as http from "node:http";
import * as os from "node:os";
import * as path from "node:path";
import { MEMBERS_REGISTRY_ABI } from "@figaro-protocol/sdk";
import { SELLER_A } from "./analystFixture.mjs";
import { collect, listenLoopback, raw } from "./helpers.mjs";
import { keyedRpcStub } from "./rpcStub.mjs";

const MEMBERS = "0x000000000000000000000000000000000000eeee";
const PROFILE_CID = "bafkreigh2akiscaildcqabsyg3dfr6chu3fgpregiymsck7e7aqa4s52zy";

let dir;
let rpc;
let gateway;

before(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "figaro-fetch-"));
    rpc = await keyedRpcStub([
        raw(MEMBERS, MEMBERS_REGISTRY_ABI, "MemberRegistered", { member: SELLER_A, metadataURI: `ipfs://${PROFILE_CID}` }, 1, 0, 1),
    ]);
    gateway = await listenLoopback(http.createServer((_req, res) => res.end("profile bytes")));
});

after(async () => {
    await rpc.close();
    await gateway.close();
    fs.rmSync(dir, { recursive: true, force: true });
});

/** One run of the tool against the chain above, whose record starts at `deploymentBlock`. */
function figaroFetch(args, { deploymentBlock = 0, env = {} } = {}) {
    const record = path.join(dir, "deployment.json");
    fs.writeFileSync(record, JSON.stringify({ figaroCore: "0x000000000000000000000000000000000000c0de", membersRegistry: MEMBERS, deploymentBlock }));
    return collect(spawn(process.execPath, [path.join(import.meta.dirname, "..", "figaro-fetch.mjs"), ...args], {
        env: { PATH: process.env.PATH, RPC_URL: rpc.keyedUrl, DEPLOYMENT_RECORD: record, IPFS_GATEWAY_URL: gateway.origin, ...env },
    }));
}

test("a member's profile on IPFS is labelled by its CID, as every other content is", async () => {
    const run = await figaroFetch(["profile", SELLER_A]);
    assert.equal(run.status, 0, run.stderr);
    assert.match(run.stdout, new RegExp(`^⟦FIGARO-DATA [0-9a-f]{24} source=members-registry cid=${PROFILE_CID} `));
});

test("the registries are read from DEPLOYMENT_BLOCK, and an empty one leaves the record's own start", async () => {
    const earlier = await figaroFetch(["profile", SELLER_A], { deploymentBlock: 1, env: { DEPLOYMENT_BLOCK: "" } });
    assert.equal(earlier.status, 0, earlier.stderr);
    const absent = /is not live on the registry/;
    // The stub's chain ends at block 1, where the member registered.
    for (const start of [{ deploymentBlock: 2, env: { DEPLOYMENT_BLOCK: "" } }, { env: { DEPLOYMENT_BLOCK: "2" } }]) {
        assert.match((await figaroFetch(["profile", SELLER_A], start)).stderr, absent, JSON.stringify(start));
    }
});
