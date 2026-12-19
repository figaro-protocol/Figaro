/**
 * The steps the browser tests on a local chain share: the buyer opens the
 * checkout, places the order and sends it; the seller accepts; the buyer
 * resolves. Each waits for the page it acts on. What a test is about (a fill,
 * a figure, a refusal) stays in the test, between the steps.
 */
import { expect, test, type Page } from '@playwright/test';
import { createWalletClient, http, parseAbi, type Hex } from 'viem';
import { privateKeyToAccount, type PrivateKeyAccount } from 'viem/accounts';
import { buildCommitment, buildDomain, calculateBonds, generateSalt } from '@figaro-protocol/sdk';
import { CORE_ABI } from '@/lib/core/contracts';
import {
    anchoredProcessDesignHash, holdWalletSend, isBindingOf, LOCAL_ANVIL, localPublicClient, memberProfileBindings, pinJSONToIPFS,
    readLocalDeploymentConfig, RPC_URL, seedRegisteredMember, waitForConnected, type SeedMemberProfile,
} from './devnet-helpers';
import { ANVIL_KEYS } from '../anvilAccounts';
import { gotoAsWallet } from './devnet-multi-test';

/** The local chain's test token: the ERC-20 calls the tests make, and its open mint. */
export const TEST_TOKEN_ABI = parseAbi([
    'function balanceOf(address account) view returns (uint256)',
    'function allowance(address owner, address spender) view returns (uint256)',
    'function approve(address spender, uint256 amount) returns (bool)',
    'function transfer(address to, uint256 amount) returns (bool)',
    'function decimals() view returns (uint8)',
    'function symbol() view returns (string)',
    'function mint(address to, uint256 amount)',
]);

/** `who`'s balance of `token`, read from the token contract. */
export const tokenBalance = (token: Hex, who: Hex): Promise<bigint> =>
    localPublicClient().readContract({ address: token, abi: TEST_TOKEN_ABI, functionName: 'balanceOf', args: [who] });

const walletOf = (account: PrivateKeyAccount) => createWalletClient({ account, chain: LOCAL_ANVIL, transport: http(RPC_URL) });

/** `who` sends one contract call, and it succeeds on the chain. */
export async function sendAs(who: PrivateKeyAccount, call: Parameters<ReturnType<typeof walletOf>['writeContract']>[0]) {
    const receipt = await localPublicClient().waitForTransactionReceipt({ hash: await walletOf(who).writeContract(call) });
    expect(receipt.status, `${String(call.functionName)} succeeded`).toBe('success');
    return receipt;
}

/** Mint `amount` of the local chain's token (or of `token`) to each wallet, through its open mint. */
export async function mintTestTokens(wallets: readonly Hex[], amount: bigint, token = readLocalDeploymentConfig().tokenAddress as Hex): Promise<void> {
    for (const who of wallets) {
        await sendAs(privateKeyToAccount(ANVIL_KEYS[0]), { address: token, abi: TEST_TOKEN_ABI, functionName: 'mint', args: [who, amount] });
    }
}

/** A root order's commitment over `checkoutHash`, good for an hour of the chain's time, with what each party signs. */
export async function rootCommitment(buyer: Hex, seller: Hex, payment: bigint, checkoutHash: Hex) {
    const config = readLocalDeploymentConfig();
    return buildCommitment({
        processId: `0x${'0'.repeat(64)}`,
        buyer,
        seller,
        token: config.tokenAddress as Hex,
        payment,
        runningTotal: payment,
        checkoutHash,
        salt: generateSalt(),
        commitDeadline: (await localPublicClient().getBlock()).timestamp + 3600n,
    }, buildDomain(LOCAL_ANVIL.id, config.figaroCore as Hex));
}

/** Both parties fund and approve their bonds, sign, and the buyer commits the order on the Core, outside any page. */
export async function commitRootOrder(buyer: PrivateKeyAccount, seller: PrivateKeyAccount, { commitment, typedData }: Awaited<ReturnType<typeof rootCommitment>>) {
    const config = readLocalDeploymentConfig();
    const core = config.figaroCore as Hex;
    const token = config.tokenAddress as Hex;
    const { buyerBond, sellerBond } = calculateBonds(commitment.runningTotal, commitment.payment);
    for (const [who, bond] of [[buyer, buyerBond], [seller, sellerBond]] as const) {
        await mintTestTokens([who.address], bond);
        await sendAs(who, { address: token, abi: TEST_TOKEN_ABI, functionName: 'approve', args: [core, bond] });
    }
    const receipt = await sendAs(buyer, {
        address: core, abi: CORE_ABI, functionName: 'commit',
        args: [commitment, await buyer.signTypedData(typedData), await seller.signTypedData(typedData)],
    });
    const committed = await localPublicClient().getContractEvents({
        address: core, abi: CORE_ABI, eventName: 'OrderCommitted',
        args: { buyer: buyer.address }, fromBlock: receipt.blockNumber, toBlock: receipt.blockNumber,
    });
    expect(committed, 'OrderCommitted lands').toHaveLength(1);
    return { processId: committed[0].args.processId as Hex, orderHash: committed[0].args.orderHash as Hex, blockNumber: receipt.blockNumber };
}

