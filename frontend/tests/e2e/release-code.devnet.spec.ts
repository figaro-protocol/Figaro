/**
 * release-code.devnet.spec.ts — `/contracts` on the devnet: the page reads
 * the code at each address of the deployment and compares it with a release
 * code file, with no wallet connected.
 *
 * Setup: the release code file is written by the repository's own script
 * (`scripts/emit-release-code.mjs`, its `releaseCode` export) over artifacts
 * the spec builds itself, with the deploy's settings (`--via-ir`) and the
 * AST (`--ast`), which names the immutables; the devnet deploy's own `out/`
 * carries none. The revision check runs with cleanliness aside, since a
 * working checkout is what the devnet deploys. A refusal fails the spec with
 * its reasons: a missing prerequisite fails, it never skips. The spec serves
 * the file itself and gives its URL to "Compare with another file".
 *
 * Asserted against facts read OUT OF BAND with the spec's own client, never
 * from the screen:
 *   - each contract row shows the keccak256 of the code `eth_getCode` returns
 *     with the file's ranges zeroed, as the spec computes it, and reads "same";
 *   - the batch verifier's programVKey line shows what `programVKey()` reads;
 *   - the usage counter's batchVerifier line shows what `batchVerifier()`
 *     reads, and FigaroCore's _cachedDomainSeparator line equals the
 *     separator recomputed from what `eip712Domain()` reads;
 *   - the three ERC-1967 locations read zero by `eth_getStorageAt`, and the row
 *     says so;
 *   - the deployment record names no swap quoter and the expected-values
 *     file states it absent, so no row of the page reads one.
 * Negative step: a file whose two FigaroCore hashes are altered by one byte makes
 * that row read "differs" and show both hashes.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, expect } from '@playwright/test';
import { domainSeparator, keccak256, parseAbi, type Address, type Hex } from 'viem';
import { UPGRADE_STORAGE_KEYS } from '@figaro-protocol/sdk';
import { localPublicClient, readLocalDeploymentConfig } from './devnet-helpers';
import { masked } from '../../../scripts/release-code-lib.mjs';
import expected31337 from '../../../deployments/31337.expected.json';

const repo = path.resolve(__dirname, '../../..');
const FILE_URL = '/release-under-test.json';

type ReleaseFile = {
    releaseCommit: string;
    contracts: Record<string, { name: string; maskedKeccak: Hex; executableKeccak: Hex; immutables: { name: string | null; ranges: { start: number; length: number }[] }[] }>;
};

/** Emits the release code file for a checkout that may hold uncommitted files. */
const EMIT = `
import { releaseCode } from "./scripts/emit-release-code.mjs";
import { checkReleaseRevision } from "./scripts/check-release-revision.mjs";
const [repo, release, artifactsDir] = process.argv.slice(1);
const r = releaseCode({ repo, release, artifactsDir,
    checkRevision: (a) => checkReleaseRevision({ ...a, requireClean: false }) });
process.stdout.write(JSON.stringify({ file: r.file ?? null, problems: r.problems ?? [] }));
`;

