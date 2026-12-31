/**
 * relayProcess.ts — the relay this repository builds (`prover/sequencer`),
 * started for a devnet spec against the devnet's batch verifier and stopped
 * after it.
 *
 * The relay starts with nothing and `REBUILD_FROM_CHAIN=1`, so it rebuilds
 * the state behind the verifier's root from the chain whatever other specs
 * settled. It proves with the prover its environment names (the devnet's
 * verifier accepts the mock prover). A spec that needs it fails when no
 * binary is built (`requireRelayBinary`), and never skips. Such a spec is in
 * the Playwright `devnet-relay` project, which only a run that builds the
 * binary selects.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, type Locator, type Page } from '@playwright/test';
import type { Hex } from 'viem';
import { privateKeyToAccount, type PrivateKeyAccount } from 'viem/accounts';
import { batchOrderCost } from '@figaro-protocol/sdk';
import { batchPayment, type SequencerClient } from '@figaro-protocol/sdk/agent';
import devnet from '../../../deployments/31337.expected.json';
import { grantAllowance, installAccountCode } from './allowanceWallet';
import { LOCAL_ANVIL, RPC_URL, readLocalDeploymentConfig } from './devnet-helpers';
import type { rootCommitment } from './devnet-steps';

export const SEQUENCER_BIN = path.resolve(__dirname, '../../../prover/target/release/sequencer');

/** Fails the spec when the release relay binary is not built, naming the
 *  binary and the command that builds it. */
export function requireRelayBinary(): void {
    if (!fs.existsSync(SEQUENCER_BIN)) {
        throw new Error(`the relay binary is not at ${SEQUENCER_BIN}: build it with \`cargo build --release --locked -p figaro-sequencer --bin sequencer\` in prover/`);
    }
}

export interface StartedRelay {
    url: string;
    stop: () => Promise<void>;
}

/** What a started program has printed, by line, and its exit code once it has stopped. */
export function watchProcess(child: ChildProcess): { code: number | null; lines: string[] } {
    const said = { code: null as number | null, lines: [] as string[] };
    const collect = (chunk: Buffer) => { said.lines.push(...chunk.toString().split('\n').filter(Boolean)); };
    child.stdout?.on('data', collect);
    child.stderr?.on('data', collect);
    child.on('exit', (code) => { said.code = code ?? -1; });
    return said;
}

/** The program `name` answers its `/status` at `url` within `timeoutMs`; when it stops first, or never answers, the error holds what it last printed. */
export async function waitForStatus(name: string, url: string, said: { code: number | null; lines: string[] }, timeoutMs: number): Promise<void> {
    const lastLines = () => said.lines.slice(-12).join('\n');
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        if (said.code !== null) {
            await new Promise((r) => setTimeout(r, 300));
            throw new Error(`${name} exited with code ${said.code} before serving /status:\n${lastLines()}`);
        }
        try {
            const res = await fetch(`${url}/status`, { signal: AbortSignal.timeout(1000) });
            if (res.ok) return;
        } catch { /* not up yet */ }
        await new Promise((r) => setTimeout(r, 300));
    }
    throw new Error(`${name} at ${url} did not serve /status within ${timeoutMs}ms:\n${lastLines()}`);
}

async function stopRelay(child: ChildProcess): Promise<void> {
    if (child.exitCode !== null) return;
    const gone = new Promise<void>((resolve) => child.once('exit', () => resolve()));
    child.kill('SIGTERM');
    await Promise.race([gone, new Promise<void>((r) => setTimeout(r, 5000))]);
    if (child.exitCode === null) child.kill('SIGKILL');
}

/** Start the relay on `port`, sending its batches from `signerKey`, and wait for its `/status`. The first start derives the guest fingerprint
 *  (minutes); later starts read it from the cache. `browserOrigins` are the
 *  page origins the relay lets submit from a browser
 *  (`BROWSER_SUBMIT_ORIGINS`): the app under test's origin, for a spec whose
 *  page sends to the relay; none for a spec that submits from Node.
 *
 *  `signerKey`'s account is the operator the orders pay: it is given the
 *  EIP-7702 code it lands a paid batch through, and pays the shares to the
 *  devnet's own DAO and founder, the ones the site checks.
 *
 *  The relay refuses to start unless the devnet's verifier pins the key of
 *  this binary's proof program: the devnet deploy pins the key the built
 *  relay reports (`sequencer --vkey`), so the relay must be built before the
 *  devnet is deployed, as the full devnet suite in CI does. */
