/**
 * Shared by the public-rehearsal specs (`live-order.sepolia.spec.ts` — the
 * smoke; `swap-funded-order.sepolia.spec.ts` — the on-ramp): the two smoke
 * wallets and the persistent browser profile they drive. On Sepolia the keys
 * come from the maintainer's env (funded testnet-only keys); on the devnet
 * they are generated ONCE and persisted, so re-runs meet the same seller a
 * returning member would — and the on-ramp spec meets the seller the smoke
 * registered.
 */
import fs from 'fs';
import path from 'path';
import { chromium, expect, type BrowserContext, type Page, type TestInfo } from '@playwright/test';
import { formatUnits, parseUnits, type Hex } from 'viem';
import { generatePrivateKey, privateKeyToAccount, type PrivateKeyAccount } from 'viem/accounts';
import { E2E_CHAIN, LOCAL_ANVIL, RPC_URL, localPublicClient, setChainBalance, waitForConnected, deployed } from './devnet-helpers';
import { confirmPreview, nextCommitted, tokenBalance, tokenDecimals, tokenSymbol } from './devnet-steps';
import { attachLocalSigner } from './local-signer';
import { gotoAsWallet, wireWallet } from './devnet-multi-test';

const PROFILES_DIR = path.resolve(__dirname, '../../.smoke-profiles');
const DEVNET_KEYS_PATH = path.join(PROFILES_DIR, 'live-order-devnet-keys.json');
/** One whole unit of the denomination — the smoke's catalog price. */
export const ITEM_PRICE = '1';
/** How long a spec that trades through the smoke wallets may run: a public chain's confirmations take minutes. */
export const SMOKE_TRADE_TIMEOUT = E2E_CHAIN === 'sepolia' ? 1_500_000 : 420_000;

export function smokeKeys(): { seller: Hex; buyer: Hex } {
    if (E2E_CHAIN === 'sepolia') {
        const seller = process.env.SMOKE_SELLER_KEY as Hex | undefined;
        const buyer = process.env.SMOKE_BUYER_KEY as Hex | undefined;
        if (!seller || !buyer) throw new Error('E2E_CHAIN=sepolia needs SMOKE_SELLER_KEY and SMOKE_BUYER_KEY (funded testnet-only keys)');
        return { seller, buyer };
    }
    if (fs.existsSync(DEVNET_KEYS_PATH)) return JSON.parse(fs.readFileSync(DEVNET_KEYS_PATH, 'utf8'));
    const keys = { seller: generatePrivateKey(), buyer: generatePrivateKey() };
    fs.mkdirSync(PROFILES_DIR, { recursive: true });
    fs.writeFileSync(DEVNET_KEYS_PATH, `${JSON.stringify(keys, null, 4)}\n`);
    return keys;
}

/** The persistent Chromium profile for a smoke seller — ONE XMTP installation
 *  per browser+origin, reused across runs (the inbox cap). */
export function smokeProfileDir(sellerAddress: Hex): string {
    return path.join(PROFILES_DIR, `live-order-${E2E_CHAIN}-${sellerAddress.slice(2, 10).toLowerCase()}`);
}

/** The two smoke wallets as accounts, with their keys. */
export function smokeParties(): { keys: { seller: Hex; buyer: Hex }; seller: PrivateKeyAccount; buyer: PrivateKeyAccount } {
    const keys = smokeKeys();
    return { keys, seller: privateKeyToAccount(keys.seller), buyer: privateKeyToAccount(keys.buyer) };
}

/** The token the deployment trades in, with the decimals and the symbol its contract states. */
export async function smokeDenomination(): Promise<{ address: Hex; decimals: number; symbol: string }> {
    const { tokenAddress: address } = deployed('tokenAddress');
    const [decimals, symbol] = await Promise.all([tokenDecimals(address), tokenSymbol(address)]);
    return { address, decimals, symbol };
}