/** Every order `buyer` committed on the Core, read from the chain. */
export const committedOrders = (buyer: Hex) => localPublicClient().getContractEvents({
    address: readLocalDeploymentConfig().figaroCore as Hex, abi: CORE_ABI, eventName: 'OrderCommitted', args: { buyer }, fromBlock: 0n,
});

/** Every process `buyer` resolved on the Core, read from the chain. */
export const resolvedProcesses = (buyer: Hex) => localPublicClient().getContractEvents({
    address: readLocalDeploymentConfig().figaroCore as Hex, abi: CORE_ABI, eventName: 'ProcessResolved', args: { buyer }, fromBlock: 0n,
});

/** The buyer puts the seller's first item in the cart and opens the checkout. */
export async function openCheckout(page: Page, buyer: Hex, seller: Hex): Promise<void> {
    await gotoAsWallet(page, buyer, `/s/view?seller=${seller}&e2e=devnet`);
    await page.getByTestId('member-detail-view').waitFor({ timeout: 30000 });
    await waitForConnected(page);
    const addBtn = page.locator('[data-testid^="btn-add-"]').first();
    await addBtn.waitFor({ state: 'visible', timeout: 20000 });
    await addBtn.click();
    await page.getByTestId('btn-review-order').click();
    await page.getByTestId('checkout-view').waitFor({ timeout: 20000 });
}

/** The buyer clicks "Place order" once the checkout is ready for it. */
export async function placeOrder(page: Page): Promise<void> {
    const place = page.getByTestId('btn-place-order');
    await expect(place, 'the buyer is connected and the order is ready → "Place order"').toHaveText(/Place order/, { timeout: 20000 });
    await place.click();
}

/** The wallet confirms the agreement the preview shows. */
export async function confirmPreview(page: Page): Promise<void> {
    await page.getByTestId('agreement-preview-modal').waitFor({ state: 'visible', timeout: 30000 });
    await page.getByTestId('preview-confirm').click();
}

/** The buyer sends the signed order to the seller, sealed. */
export async function sendSealed(page: Page): Promise<void> {
    await page.getByTestId('buyer-share-panel').waitFor({ timeout: 60000 });
    await page.getByTestId('send-commitment-sealed').click();
    await expect(page.getByTestId('commitment-send-status')).toBeVisible({ timeout: 30000 });
}

/**
 * The seller accepts the next order waiting on it. With `only`, exactly one
 * order waits: the locators are strict, so a second one fails the step.
 */
export async function acceptNextOrder(page: Page, seller: Hex, { only = false }: { only?: boolean } = {}): Promise<void> {
    await gotoAsWallet(page, seller, '/orders?e2e=devnet');
    await page.getByTestId('orders-list').waitFor({ timeout: 30000 });
    await waitForConnected(page);
    const card = page.getByTestId('order-your-turn-card');
    const accept = page.getByTestId('btn-accept-order');
    await (only ? card : card.first()).waitFor({ state: 'visible', timeout: 30000 });
    await (only ? accept : accept.first()).click();
    await confirmPreview(page);
}

/**
 * The seller `seller` accepts the next order waiting on it, in the UI: its
 * orders page, the order's accept, the agreement preview confirmed. Then the
 * CHAIN FACTS, read out of band: `queryCommitted` (the spec's own read of
 * `OrderCommitted`) gains exactly one event, its commit transaction
 * succeeded, and the order was committed against that seller. Returns the
 * event, and notes it on the test. With `whileCommitSent`, the commit's send
 * to `to` is held (`holdWalletSend`) while `check` reads the page.
 */
export async function acceptOrderAs<E extends {
    transactionHash: Hex;
    args: { seller?: string; orderHash?: string; payment?: bigint; runningTotal?: bigint };
}>(page: Page, seller: Hex, label: string, queryCommitted: () => Promise<readonly E[]>, whileCommitSent?: {
    /** The contract the commit is sent to. */
    to: Hex;
    /** What the page must show while the wallet is asked to send it. */
    check: () => Promise<void>;
}): Promise<E> {
    const before = (await queryCommitted()).length;
    const held = whileCommitSent ? await holdWalletSend(page, whileCommitSent.to) : null;
    await acceptNextOrder(page, seller);
    if (held && whileCommitSent) await held.whileHeld(whileCommitSent.check);
    await expect.poll(async () => (await queryCommitted()).length, {
        timeout: 60000, message: `${label}'s accept lands OrderCommitted on-chain`,
    }).toBe(before + 1);
    const events = await queryCommitted();
    const event = events[events.length - 1];
    const receipt = await localPublicClient().getTransactionReceipt({ hash: event.transactionHash });
    expect(receipt.status, `${label}'s commit transaction succeeded`).toBe('success');
    expect(event.args.seller?.toLowerCase(), `${label}'s order committed against ${label}`)
        .toBe(seller.toLowerCase());
    test.info().annotations.push({
        type: 'OrderCommitted',
        description: `${label}: order=${event.args.orderHash} payment=${event.args.payment} runningTotal=${event.args.runningTotal} tx=${event.transactionHash}`,
    });
    return event;
}