/** The release code file over the devnet deploy's artifacts. */
let emitted: ReleaseFile | undefined;
function emitReleaseFile(): ReleaseFile {
    if (emitted) return emitted;
    const head = execFileSync('git', ['-C', repo, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
    // The deploy's own artifacts carry no AST, so the spec builds the same
    // sources with the same settings and the AST, into a folder of its own.
    const built = fs.mkdtempSync(path.join(os.tmpdir(), 'release-code-'));
    execFileSync('forge', [
        'build', '--via-ir', '--ast', '--skip', 'test', '--skip', 'script',
        '--out', path.join(built, 'out'), '--cache-path', path.join(built, 'cache'),
    ], { cwd: repo, stdio: 'inherit' });
    // The two scripts read `import.meta`, which Playwright's loader does not
    // carry, so they run in a Node process of their own.
    const out = execFileSync('node', ['--input-type=module', '-e', EMIT, repo, head, path.join(built, 'out')], {
        cwd: repo, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024,
    });
    const r = JSON.parse(out) as { file: ReleaseFile | null; problems: string[] };
    if (!r.file) throw new Error(`the release code file could not be written: ${r.problems.join('; ')}`);
    emitted = r.file;
    return emitted;
}

const pub = localPublicClient();
const deployment = readLocalDeploymentConfig() as Record<string, Address | undefined>;

async function maskedKeccakAt(address: Address, entry: ReleaseFile['contracts'][string]): Promise<Hex> {
    const code = await pub.getCode({ address });
    if (!code) throw new Error(`no code at ${address}`);
    const refs = Object.fromEntries(entry.immutables.map((im, i) => [String(i), im.ranges]));
    return keccak256(`0x${masked(code, refs)}`);
}

async function openWith(page: import('@playwright/test').Page, file: ReleaseFile) {
    await page.route(`**${FILE_URL}`, (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(file) }));
    await page.goto('/contracts/', { waitUntil: 'domcontentloaded' });
    const form = page.getByTestId('contracts-compare-with');
    await form.getByRole('textbox').fill(FILE_URL);
    await form.getByRole('button', { name: 'Compare with another file' }).click();
    await expect(page.getByTestId('contracts-release-file')).toContainText(FILE_URL);
}

test.describe('/contracts (devnet)', () => {
    // The spec's own build of the contracts runs inside the first test.
    test.setTimeout(600_000);
    test('each row holds the code the chain returns to the release file, with no wallet', async ({ page }) => {
        const file = emitReleaseFile();
        await openWith(page, file);

        const unaddressed = Object.keys(file.contracts).filter((key) => !deployment[key]);
        expect(unaddressed, 'the devnet deployment record names every contract of the release').toEqual([]);
        for (const [key, entry] of Object.entries(file.contracts).filter(([key]) => deployment[key])) {
            const address = deployment[key]!;
            const row = page.getByTestId(`contracts-row-${key}`);
            const hash = await maskedKeccakAt(address, entry);
            await expect(row.getByTestId('contracts-row-match'), `${key}: the row shows the out-of-band hash`).toContainText(hash);
            await expect(row.getByTestId('contracts-row-result')).toHaveText('same');

            for (const location of ['eip1967-implementation', 'eip1967-admin', 'eip1967-beacon'] as const) {
                const word = await pub.request({ method: 'eth_getStorageAt', params: [address, UPGRADE_STORAGE_KEYS[location], 'latest'] });
                expect(BigInt(word ?? '0x1'), `${key}: ${location} reads zero out of band`).toBe(0n);
            }
            await expect(row.getByTestId('contracts-row-proxy')).toHaveText('Proxy storage locations: implementation, admin and beacon all read zero.');
        }

        const programVKey = await pub.readContract({
            address: deployment.batchVerifier!, abi: parseAbi(['function programVKey() view returns (bytes32)']), functionName: 'programVKey',
        });
        await expect(page.getByTestId('contracts-row-batchVerifier').getByTestId('contracts-constants')).toContainText(`programVKey (read from the code): ${programVKey}`);

        const counterVerifier = await pub.readContract({
            address: deployment.usageCounter!, abi: parseAbi(['function batchVerifier() view returns (address)']), functionName: 'batchVerifier',
        });
        await expect(page.getByTestId('contracts-row-usageCounter').getByTestId('contracts-constants')).toContainText(`batchVerifier (read from the code): ${counterVerifier}`);

        const [, name, version, chainId, verifyingContract] = await pub.readContract({
            address: deployment.figaroCore!,
            abi: parseAbi(['function eip712Domain() view returns (bytes1, string, string, uint256, address, bytes32, uint256[])']),
            functionName: 'eip712Domain',
        });
        const separator = domainSeparator({ domain: { name, version, chainId, verifyingContract } });
        await expect(page.getByTestId('contracts-row-figaroCore').getByTestId('contracts-constants')).toContainText(`_cachedDomainSeparator (read from the code): ${separator}`);

        // The record names no contract Figaro's deploy did not create, so the
        // page lists none of them outside the release.
        for (const key of ['permit2', 'swapRouter', 'swapQuoter', 'multisender']) {
            expect(Object.keys(deployment), `the devnet deployment record names no ${key}`).not.toContain(key);
            await expect(page.getByTestId(`contracts-outside-${key}`)).toHaveCount(0);
        }
        expect(Object.keys(expected31337), 'the devnet expectations file states no contract absent').not.toContain('fingerprintAbsent');
    });

    test('a file whose hashes differ by one byte reads "differs" and shows both hashes', async ({ page }) => {
        const file = emitReleaseFile();
        const core = file.contracts.figaroCore;
        // Both hashes of the file are altered: with only the first, the row would
        // hold the code without its metadata tail to the file and say so.
        const alter = (h: Hex) => `0x${h.slice(2, 64)}${h.slice(64) === '00' ? '01' : '00'}` as Hex;
        const altered = alter(core.maskedKeccak);
        const bad: ReleaseFile = {
            ...file,
            contracts: { ...file.contracts, figaroCore: { ...core, maskedKeccak: altered, executableKeccak: alter(core.executableKeccak) } },
        };
        await openWith(page, bad);

        const hash = await maskedKeccakAt(deployment.figaroCore!, core);
        const row = page.getByTestId('contracts-row-figaroCore');
        await expect(row.getByTestId('contracts-row-differs')).toContainText(hash);
        await expect(row.getByTestId('contracts-row-differs')).toContainText(altered);
        await expect(row.getByTestId('contracts-row-result')).toHaveText('differs');
    });
});
