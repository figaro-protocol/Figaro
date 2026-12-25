/**
 * process-statements-cross-check.devnet.spec.ts — the financial statements of
 * one resolved process on `/audit/view`, against the SDK's projection.
 *
 *   process    found from the chain: the newest `ProcessResolved` either
 *              order emitter logged. A chain with no resolved process fails
 *              the test, naming what is missing.
 *   statements the page shows one statement per seller and one consolidated
 *              statement, in the order the SDK's `projectAllFinancialStatements`
 *              (`@figaro-protocol/sdk/derive`) returns them, run in this test
 *              over the process's orders, folded by the SDK's `Topology` from
 *              the emitters' events read out of band, each order with the
 *              order fee its commit transaction paid. For each statement the
 *              header, the balance sheet and the income statement of every
 *              token, the legend's labels, and every leg of the cash-flow log
 *              equal that projection,
 *              as the page formats them (`statementsDocument`,
 *              `frontend/lib/data/audit/documentProjection.ts`): every amount
 *              in the token's smallest unit, by `bigint.toString()`.
 *
 * Every expectation is read from the chain, never from the screen that
 * states it. The audit page is read with no wallet: no key signs here.
 *
 * Requires Anvil + ./scripts/devup.sh (deploy + populate) + :3100, and at
 * least one resolved process on the chain (the suite's trading specs leave
 * several).
 */
import { test, expect, type Locator } from '@playwright/test';
import { parseEventLogs, type Hex } from 'viem';
import { batchOrderFeesPaidIn, hexEqual, orderFeePaidIn, Topology, type OrderFeePaid } from '@figaro-protocol/sdk';
import { projectAllFinancialStatements, type FinancialStatements } from '@figaro-protocol/sdk/derive';
import { CORE_ABI } from '@/lib/core/contracts';
import { localPublicClient, orderEmitters, readLocalDeploymentConfig, readOrderEvents } from './devnet-helpers';

/**
 * The order fee each order's commit paid, by order hash, read from the
 * transaction that committed it: the bundle's calldata on the direct path,
 * the landing transaction's on the batch path. An order whose commit carried
 * no fee has no entry.
 */
async function orderFeesOnChain(processId: Hex, toBlock: bigint): Promise<Map<string, OrderFeePaid>> {
    const client = localPublicClient();
    const verifier = readLocalDeploymentConfig().batchVerifier;
    const committed = (await client.getContractEvents({ address: orderEmitters(), abi: CORE_ABI, eventName: 'OrderCommitted', fromBlock: 0n, toBlock }))
        .filter((log) => hexEqual(log.args.processId ?? '0x', processId));
    const fees = new Map<string, OrderFeePaid>();
    for (const log of committed) {
        const orderHash = log.args.orderHash as Hex;
        const tx = await client.getTransaction({ hash: log.transactionHash });
        let paid: OrderFeePaid | { unread: string } | null;
        if (verifier && hexEqual(log.address, verifier)) {
            const receipt = await client.getTransactionReceipt({ hash: log.transactionHash });
            const commits = parseEventLogs({ abi: CORE_ABI, eventName: 'OrderCommitted', logs: receipt.logs })
                .filter((l) => hexEqual(l.address, verifier))
                .map((l) => l.args);
            const landed = batchOrderFeesPaidIn(tx, verifier, commits as never);
            paid = landed && 'fees' in landed ? landed.fees[commits.findIndex((c) => hexEqual(c.orderHash, orderHash))] : landed;
        } else {
            paid = orderFeePaidIn(tx);
        }
        expect(paid && 'unread' in paid ? paid.unread : null, `the fee of order ${orderHash} is read from its commit transaction`).toBeNull();
        if (paid && !('unread' in paid)) fees.set(orderHash.toLowerCase(), paid);
    }
    return fees;
}

/** The words the page heads each scope with (`STATEMENT_TITLE`, `statementSubject`). */
function expectedHeader(s: FinancialStatements): { scope: string; label: string; value: string } {
    if (s.scope.kind === 'process') return { scope: 'process (consolidated)', label: 'Process', value: s.scope.processId };
    if (s.scope.kind === 'seller') return { scope: 'seller', label: 'Seller', value: s.scope.seller };
    return { scope: 'wallet', label: 'Wallet', value: s.scope.wallet };
}

/** The part of a statement headed exactly `label`. */
function partHeaded(statement: Locator, label: string): Locator {
    return statement.locator(':scope > div').filter({ has: statement.page().getByRole('heading', { name: label, exact: true }) });
}

