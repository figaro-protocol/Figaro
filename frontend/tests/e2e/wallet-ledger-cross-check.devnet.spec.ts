/**
 * wallet-ledger-cross-check.devnet.spec.ts — on `/data/explore`, one
 * wallet's ledger (locked, paid, received, refunded, still locked, per token
 * and side) and the line that compares the page's endpoint with a second one
 * the visitor names.
 *
 *   wallet    the wallet is found from the chain: the buyer of the newest
 *             `ProcessResolved` either order emitter logged. A chain with no
 *             resolved process fails the test, naming what is missing.
 *   ledger    the wallet view shows one row per token, and each side's
 *             figures equal the SDK's own fold (`walletLedger`,
 *             `@figaro-protocol/sdk/derive`) run in this test over the order
 *             emitters' events in the block range the page states it read.
 *   no second the line under the corpus says no second endpoint is named.
 *   second    the visitor names a second chain RPC on `/endpoints`: the same
 *             local node under another form of its address (`localhost`
 *             beside `127.0.0.1`). Back on the wallet view the line says both
 *             returned the same logs of the order emitters over the range,
 *             and the two addresses, read out of band, do return the same
 *             logs.
 *
 * Every expectation is read from the chain, never from the screen that
 * states it. The explorer is walletless: no key signs here.
 *
 * Requires Anvil + ./scripts/devup.sh (deploy + populate) + :3100, and at
 * least one resolved process on the chain (the suite's trading specs leave
 * several).
 */
import { test, expect } from '@playwright/test';
import { createPublicClient, getAddress, http, parseAbi, type Hex } from 'viem';
import {
    parseOrderCommittedLogs,
    parseOrderResolvedLogs,
    parseProcessResolvedLogs,
} from '@figaro-protocol/sdk';
import { projectResolutionGraph, walletLedger, type ReadScope } from '@figaro-protocol/sdk/derive';
import { LOCAL_ANVIL, localPublicClient, readLocalDeploymentConfig } from './devnet-helpers';
import { CORE_ABI } from '@/lib/core/contracts';
import { formatToken } from '@/lib/shared/utils';
import { truncateHex } from '@/lib/shared/formatHex';

const TOKEN_ABI = parseAbi([
    'function decimals() view returns (uint8)',
    'function symbol() view returns (string)',
]);

/** The other address form of a local node: `127.0.0.1` ⇄ `localhost`. */
function otherLocalForm(host: string): string {
    const [name, port] = host.split(':');
    const other = name === '127.0.0.1' ? 'localhost' : name === 'localhost' ? '127.0.0.1' : null;
    expect(other, `the page reads a local node (${host}), whose other address form names the same node`).toBeTruthy();
    return port ? `${other}:${port}` : other!;
}

