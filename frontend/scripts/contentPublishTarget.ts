/**
 * contentPublishTarget — the publish target the environment names and the
 * checked publish of bytes at it, for a Node script
 * (`scripts/populate-clauses.mjs`, which loads the app's modules through
 * `loadAppPublishing`, `scripts/contentPublish.mjs`) and for a Playwright
 * helper (`tests/e2e/devnet-helpers.ts`, which compiles the app's modules
 * itself). The syntax is erasable, so Node loads the file by type stripping.
 * The variables read are listed in `scripts/contentPublish.mjs`.
 */

/** How long one add may take from a script: seeding sends whole documents. */
const ADD_TIMEOUT_MS = 120_000;

/**
 * The publish target the environment names, over the node at `nodeApi`:
 * `{ publisher, pinner, service }`, where `service` is the endpoint and the
 * interface in use, or null for the node alone.
 * `publishers` is the app's `contentPublishers` module, `nodeApi` the node's
 * HTTP API and `env` the variables read.
 */
export function publishTargetFromEnv(publishers: any, nodeApi: string, env: Record<string, string | undefined> = process.env) {
    const token = env.IPFS_PIN_SERVICE_JWT ?? '';
    const node = () => publishers.nodePublisher(nodeApi.replace(/\/$/, ''));
    if (!token) return { publisher: node(), pinner: null, service: null };
    const api = (env.IPFS_PIN_SERVICE_API ?? '').replace(/\/$/, '');
    if (!api) throw new Error('IPFS_PIN_SERVICE_JWT is set and IPFS_PIN_SERVICE_API is not: name the endpoint of the pinning service the token is for.');
    const name = env.IPFS_PIN_SERVICE_INTERFACE || publishers.DEFAULT_PIN_SERVICE_INTERFACE;
    const iface = publishers.pinServiceInterface(name);
    if (!iface) {
        const known = publishers.pinServiceInterfaces().map(([n]: [string, unknown]) => n).join(', ');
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
export async function publishBytesWith(target: any, checkContentAddress: (cid: string, bytes: Uint8Array) => string, bytes: Uint8Array<ArrayBuffer>): Promise<string> {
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