test.describe('THE FINANCIAL STATEMENTS OF A RESOLVED PROCESS — /audit/view against the chain (devnet)', () => {
    test.setTimeout(240_000);

    test('each figure of every statement equals the SDK\'s projection over the chain\'s events', async ({ page }) => {
        const emitters = orderEmitters();
        const toBlock = await localPublicClient().getBlockNumber({ cacheTime: 0 });

        // ── PROCESS: the newest resolved one ──
        const resolvedAll = (await readOrderEvents({ toBlock }, emitters)).processResolved;
        expect(resolvedAll.length, 'the chain holds a resolved process (run the trading specs first)').toBeGreaterThan(0);
        const processId = resolvedAll.at(-1)!.processId;

        // ── THE SDK's PROJECTION, over each emitter's own events ──
        const topology = new Topology();
        for (const emitter of emitters) {
            topology.applyEvents(await readOrderEvents({ toBlock }, [emitter]));
        }
        const process = topology.getProcess(processId);
        expect(process, `the emitters' events hold the orders of process ${processId}`).toBeTruthy();
        const fees = await orderFeesOnChain(processId, toBlock);
        const orders = [...process!.orders.values()].map((o) => {
            const paid = fees.get(o.orderHash.toLowerCase());
            return paid ? { ...o, orderFee: { payer: paid.payer, amount: paid.fee } } : o;
        });
        expect(orders.length, 'the resolved process has at least one order').toBeGreaterThan(0);
        const expected = projectAllFinancialStatements(orders, processId);

        // ── THE PAGE, with no wallet ──
        await page.goto(`/audit/view?process=${processId}&e2e=devnet`, { waitUntil: 'domcontentloaded' });
        await expect(page.getByTestId('financials-view'), 'the audit page shows the statements').toBeVisible({ timeout: 60_000 });
        await expect(page.getByTestId('financials-process-id')).toHaveText(processId);
        const statements = page.locator('section[data-testid^="document-financial-statements-"]');
        await expect(statements, 'one statement per seller, and one consolidated').toHaveCount(expected.length, { timeout: 60_000 });

        for (const [i, s] of expected.entries()) {
            const statement = statements.nth(i);
            const header = expectedHeader(s);
            await expect(statement, `statement ${i} is of the ${s.scope.kind} scope`).toHaveAttribute('data-testid', `document-financial-statements-${s.scope.kind}`);
            const rows = statement.locator(':scope > header dl > div');
            await expect(rows).toHaveCount(2);
            await expect(rows.nth(0).locator('dt')).toHaveText('Scope');
            await expect(rows.nth(0).locator('dd')).toHaveText(header.scope);
            await expect(rows.nth(1).locator('dt')).toHaveText(header.label);
            await expect(rows.nth(1).locator('dd')).toHaveText(header.value);

            // Per token: a balance sheet, and an income statement where the
            // scope has one. Then the order fees, in the native token, where
            // the scope paid one. No other part.
            const labels: string[] = [];
            const parts: Array<[string, { key: string; value: bigint }[]]> = [];
            for (const t of s.byToken) {
                parts.push([`Balance sheet · ${t.token}`, t.balanceSheet]);
                if (t.incomeStatement.length > 0) parts.push([`Income statement · ${t.token}`, t.incomeStatement]);
            }
            if (s.native.length > 0) parts.push(['Income statement · ETH', s.native]);
            for (const [label, entries] of parts) {
                labels.push(label);
                const part = partHeaded(statement, label);
                await expect(part, `the ${s.scope.kind} statement shows "${label}"`).toHaveCount(1);
                const shown = part.getByTestId('document-entry');
                await expect(shown).toHaveCount(entries.length);
                for (const [j, e] of entries.entries()) {
                    const spans = shown.nth(j).locator(':scope > div > span');
                    await expect(spans.nth(0)).toHaveText(e.key);
                    await expect(spans.nth(1), `${label}, ${e.key}`).toHaveText(e.value.toString());
                }
            }
            // The legend follows the parts, and names exactly the labels emitted.
            const legend = statement.getByTestId(`document-legend-financial-statements-${s.scope.kind}`);
            await expect(legend, 'a legend exactly when the projection emits one').toHaveCount(s.legend.length > 0 ? 1 : 0);
            await expect(legend.locator('dt')).toHaveText(s.legend.map((l) => l.key));
            if (s.legend.length > 0) labels.push('Legend');
            await expect(statement.locator(':scope > div > h4'), 'the parts shown are exactly those of the projection').toHaveText(labels);

            // The cash-flow log: one line per leg, in the projection's order.
            const table = statement.getByTestId(`document-lines-financial-statements-${s.scope.kind}`);
            await expect(table, 'a cash-flow log exactly when the projection has a leg').toHaveCount(s.cashFlow.length > 0 ? 1 : 0);
            await expect(table.locator('thead th')).toHaveText(s.cashFlow.length > 0 ? ['kind', 'order', 'party', 'amount', 'backed by'] : []);
            const lines = table.getByTestId('document-line');
            await expect(lines).toHaveCount(s.cashFlow.length);
            for (const [j, c] of s.cashFlow.entries()) {
                const cells = lines.nth(j).locator('td');
                await expect(cells.nth(0)).toHaveText(c.kind);
                await expect(cells.nth(1)).toHaveText(c.orderHash);
                await expect(cells.nth(2)).toHaveText(c.party);
                await expect(cells.nth(3), `leg ${j} of the ${s.scope.kind} statement`).toHaveText(c.amount.toString());
            }
        }
    });
});
