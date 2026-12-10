/**
 * contentPublish — a script's publish of bytes, through the app's own
 * publishers (`lib/shared/contentPublishers.ts`) and the app's own check of
 * the address they report (`checkContentAddress`,
 * `lib/shared/contentAddress.ts`), chosen the way a browser chooses its
 * publish target (`activePublishTarget`, `lib/shared/ipfsService.ts`), with
 * the environment in place of the visitor's settings:
 *
 *   IPFS_PIN_SERVICE_JWT        the token of a pinning service; unset, the
 *                               bytes go to the node alone
 *   IPFS_PIN_SERVICE_API        that service's endpoint; required with the token
 *   IPFS_PIN_SERVICE_INTERFACE  the interface it speaks, by the role name it
 *                               is registered under (`pinServiceInterfaces`);
 *                               unset, the app's default interface
 *
 * The node is the caller's (`NEXT_PUBLIC_IPFS_API_URL`, a local Kubo on the
 * devnet). A service that takes uploads takes the bytes; a service that pins
 * an address pins the address the node reports, naming the node's own
 * addresses as providers, and the publish ends only once the service reads
 * the pin as pinned. No service, endpoint or path is written here.
 *
 * A Node script loads the app's TypeScript modules through
 * `loadAppPublishing`, which resolves the app's `@/` imports to its own
 * files and leaves the TypeScript to Node's own type stripping. A caller
 * that already compiles the app's modules (a Playwright helper) imports
 * them itself and passes them in.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as nodeModule from 'node:module';

const FRONTEND_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** How long one add may take from a script: seeding sends whole documents. */
const ADD_TIMEOUT_MS = 120_000;

let aliasRegistered = false;

/** Resolve `@/<path>` to the app's own file, as the app's tsconfig `paths` do. */
function registerAppAlias() {
    if (aliasRegistered) return;
    if (typeof nodeModule.registerHooks !== 'function') {
        throw new Error(`This Node (${process.version}) has no module.registerHooks, so a script cannot load the app's publishers; run it under Node 22.15 or later.`);
    }
    nodeModule.registerHooks({
        resolve(specifier, context, next) {
            if (specifier.startsWith('@/')) {
                const base = path.join(FRONTEND_ROOT, specifier.slice(2));
                for (const candidate of [base, `${base}.ts`, `${base}.tsx`, path.join(base, 'index.ts')]) {
                    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return next(pathToFileURL(candidate).href, context);
                }
            }
            return next(specifier, context);
        },
    });
    aliasRegistered = true;
}

let loaded = null;

/** The app's publishers and its address check, loaded once for a Node script. */
export function loadAppPublishing() {
    loaded ??= (async () => {
        registerAppAlias();
        const appModule = (file) => import(pathToFileURL(path.join(FRONTEND_ROOT, file)).href);
        const [publishers, address] = await Promise.all([
            appModule('lib/shared/contentPublishers.ts'),
            appModule('lib/shared/contentAddress.ts'),
        ]);
        return { publishers, checkContentAddress: address.checkContentAddress };
    })();
    return loaded;
}

/**
 * The publish target the environment names, over the node at `nodeApi`:
 * `{ publisher, pinner, service }`, where `service` is the endpoint and the
 * interface in use, or null for the node alone.
 *
 * @param {any} publishers the app's `contentPublishers` module
 * @param {string} nodeApi the node's HTTP API
 * @param {Record<string, string | undefined>} [env] the variables read
 */
export function publishTargetFromEnv(publishers, nodeApi, env = process.env) {
    const token = env.IPFS_PIN_SERVICE_JWT ?? '';
    const node = () => publishers.nodePublisher(nodeApi.replace(/\/$/, ''));
    if (!token) return { publisher: node(), pinner: null, service: null };
    const api = (env.IPFS_PIN_SERVICE_API ?? '').replace(/\/$/, '');
    if (!api) throw new Error('IPFS_PIN_SERVICE_JWT is set and IPFS_PIN_SERVICE_API is not: name the endpoint of the pinning service the token is for.');
    const name = env.IPFS_PIN_SERVICE_INTERFACE || publishers.DEFAULT_PIN_SERVICE_INTERFACE;
    const iface = publishers.pinServiceInterface(name);
    if (!iface) {
        const known = publishers.pinServiceInterfaces().map(([n]) => n).join(', ');
        throw new Error(`No publisher is registered for the pinning service interface "${name}" (registered: ${known}).`);
    }
    const access = { api, token };
    const service = { api, interface: name };
    return iface.takes === 'address'
        ? { publisher: node(), pinner: iface.pinner(access), service }
        : { publisher: iface.publisher(access), pinner: null, service };
}

/**
 * Publish `bytes` at `target`, check the address reported against the bytes,
 * and have an address-pinning service pin it. Returns the checked address.
 */
export async function publishBytesWith(target, checkContentAddress, bytes) {
    const answer = await target.publisher.add(new Blob([bytes]), ADD_TIMEOUT_MS);
    const where = target.service ? `the pinning service at ${target.service.api}` : 'the IPFS node';
    if (!answer.ok) throw new Error(`The publish to ${where} failed: ${answer.status} ${answer.statusText}${answer.detail ? ` — ${answer.detail}` : ''}`);
    if (!answer.cid) throw new Error(`The publish to ${where} returned no address.`);
    const check = checkContentAddress(answer.cid, bytes);
    if (check !== 'match') {
        const by = `${where[0].toUpperCase()}${where.slice(1)}`;
        throw new Error(check === 'mismatch'
            ? `${by} reported ${answer.cid}, which the content sent does not hash to; the publish is refused.`
            : `${by} reported ${answer.cid}, a form the app cannot check against the content; the publish is refused.`);
    }
    if (target.pinner) await target.pinner.pin(answer.cid, await target.publisher.origins());
    return answer.cid;
}