test.describe('THE WALLET LEDGER AND A SECOND ENDPOINT — /data/explore against the chain (devnet)', () => {
    test.setTimeout(240_000);

    test('a wallet with resolved orders: its ledger equals the SDK\'s fold over the events, and a second endpoint agrees', async ({ page }) => {
        const config = readLocalDeploymentConfig();
        const emitters = [config.figaroCore, config.batchVerifier].filter((a): a is Hex => !!a);
        expect(emitters.length, 'the deployment names FigaroCore (run ./scripts/deploy-local.sh)').toBeGreaterThan(0);
        const chain = localPublicClient();

        // ── WALLET: the buyer of the newest resolved process ──
        const resolvedAll = await chain.getContractEvents({ address: emitters, abi: CORE_ABI, eventName: 'ProcessResolved', fromBlock: 0n });
        expect(resolvedAll.length, 'the chain holds a resolved process (run the trading specs first)').toBeGreaterThan(0);
        const wallet = getAddress(resolvedAll.at(-1)!.args.buyer as Hex);

        // ── LEDGER ──
        await page.goto(`/data/explore?view=wallet&wallet=${wallet}&e2e=devnet`, { waitUntil: 'domcontentloaded' });
        const readScope = page.getByTestId('corpus-line').getByTestId('read-scope');
        await expect(readScope, 'the page states where it read').toBeVisible({ timeout: 60_000 });
        const scopeText = (await readScope.textContent()) ?? '';
        const range = /Read through (\S+) on chain (\d+), blocks (\d+) to (\d+)/.exec(scopeText);
        expect(range, `the read scope names its endpoint, chain and range: ${scopeText}`).toBeTruthy();
        const [, pageHost, chainId, from, to] = range!;
        expect(Number(chainId)).toBe(LOCAL_ANVIL.id);
        const fromBlock = BigInt(from);
        const toBlock = BigInt(to);
        const head = await chain.getBlockNumber({ cacheTime: 0 });
        expect(toBlock, 'the page read no block past the head').toBeLessThanOrEqual(head);

        // The SDK's own fold, over the order emitters' events in that range.
        const read = (eventName: 'OrderCommitted' | 'OrderResolved' | 'ProcessResolved') =>
            chain.getContractEvents({ address: emitters, abi: CORE_ABI, eventName, fromBlock, toBlock });
        const [committed, resolved, processResolved] = await Promise.all([read('OrderCommitted'), read('OrderResolved'), read('ProcessResolved')]);
        type SdkLogs = Parameters<typeof parseOrderCommittedLogs>[0];
        const graph = projectResolutionGraph({
            orderCommitted: parseOrderCommittedLogs(committed as unknown as SdkLogs),
            orderResolved: parseOrderResolvedLogs(resolved as unknown as SdkLogs),
            processResolved: parseProcessResolvedLogs(processResolved as unknown as SdkLogs),
        });
        const scope: ReadScope = { chainId: LOCAL_ANVIL.id, endpoint: pageHost, fromBlock, toBlock, contracts: emitters };
        const ledger = walletLedger(graph, wallet, scope);
        expect(ledger.orders.some((o) => o.observedPayout !== null), 'the wallet holds a resolved order in the range the page read').toBe(true);

        // The token's own symbol and decimals, as the page reads them: an
        // unreadable token shows base units against its address.
        const amountText = async (token: Hex) => {
            try {
                const [decimals, symbol] = await Promise.all([
                    chain.readContract({ address: token, abi: TOKEN_ABI, functionName: 'decimals' }),
                    chain.readContract({ address: token, abi: TOKEN_ABI, functionName: 'symbol' }),
                ]);
                return (v: bigint) => `${formatToken(v, Number(decimals))} ${symbol}`;
            } catch {
                return (v: bigint) => `${v.toString()} (base units of ${truncateHex(token)})`;
            }
        };

        const panel = page.getByTestId('wallet-ledger');
        await expect(panel, 'the wallet view shows the ledger').toBeVisible({ timeout: 60_000 });
        await expect(panel.locator('[data-testid^="wallet-ledger-token-"]'), 'one row per token the wallet traded in')
            .toHaveCount(ledger.byToken.size);
        for (const [key, row] of ledger.byToken) {
            const fmt = await amountText(row.token as Hex);
            const sides = new Set(ledger.orders.filter((o) => o.token.toLowerCase() === key).map((o) => o.side));
            for (const side of ['buyer', 'seller'] as const) {
                await expect(page.getByTestId(`wallet-ledger-${side}-${key}`), `a ${side} line in ${key} exactly when the wallet holds that side`)
                    .toHaveCount(sides.has(side) ? 1 : 0);
            }
            for (const side of [...sides]) {
                const line = page.getByTestId(`wallet-ledger-${side}-${key}`);
                const t = row[side];
                const moved = side === 'buyer' ? `paid ${fmt(t.paid)}` : `received ${fmt(t.received)}`;
                await expect(line, `the ${side} side in ${key} equals the SDK's fold`).toHaveText(
                    `as ${side}: locked ${fmt(t.locked)} · ${moved} · refunded ${fmt(t.refunded)} · still locked ${fmt(t.stillLocked)}`,
                );
            }
        }
        await expect(page.getByTestId('wallet-ledger-mismatches'), 'the page lists a mismatch exactly when the fold finds one')
            .toHaveCount(ledger.payoutMismatches.length > 0 ? 1 : 0);

        // ── NO SECOND ENDPOINT ──
        const crossCheck = page.getByTestId('endpoint-cross-check');
        await expect(crossCheck, 'with none named, nothing is compared, and the line says so').toHaveAttribute('data-verdict', 'unnamed');

        // ── SECOND ENDPOINT, named on /endpoints ──
        const secondHost = otherLocalForm(pageHost);
        const secondUrl = `http://${secondHost}`;
        await page.goto('/endpoints?e2e=devnet', { waitUntil: 'domcontentloaded' });
        const field = page.getByTestId('endpoints-crossCheckRpcUrl');
        await field.waitFor({ state: 'visible', timeout: 30_000 });
        await field.fill(secondUrl);
        await page.getByTestId('endpoints-save').click();
        await expect(page.getByTestId('endpoints-saved'), 'the form confirms the save').toBeVisible();

        await page.goto(`/data/explore?view=wallet&wallet=${wallet}&e2e=devnet`, { waitUntil: 'domcontentloaded' });
        await expect(page.getByTestId('wallet-ledger'), 'the ledger renders again').toBeVisible({ timeout: 60_000 });
        const scopeAgain = /blocks (\d+) to (\d+)/.exec((await page.getByTestId('corpus-line').getByTestId('read-scope').textContent()) ?? '');
        expect(scopeAgain, 'the read scope names its range').toBeTruthy();
        const [, from2, to2] = scopeAgain!;
        await expect(crossCheck, 'the two endpoints returned the same logs').toHaveAttribute('data-verdict', 'agree', { timeout: 60_000 });
        await expect(crossCheck).toHaveText(
            `${secondHost} returned the same logs of the order emitters in blocks ${from2} to ${to2} as ${pageHost}.`,
        );

        // Out of band: the two addresses do return the same logs of each emitter over that range.
        const second = createPublicClient({ chain: LOCAL_ANVIL, transport: http(secondUrl) });
        for (const address of emitters) {
            const range2 = { address, fromBlock: BigInt(from2), toBlock: BigInt(to2) };
            const [a, b] = await Promise.all([chain.getLogs(range2), second.getLogs(range2)]);
            expect(b.map((l) => `${l.transactionHash}:${l.logIndex}`), `both endpoints return the same logs of ${address}`)
                .toEqual(a.map((l) => `${l.transactionHash}:${l.logIndex}`));
        }
    });
});
