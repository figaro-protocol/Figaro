// A script's publish of bytes, through the publishers the site publishes
// through (sdk/src/contentPublishers.ts) and the one check of the address they
// report (`checkContentAddress`), with the environment in place of a visitor's
// settings. The seeding scripts (frontend/scripts/populate-*.mjs), the SDK's
// devnet proofs (sdk/scripts/devnet-seller.mjs) and the browser specs
// (frontend/tests/e2e/devnet-helpers.ts) publish through this file.
//
//   IPFS_PIN_SERVICE_JWT        the token of a pinning service; unset, the
//                               bytes go to the node alone
//   IPFS_PIN_SERVICE_API        that service's endpoint; required with the token
//   IPFS_PIN_SERVICE_INTERFACE  the interface it speaks, by the role name it
//                               is registered under (`pinServiceInterfaces`);
//                               unset, the default interface
//   IPFS_WARM_GATEWAY_URL       the public gateway a service's pin is fetched
//                               through once (default https://ipfs.io); empty,
//                               none
//
// The node is the caller's (`NEXT_PUBLIC_IPFS_API_URL`, a local Kubo on the
// devnet). A service that takes uploads takes the bytes; a service that pins
// an address pins the address the node reports, naming the node's own
// addresses as providers, and the publish ends only once the service reads
// the pin as pinned. No service, endpoint or path is written here.
//
// No `import.meta` here, so a Playwright helper can load it as well as Node.

import fs from "node:fs";
// The SDK by its build output: the workspace is not linked at the repo root.
import {
    DEFAULT_PIN_SERVICE_INTERFACE, checkContentAddress, nodePublisher, pinServiceInterface, pinServiceInterfaces,
} from "../sdk/dist/index.js";

/** How long one add may take from a script: seeding sends whole documents. */
const ADD_TIMEOUT_MS = 120_000;

/**
 * The publish target `env` names, over the node at `nodeApi`:
 * `{ publisher, pinner, service }`, where `service` is the endpoint and the
 * interface in use, or null for the node alone.
 * @param {string} nodeApi the node's HTTP API
 * @param {Record<string, string | undefined>} env the variables read
 */
export function publishTargetFromEnv(nodeApi, env = process.env) {
    const token = env.IPFS_PIN_SERVICE_JWT ?? "";
    const node = () => nodePublisher(nodeApi.replace(/\/$/, ""));
    if (!token) return { publisher: node(), pinner: null, service: null };
    const api = (env.IPFS_PIN_SERVICE_API ?? "").replace(/\/$/, "");
    if (!api) throw new Error("IPFS_PIN_SERVICE_JWT is set and IPFS_PIN_SERVICE_API is not: name the endpoint of the pinning service the token is for.");
    const name = env.IPFS_PIN_SERVICE_INTERFACE || DEFAULT_PIN_SERVICE_INTERFACE;
    const iface = pinServiceInterface(name);
    if (!iface) {
        const known = pinServiceInterfaces().map(([n]) => n).join(", ");
        throw new Error(`No publisher is registered for the pinning service interface "${name}" (registered: ${known}).`);
    }
    const access = { api, token };
    const service = { api, interface: name };
    return iface.takes === "address"
        ? { publisher: node(), pinner: iface.pinner(access), service }
        : { publisher: iface.publisher(access), pinner: null, service };
}

/**
 * Publish `bytes` at `target`, check the address reported against the bytes,
 * and have an address-pinning service pin it. Returns the checked address.
 * @param {ReturnType<typeof publishTargetFromEnv>} target
 * @param {Uint8Array<ArrayBuffer>} bytes
 * @returns {Promise<string>}
 */
export async function publishBytesWith(target, bytes) {
    const answer = await target.publisher.add(new Blob([bytes]), ADD_TIMEOUT_MS);
    const where = target.service ? `the pinning service at ${target.service.api}` : "the IPFS node";
    if (!answer.ok) throw new Error(`The publish to ${where} failed: ${answer.status} ${answer.statusText}${answer.detail ? ` — ${answer.detail}` : ""}`);
    if (!answer.cid) throw new Error(`The publish to ${where} returned no address.`);
    const check = checkContentAddress(answer.cid, bytes);
    if (check !== "match") {
        const by = `${where[0].toUpperCase()}${where.slice(1)}`;
        throw new Error(check === "mismatch"
            ? `${by} reported ${answer.cid}, which the content sent does not hash to; the publish is refused.`
            : `${by} reported ${answer.cid}, a form the app cannot check against the content; the publish is refused.`);
    }
    if (target.pinner) await target.pinner.pin(answer.cid, await target.publisher.origins());
    return answer.cid;
}

/** The pinning service the environment names (`IPFS_PIN_SERVICE_JWT` with
 *  `IPFS_PIN_SERVICE_API`), or null when it names none and the bytes go to
 *  the node alone. Public seeding pins under the DAO's own token, so seed
 *  specs outlive any one laptop; the devnet leaves it unset and pins to local
 *  Kubo. */
export function pinService() {
    if (!(process.env.IPFS_PIN_SERVICE_JWT ?? "")) return null;
    return { api: (process.env.IPFS_PIN_SERVICE_API ?? "").replace(/\/$/, "") };
}

/** Publish `bytes` at the target the environment names over the node at
 *  `apiUrl`; warm the gateway for content that sits at a service. Returns the
 *  checked address. */
async function pinBytes(apiUrl, bytes) {
    const target = publishTargetFromEnv(apiUrl);
    const cid = await publishBytesWith(target, bytes).catch((err) => {
        throw new Error(target.service ? err.message : `${err.message} (is Kubo running at ${apiUrl}?)`);
    });
    if (target.service) await warmGateway(cid);
    return cid;
}

/** Ask the public gateway for the CID once so it fetches + caches it now.
 *  Best-effort: a gateway timeout is logged, never fatal — the pin itself is
 *  already durable and any gateway serves it once the record propagates. */
async function warmGateway(cid) {
    const base = (process.env.IPFS_WARM_GATEWAY_URL ?? "https://ipfs.io").replace(/\/$/, "");
    if (!base) return;
    try {
        const res = await fetch(`${base}/ipfs/${cid}`, { signal: AbortSignal.timeout(90_000) });
        console.log(res.ok
            ? `  · warmed ${base}/ipfs/${cid}`
            : `  · warm ${cid} via ${base}: HTTP ${res.status} (gateway will fetch on first visit)`);
    } catch (err) {
        console.log(`  · warm ${cid} via ${base}: ${err?.name === "TimeoutError" ? "timed out" : err?.message} (gateway will fetch on first visit)`);
    }
}

/** Pin an already-serialized JSON string; return the ipfs:// URI. */
export async function pinJSON(apiUrl, json) {
    return `ipfs://${await pinBytes(apiUrl, new TextEncoder().encode(json))}`;
}

/** Pin a file's RAW BYTES (byte-exact — an affixed document's keccak and CID
 *  must reproduce wherever it pins). Returns the bare CID. */
export async function pinFile(apiUrl, filePath) {
    return pinBytes(apiUrl, new Uint8Array(fs.readFileSync(filePath)));
}