export async function startRelay(opts: { port: number; signerKey: Hex; scratchPrefix: string; browserOrigins?: string[] }): Promise<StartedRelay> {
    const config = readLocalDeploymentConfig();
    const verifier = config.batchVerifier as Hex;
    if (!config.daoTreasury || !config.keyRegistry) throw new Error('the devnet names no DAO treasury or key registry (run ./scripts/deploy-local.sh)');
    await installAccountCode(privateKeyToAccount(opts.signerKey), LOCAL_ANVIL, RPC_URL);
    const url = `http://127.0.0.1:${opts.port}`;
    const scratch = fs.mkdtempSync(path.join(os.tmpdir(), opts.scratchPrefix));
    const child = spawn(SEQUENCER_BIN, [], {
        env: {
            ...process.env,
            RPC_URL,
            BATCH_VERIFIER_ADDRESS: verifier,
            // The batch path's EIP-712 verifyingContract is the verifier.
            FIGARO_CORE_ADDRESS: verifier,
            SEQUENCER_PRIVATE_KEY: opts.signerKey,
            DAO_ADDRESS: config.daoTreasury,
            FOUNDER_ADDRESS: devnet.wallets.founder,
            KEY_REGISTRY_ADDRESS: config.keyRegistry,
            STATE_PATH: path.join(scratch, 'state.json'),
            REBUILD_FROM_CHAIN: '1',
            LISTEN_ADDR: `127.0.0.1:${opts.port}`,
            BATCH_INTERVAL_SECS: '2',
            MAX_BATCH_OPS: '50',
            BROWSER_SUBMIT_ORIGINS: (opts.browserOrigins ?? []).join(','),
            RUST_LOG: 'figaro_sequencer=info,sequencer=info',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
    });
    const said = watchProcess(child);
    const stop = async () => {
        await stopRelay(child);
        fs.rmSync(scratch, { recursive: true, force: true });
    };
    try {
        await waitForStatus('the relay', url, said, 10 * 60_000);
    } catch (error) {
        await stop();
        const fingerprint = said.lines.some((l) => l.includes('guest fingerprint is not the one the verifier pins'));
        throw fingerprint
            ? new Error(`the devnet's verifier pins another proof program's key than the relay at ${SEQUENCER_BIN}: build the relay (cargo build --release -p figaro-sequencer), then deploy the devnet, which pins the key the built relay reports\n${(error as Error).message}`)
            : error;
    }
    return { url, stop };
}

/** Runs `body` against a relay started as `startRelay` starts it, and stops the relay after it, whatever `body` did. */
export async function withRelay<T>(opts: Parameters<typeof startRelay>[0], body: (relay: StartedRelay) => Promise<T>): Promise<T> {
    const relay = await startRelay(opts);
    try {
        return await body(relay);
    } finally {
        await relay.stop();
    }
}

/**
 * Both parties sign the order's commitment beside the page, the buyer grants
 * the relay's operator what the order costs, and the relay admits the commit
 * and lands the batch that carries it. Returns the relay's quote and the
 * payment sent with the order.
 */
export async function submitRelayCommit(
    client: SequencerClient, buyer: PrivateKeyAccount, seller: PrivateKeyAccount,
    { commitment, typedData, agreement }: Awaited<ReturnType<typeof rootCommitment>> & { agreement: Parameters<typeof batchPayment>[0] },
) {
    const settledBefore = (await client.status()).batches_settled;
    const buyerSig = await buyer.signTypedData(typedData);
    const sellerSig = await seller.signTypedData(typedData);
    // The buyer grants the relay's operator what this order costs.
    const quote = await client.quote();
    await installAccountCode(buyer, LOCAL_ANVIL, RPC_URL);
    const delegation = await grantAllowance(buyer, quote.operator, batchOrderCost(quote, true).allowance, LOCAL_ANVIL.id, Number(commitment.commitDeadline));
    const payment = batchPayment(agreement, delegation);
    const submitted = await client.submitCommit(commitment, buyerSig, sellerSig, payment);
    expect(typeof submitted.id, 'the relay admits the commit').toBe('number');
    await expect.poll(async () => (await client.status()).batches_settled, {
        timeout: 120_000, message: 'the relay lands the batch that carries the commit',
    }).toBeGreaterThanOrEqual(settledBefore + 1);
    return { quote, payment };
}

/** On the open checkout, the option that sends the order by the batch path. */
export const batchPathOption = (page: Page): Locator => page.getByTestId('checkout-path-option-batch');

/**
 * On the open checkout, the buyer picks the batch path once it is offered
 * (`offered` is that wait's message), and the checkout states that its orders
 * are signed for `verifier` (`signed`). `onOffered` reads the checkout between
 * the offer and the pick.
 */
export async function takeBatchPath(page: Page, verifier: Hex, { offered, signed, onOffered }: {
    offered: string;
    signed: string;
    onOffered?: () => Promise<void>;
}): Promise<void> {
    const option = batchPathOption(page);
    await expect(option, offered).toBeEnabled({ timeout: 60000 });
    await onOffered?.();
    await option.check();
    await expect(page.getByTestId('checkout-path-batch'), signed).toContainText(verifier, { ignoreCase: true });
}

/** The origin of the app under test, which a relay must let submit. */
export function appOriginOf(baseURL: string | undefined): string {
    expect(baseURL, 'the devnet project names the app\'s base URL').toBeTruthy();
    return new URL(baseURL!).origin;
}

/** The open order page reads a process a relay's batch resolved: completed, the payment sent, and no resolve offered. */
export async function expectBatchCompleted(page: Page): Promise<void> {
    await page.getByTestId('order-timeline-view').waitFor({ timeout: 60000 });
    await expect(page.getByTestId('order-status-pill'), 'the batched resolution reads as completed').toHaveText('Completed', { timeout: 60000 });
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Order completed');
    await expect(page.getByTestId('resolution-proceeds'), 'the resolution panel shows what the batch moved').toContainText('Payment sent', { timeout: 30000 });
    await expect(page.getByTestId('capability-execute-resolve-process'), 'a resolved process offers no resolve').toHaveCount(0);
}