/** The buyer resolves the process on its page; the chain gains that resolution. */
export async function resolveProcess(page: Page, buyer: Hex, processId: string): Promise<void> {
    const before = (await resolvedProcesses(buyer)).length;
    await gotoAsWallet(page, buyer, `/orders/view?process=${processId}&e2e=devnet`);
    await page.getByTestId('order-timeline-view').waitFor({ timeout: 30000 });
    await waitForConnected(page);
    const resolveBtn = page.getByTestId('capability-execute-resolve-process');
    await resolveBtn.waitFor({ state: 'visible', timeout: 30000 });
    await expect(resolveBtn, 'the buyer can resolve the active process').toBeEnabled({ timeout: 30000 });
    await resolveBtn.click();
    await expect.poll(async () => (await resolvedProcesses(buyer)).length, {
        timeout: 60000, message: 'ProcessResolved lands on-chain',
    }).toBe(before + 1);
}

/** `member`'s published profile binds the design `slug`: its editor adds the binding when it is not there. */
export async function ensureDesignBound(page: Page, member: Hex, slug: string): Promise<Hex> {
    const hash = await anchoredProcessDesignHash(slug);
    const bound = async () => (await memberProfileBindings(member)).some((b) => isBindingOf(b, hash));
    if (!(await bound())) {
        await gotoAsWallet(page, member, '/members/edit/processes?e2e=devnet');
        const row = page.getByTestId(`seller-assembly-row-${slug}`);
        await row.waitFor({ state: 'visible', timeout: 30000 });
        await row.locator('input[type="checkbox"]').first().check();
        await page.getByRole('button', { name: 'Save changes' }).click();
    }
    await expect.poll(bound, { timeout: 60000, message: "the member's binding lands" }).toBe(true);
    return hash;
}

/** A courier registered with one delivery item at `price`, bound to the design `processDesignHash`. */
export async function seedCourier(walletKey: Hex, name: string, price: string, processDesignHash: Hex, extra: Partial<SeedMemberProfile> = {}): Promise<void> {
    const token = readLocalDeploymentConfig().tokenAddress as Hex;
    const { address } = privateKeyToAccount(walletKey);
    const tag = address.slice(2, 8).toLowerCase();
    const { uri: catalogURI } = await pinJSONToIPFS({
        subjectAddress: address,
        version: '1.0.0',
        unitSystem: 'metric' as const,
        items: [{
            id: `race-delivery-${tag}`,
            name: 'Raced delivery',
            description: `Posted delivery rate (${price} MOCK)`,
            price,
            category: 'delivery',
            image: '🚲',
            available: true,
        }],
    });
    await seedRegisteredMember({
        walletKey,
        profile: {
            name,
            description: 'Courier seeded for the market-formation specs',
            catalogURI,
            acceptedTokens: [{ address: token, symbol: 'MOCK', chainId: 31337 }],
            defaultTokenAddress: token,
            processBindings: [{ bindingId: `race-binding-${tag}`, subjectAddress: address, processDesignHash, coSellerBindings: [] }],
            ...extra,
        },
    });
}

/**
 * The buyer's, the seller's and the Core's balance of `token` as a trade
 * starts, and what the Core has moved since. Each check is a difference, so
 * what earlier runs left on a persistent chain does not matter, and gas is
 * paid in the chain's own token.
 */
export async function tradeBalances(buyer: Hex, seller: Hex, token = readLocalDeploymentConfig().tokenAddress as Hex) {
    const core = readLocalDeploymentConfig().figaroCore as Hex;
    const read = () => Promise.all([tokenBalance(token, buyer), tokenBalance(token, seller), tokenBalance(token, core)]);
    const [buyer0, seller0, core0] = await read();
    return {
        /** The order's commit locked both bonds in the Core. */
        async expectBonded(order: { runningTotal?: bigint; payment?: bigint }): Promise<void> {
            const { buyerBond, sellerBond } = calculateBonds(order.runningTotal!, order.payment!);
            const [buyer1, seller1, core1] = await read();
            expect(buyer0 - buyer1, 'buyer balance decreased by the buyer bond').toBe(buyerBond);
            expect(seller0 - seller1, 'seller balance decreased by the seller bond').toBe(sellerBond);
            expect(core1 - core0, 'FigaroCore escrow increased by both bonds').toBe(buyerBond + sellerBond);
        },
        /** The resolve returned the bonds and paid the seller. */
        async expectSettled(payment: bigint): Promise<void> {
            const [buyer1, seller1, core1] = await read();
            expect(buyer0 - buyer1, 'buyer net paid exactly the payment').toBe(payment);
            expect(seller1 - seller0, 'seller net earned exactly the payment').toBe(payment);
            expect(core1, 'FigaroCore escrow returned to its baseline').toBe(core0);
        },
    };
}