/** The devnet funds both smoke wallets' gas itself; Sepolia's wallets are the maintainer's, and the preflight names their gaps. */
export async function selfFundSmokeGas(seller: Hex, buyer: Hex): Promise<void> {
    if (E2E_CHAIN !== 'devnet') return;
    await setChainBalance(seller, parseUnits('1', 18));
    await setChainBalance(buyer, parseUnits('1', 18));
}

/** What one smoke wallet must hold before a run spends anything: `needs` of `token`, or of ETH where no token is named. */
export interface SmokeNeed {
    party: 'seller' | 'buyer';
    who: Hex;
    needs: bigint;
    token?: { address: Hex; decimals: number; symbol: string };
    /** What the amount is for, where the gap's line says it. */
    purpose?: string;
}

/** Each smoke wallet holds what the run needs of it, read from the chain; a gap fails under `heading`, each named with what the wallet has. */
export async function expectSmokeWalletsFunded(heading: string, needs: readonly SmokeNeed[]): Promise<void> {
    const gaps: string[] = [];
    for (const { party, who, needs: amount, token, purpose } of needs) {
        const has = token ? await tokenBalance(token.address, who) : await localPublicClient().getBalance({ address: who });
        const decimals = token?.decimals ?? 18;
        if (has < amount) gaps.push(`${party} ${who}: needs ${formatUnits(amount, decimals)} ${token?.symbol ?? 'ETH'}${purpose ? ` ${purpose}` : ''} (has ${formatUnits(has, decimals)})`);
    }
    expect(gaps, `${heading}:\n${gaps.join('\n')}`).toEqual([]);
}

/**
 * The smoke seller's persistent browser, open on the site's home: the
 * injected wallet and the local-key signer bridge for both parties, starting
 * as `startAs`. `switchTo` opens a page as a wallet and waits until it is
 * connected; the switch rides an init script (`gotoAsWallet`), so it survives
 * every navigation, where a switch made after the load is undone by the next.
 * The caller closes `ctx`.
 */
export async function openSmokeContext(testInfo: TestInfo, parties: { seller: PrivateKeyAccount; buyer: PrivateKeyAccount }, startAs: Hex): Promise<{
    ctx: BrowserContext;
    page: Page;
    switchTo: (address: Hex, url: string) => Promise<void>;
}> {
    const baseURL = testInfo.project.use.baseURL as string;
    const ctx = await chromium.launchPersistentContext(smokeProfileDir(parties.seller.address), { baseURL, args: ['--disk-cache-size=1'] });
    try {
        await attachLocalSigner(ctx, { accounts: [parties.seller, parties.buyer], chain: LOCAL_ANVIL, rpcUrl: RPC_URL, defaultAccount: startAs });
        const page = ctx.pages()[0] ?? await ctx.newPage();
        await wireWallet(page);
        await page.goto('/', { waitUntil: 'domcontentloaded' });
        const switchTo = async (address: Hex, url: string) => {
            await gotoAsWallet(page, address, url);
            await waitForConnected(page);
        };
        return { ctx, page, switchTo };
    } catch (error) {
        await ctx.close();
        throw error;
    }
}

/**
 * The smoke seller accepts the order waiting on it, on its orders page, and
 * confirms the agreement preview; then the chain gains the order:
 * `queryCommitted` (the spec's own read of `OrderCommitted`) holds one event
 * more than `before`. Returns it. The waits are a public chain's;
 * `cardPatience` is how long the order may take to reach the seller's page.
 */
export async function smokeSellerAccepts<E>(
    page: Page, switchTo: (address: Hex, url: string) => Promise<void>, seller: Hex,
    queryCommitted: () => Promise<readonly E[]>, before: number, cardPatience: number,
): Promise<E> {
    await switchTo(seller, '/orders?e2e=devnet');
    await page.getByTestId('orders-list').waitFor({ timeout: 60_000 });
    await page.getByTestId('order-your-turn-card').first().waitFor({ state: 'visible', timeout: cardPatience });
    await page.getByTestId('btn-accept-order').first().click();
    await confirmPreview(page, undefined, 120_000);
    return nextCommitted(queryCommitted, before, 'OrderCommitted lands on-chain', { timeout: 600_000, intervals: [5_000] });
}
