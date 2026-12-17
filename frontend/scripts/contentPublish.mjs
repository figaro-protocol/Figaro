/**
 * contentPublish — a script's publish of bytes, through the app's own
 * publishers (`lib/shared/contentPublishers.ts`) and the app's own check of
 * the address they report (`checkContentAddress`, which the app imports
 * from the SDK, `sdk/src/contentAddress.ts`), chosen the way a browser chooses its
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
 * files and leaves the TypeScript to Node's own type stripping. The target
 * and the publish themselves are `publishTargetFromEnv` and
 * `publishBytesWith` (`scripts/contentPublishTarget.ts`), a TypeScript file
 * a Node script and a Playwright helper both load: Playwright compiles a
 * test's imports to CommonJS, which a `.mjs` file cannot be.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as nodeModule from 'node:module';

const FRONTEND_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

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
            import('@figaro-protocol/sdk'),
        ]);
        return { publishers, checkContentAddress: address.checkContentAddress };
    })();
    return loaded;
}
