/**
 * The steps the browser tests on a local chain share: the buyer opens the
 * checkout, places the order and sends it; the seller accepts; the buyer
 * resolves. Each waits for the page it acts on. What a test is about (a fill,
 * a figure, a refusal) stays in the test, between the steps.
 */
import { expect, test, type Locator, type Page } from '@playwright/test';
import { formatEther, keccak256, parseEther, parseUnits, stringToHex, type Hex } from 'viem';
import { privateKeyToAccount, type PrivateKeyAccount } from 'viem/accounts';
import { buildCommitment, buildDomain, buildOrderAgreement, buildSignedClauseInclusionProof, calculateBonds, generateSalt, hashClauseData, MEMBERS_REGISTRY_ABI } from '@figaro-protocol/sdk';
import { ATTESTATION_COORDINATOR_ABI, KEY_REGISTRY_ABI } from '@figaro-protocol/sdk';
import {
    fillPricedLines, planProcessOrders, readUtilityTokenPin, reconstructOrdersFromProcessDesign,
    type Agreement, type Commitment, type HydratedProcessDesign,
} from '@figaro-protocol/sdk';
import { serializeCommitmentPayload, type CommitmentPayload } from '@figaro-protocol/sdk/agent';
import { specSource } from '@/lib/shared/clauseSpecSource';
import { CORE_ABI } from '@/lib/core/contracts';
import {
    anchoredProcessDesignHash, deliveryClauseKeys, discoverAnchoredProcessDesigns, fillDeliveryCheckout, seedAgreementLocator, spentAllowance, discoverSeedProcessDesigns, ensureDeliveryProcessDesign, holdWalletSend, isBindingOf, LOCAL_ANVIL, localPublicClient,
    memberProfileBindings, pinJSONToIPFS, walletOf, readLocalDeploymentConfig, RPC_URL, seedRegisteredMember, waitForConnected, authorizeFundingToken, type DiscoveredProcessDesign,
    type SeedMemberProfile, confirmAgreementPreviews, drawTwoOrderDesign, onboardSeller, publishOrAdoptReviewed, publishSealingKeys, registryClause, reviewDraft, TEST_TOKEN_ABI,
    keyRegistryAddress, registeredKeys, profileBinds, registrationDeposit, scanContractEvents, checkDesignRow, fillCoSellers, isRegisteredMember, membersRegistryAddress, findOrAuthor, sendAs,
} from './devnet-helpers';
import { ANVIL_KEYS } from '../anvilAccounts';
import { gotoAsWallet, newWalletPage } from './devnet-multi-test';
import { attachLocalSigner } from './local-signer';

export { TEST_TOKEN_ABI };

/**
 * The key of a wallet only the spec `specFile` uses, for its role `role`:
 * derived from both names, so no two specs meet on one wallet.
 */
export const specKey = (specFile: string, role: string): Hex => keccak256(stringToHex(`${specFile}:${role}`));

/** `who`'s balance of `token`, read from the token contract: now, or as the block `blockNumber` left it. */
export const tokenBalance = (token: Hex, who: Hex, blockNumber?: bigint): Promise<bigint> =>
    localPublicClient().readContract({ address: token, abi: TEST_TOKEN_ABI, functionName: 'balanceOf', args: [who], blockNumber });

/** The local deployment's Core and payment token, and a holder's balance of that token. */
export function coreTokenBalances(): { core: Hex; token: Hex; balanceOf: (who: Hex) => Promise<bigint> } {
    const config = readLocalDeploymentConfig();
    const token = config.tokenAddress as Hex;
    return { core: config.figaroCore as Hex, token, balanceOf: (who) => tokenBalance(token, who) };
}

/** What `owner` lets `spender` take of `token`, read from the token contract. */
export const tokenAllowance = (token: Hex, owner: Hex, spender: Hex): Promise<bigint> =>
    localPublicClient().readContract({ address: token, abi: TEST_TOKEN_ABI, functionName: 'allowance', args: [owner, spender] });

/** The decimals `token` states, read from the token contract. */
export const tokenDecimals = (token: Hex): Promise<number> =>
    localPublicClient().readContract({ address: token, abi: TEST_TOKEN_ABI, functionName: 'decimals' });

/** The symbol `token` states, read from the token contract. */
export const tokenSymbol = (token: Hex): Promise<string> =>
    localPublicClient().readContract({ address: token, abi: TEST_TOKEN_ABI, functionName: 'symbol' });

/** `owner` withdraws what it let `spender` take of the local chain's token (or of `token`), and the chain reads zero. Returns the receipt. */
export async function resetAllowance(owner: PrivateKeyAccount, spender: Hex, token = readLocalDeploymentConfig().tokenAddress as Hex) {
    const receipt = await sendAs(owner, { address: token, abi: TEST_TOKEN_ABI, functionName: 'approve', args: [spender, 0n] });
    expect(await tokenAllowance(token, owner.address, spender), 'the allowance starts at zero').toBe(0n);
    return receipt;
}

/** Mint `amount` of the local chain's token (or of `token`) to each wallet, through its open mint. */
export async function mintTestTokens(wallets: readonly Hex[], amount: bigint, token = readLocalDeploymentConfig().tokenAddress as Hex): Promise<void> {
    for (const who of wallets) {
        await sendAs(privateKeyToAccount(ANVIL_KEYS[0]), { address: token, abi: TEST_TOKEN_ABI, functionName: 'mint', args: [who, amount] });
    }
}

/** Top up wallets the anvil launch never funded (a spec's own derived keys):
 *  ETH by a plain transfer from anvil[0], as any new wallet receives it, and
 *  the devnet token through its open mint. Only a wallet below the floor is
 *  topped up, so a re-run sends nothing it does not need. */
export async function fundDevnetWallets(wallets: readonly Hex[]): Promise<void> {
    const publicClient = localPublicClient();
    const token = readLocalDeploymentConfig().tokenAddress as Hex;
    for (const who of wallets) {
        if ((await publicClient.getBalance({ address: who })) < parseEther('1')) {
            const hash = await walletOf(privateKeyToAccount(ANVIL_KEYS[0])).sendTransaction({ to: who, value: parseEther('10') });
            await publicClient.waitForTransactionReceipt({ hash });
        }
        if ((await tokenBalance(token, who)) < parseEther('100')) await mintTestTokens([who], parseEther('1000'), token);
    }
}

/** `accounts` are funded (`fundDevnetWallets`) and signed for in `page`'s browser, which starts as the first of them. `alsoFund` names
 *  wallets the page does not sign for, a relay's signer; `onRequest` is told each request the page makes of a wallet. */
export async function fundAndAttach(
    page: Page, accounts: PrivateKeyAccount[], { alsoFund = [], onRequest }: { alsoFund?: readonly Hex[]; onRequest?: (method: string, params: unknown[]) => void } = {},
): Promise<void> {
    await fundDevnetWallets([...accounts.map((a) => a.address), ...alsoFund]);
    await attachLocalSigner(page.context(), { accounts, chain: LOCAL_ANVIL, rpcUrl: RPC_URL, onRequest });
}

/**
 * A root order's commitment over `checkoutHash`, good for an hour of the chain's time, with what each party signs:
 * under the Core's domain, or under that of `verifyingContract` (the batch verifier on the batch path).
 */
export async function rootCommitment(buyer: Hex, seller: Hex, payment: bigint, checkoutHash: Hex, verifyingContract?: Hex) {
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
    }, buildDomain(LOCAL_ANVIL.id, verifyingContract ?? config.figaroCore as Hex));
}

/**
 * A root order between `buyer` and `seller` whose agreement composes `clauses` (each clause's values under its key,
 * read against the registered specs): the agreement, and the commitment over it as `rootCommitment` builds it.
 */
export async function rootOrderFrom(buyer: Hex, seller: Hex, payment: bigint, clauses: Parameters<typeof buildOrderAgreement>[2], verifyingContract?: Hex) {
    const { agreement, checkoutHash } = buildOrderAgreement(buyer, seller, clauses, specSource());
    return { agreement, ...(await rootCommitment(buyer, seller, payment, checkoutHash, verifyingContract)) };
}

/**
 * Each party approves its bond to the Core and signs, and the buyer commits the order; the Core emits its one
 * `OrderCommitted` in the commit's block. Returns that event. `said` opens the message.
 */
async function commitSigned(
    buyer: PrivateKeyAccount, seller: PrivateKeyAccount, { commitment, typedData }: Pick<Awaited<ReturnType<typeof rootCommitment>>, 'commitment' | 'typedData'>, said = '',
) {
    const { figaroCore, tokenAddress } = readLocalDeploymentConfig();
    const core = figaroCore as Hex;
    const { buyerBond, sellerBond } = calculateBonds(commitment.runningTotal, commitment.payment);
    for (const [who, bond] of [[buyer, buyerBond], [seller, sellerBond]] as const) {
        await sendAs(who, { address: tokenAddress as Hex, abi: TEST_TOKEN_ABI, functionName: 'approve', args: [core, bond] });
    }
    const { blockNumber } = await sendAs(buyer, {
        address: core, abi: CORE_ABI, functionName: 'commit',
        args: [commitment, await buyer.signTypedData(typedData), await seller.signTypedData(typedData)],
    });
    const committed = await localPublicClient().getContractEvents({
        address: core, abi: CORE_ABI, eventName: 'OrderCommitted', args: { buyer: buyer.address }, fromBlock: blockNumber, toBlock: blockNumber,
    });
    expect(committed, `${said}OrderCommitted lands on-chain`).toHaveLength(1);
    return committed[0];
}

/** Both parties fund and approve their bonds, sign, and the buyer commits the order on the Core, outside any page. */
export async function commitRootOrder(buyer: PrivateKeyAccount, seller: PrivateKeyAccount, order: Awaited<ReturnType<typeof rootCommitment>>) {
    const { buyerBond, sellerBond } = calculateBonds(order.commitment.runningTotal, order.commitment.payment);
    await mintTestTokens([buyer.address], buyerBond);
    await mintTestTokens([seller.address], sellerBond);
    const { args, blockNumber } = await commitSigned(buyer, seller, order);
    return { processId: args.processId as Hex, orderHash: args.orderHash as Hex, blockNumber };
}

/** The buyer resolves the process `processId` on the Core by a direct call, naming its orders' `commitments`, and the Core emits its one `ProcessResolved`. */
export async function resolveRootOrder(buyer: PrivateKeyAccount, processId: Hex, commitments: readonly Commitment[]): Promise<void> {
    const core = readLocalDeploymentConfig().figaroCore as Hex;
    const receipt = await sendAs(buyer, { address: core, abi: CORE_ABI, functionName: 'resolveProcess', args: [processId, [...commitments]] });
    const resolved = await localPublicClient().getContractEvents({
        address: core, abi: CORE_ABI, eventName: 'ProcessResolved',
        args: { processId }, fromBlock: receipt.blockNumber, toBlock: receipt.blockNumber,
    });
    expect(resolved, 'ProcessResolved lands').toHaveLength(1);
}

/** The clause `clauseKey` as `agreement` commits it. */
export function committedClause(agreement: Agreement, clauseKey: Hex) {
    const entry = agreement.clauses.find((c) => c.clause.toLowerCase() === clauseKey.toLowerCase());
    expect(entry, `the agreement commits the clause ${clauseKey}`).toBeTruthy();
    return entry!;
}

/**
 * `who`, the order's buyer or seller as `role` says, attests the stage `stage` of the clause `clauseKey` on the
 * coordinator by a direct call, filing the fingerprint `contentRef`: the clause's committed data and its
 * inclusion proof are taken from `agreement`.
 */
export async function attestDirect(
    who: PrivateKeyAccount, role: 'buyer' | 'seller', order: { commitment: Commitment; agreement: Agreement },
    clauseKey: Hex, stage: number, contentRef: Hex,
): Promise<void> {
    const entry = committedClause(order.agreement, clauseKey);
    const { proof } = buildSignedClauseInclusionProof(order.agreement, entry.clause);
    await sendAs(who, {
        address: readLocalDeploymentConfig().attestationCoordinator as Hex, abi: ATTESTATION_COORDINATOR_ABI,
        functionName: role === 'buyer' ? 'attestAsBuyer' : 'attestAsSeller',
        args: [order.commitment, entry.clause as Hex, stage, hashClauseData(entry), proof, contentRef],
    });
}

/**
 * One order of the single-order design `adopted`, committed on the Core by direct calls: rebuilt through the SDK's
 * walk with the payment and the clause values given, signed by both parties, each bond approved from tokens the
 * party holds, and the commit's event and the bonds it locked read back from the chain. `resolve` has the buyer
 * resolve it and reads the net legs of the whole trade. `label`, when given, opens every message.
 */
export async function commitDesignOrder(
    adopted: DiscoveredProcessDesign, buyer: PrivateKeyAccount, seller: PrivateKeyAccount, payment: bigint,
    overrides: Record<string, Record<string, unknown>>, label?: string, reference = 'the reference',
) {
    const said = label === undefined ? '' : `${label}: `;
    const config = readLocalDeploymentConfig();
    const core = config.figaroCore as Hex;
    const token = config.tokenAddress as Hex;
    const chainNow = (await localPublicClient().getBlock({ blockTag: 'latest' })).timestamp;
    const orders = await reconstructOrdersFromProcessDesign(adopted.hydrated, {
        buyer: buyer.address, token, chainId: LOCAL_ANVIL.id, core, specs: specSource(),
        nodes: () => ({ seller: seller.address, payment, overrides }),
        salt: () => generateSalt(),
        deadline: chainNow + 3600n,
    });
    expect(orders, `${said}${reference} is a single-order composition`).toHaveLength(1);
    const order = orders[0];
    // The walk sets the agreement's provenance leaf itself: its registered agreement and the adopted design.
    expect(order.agreement.provenance, `${said}the agreement names its registered agreement and the adopted process design`)
        .toEqual({ agreementHash: adopted.agreements[0].agreementHash, processDesignHash: adopted.processDesignHash });

    const balances = await tradeBalances(buyer.address, seller.address);
    const event = await commitSigned(buyer, seller, order, said);
    expect(event.args.checkoutHash, `${said}the chain committed the signed agreement root`).toBe(order.checkoutHash);
    await balances.expectBonded(order, said);

    return {
        order,
        event,
        /** The buyer resolves; net of the whole cycle the buyer paid the payment, the seller earned it, and the Core holds what it held. */
        async resolve(): Promise<void> {
            await resolveRootOrder(buyer, event.args.processId!, [order.commitment]);
            await balances.expectSettled(order.payment, said);
        },
    };
}

/**
 * The root order of the design `design`, built outside any page through the
 * SDK's walk as a buyer builds it: one priced line, `overrides` merged over
 * the clauses it names, good for an hour of the chain's time.
 */
export async function outOfBandRootOrder(
    design: HydratedProcessDesign, buyer: Hex, seller: Hex, line: { itemId: string; name: string },
    overrides: Record<string, Record<string, unknown>> = {},
) {
    const config = readLocalDeploymentConfig();
    const specs = specSource();
    const [root] = planProcessOrders(design);
    const token = (readUtilityTokenPin(root.clauses, specs) ?? config.tokenAddress) as Hex;
    const payment = 1_000_000n;
    const filled = fillPricedLines(root.clauses, specs, [{ ...line, quantity: 1, unitPrice: payment.toString() }]);
    const chainNow = (await localPublicClient().getBlock({ blockTag: 'latest' })).timestamp;
    const [order] = await reconstructOrdersFromProcessDesign(design, {
        buyer, token, chainId: LOCAL_ANVIL.id, core: config.figaroCore as Hex, specs, deadline: chainNow + 3600n,
        nodes: (planned) => ({ seller, payment, overrides: planned.index === 0 ? { ...filled, ...overrides } : undefined }),
    });
    return order;
}

/** The order's payload as it travels: signed by the buyer over the Core's domain, and by the seller too when one is given. */
export async function signedOrderPayload(
    order: { agreement: Agreement; commitment: Commitment }, buyer: PrivateKeyAccount, seller?: PrivateKeyAccount,
): Promise<CommitmentPayload> {
    const { typedData } = buildCommitment({ ...order.commitment }, buildDomain(LOCAL_ANVIL.id, readLocalDeploymentConfig().figaroCore as Hex));
    const sign = (who: PrivateKeyAccount) => who.signTypedData(typedData as unknown as Parameters<typeof who.signTypedData>[0]);
    const buyerSig = await sign(buyer);
    return { commitment: order.commitment, agreement: order.agreement, buyerSig, ...(seller ? { sellerSig: await sign(seller) } : {}) };
}

/** `wallet`'s `/sign` page, opened and connected. */
export async function openSign(page: Page, wallet: Hex): Promise<void> {
    await gotoAsWallet(page, wallet, '/sign?e2e=devnet');
    await waitForConnected(page);
}

/** `wallet` opens `/sign` and pastes the order `payload` for review. */
export async function pasteOnSign(page: Page, wallet: Hex, payload: CommitmentPayload): Promise<void> {
    await openSign(page, wallet);
    await page.getByTestId('input-commitment-payload').fill(serializeCommitmentPayload(payload));
    await page.getByTestId('btn-parse-payload').click();
}

/** Each of `wallets` witnessed the order: its content is pinned, and `page`'s browser holds the pin's address under the wallet's own key, as its client keeps it. */
export async function witnessAgreement(page: Page, wallets: Hex[], checkoutHash: Hex, content: Parameters<typeof pinJSONToIPFS>[0]): Promise<void> {
    const { uri } = await pinJSONToIPFS(content);
    await seedAgreementLocator(page, wallets, checkoutHash, uri);
}

/** Every order `buyer` committed on the Core (or as `emitters` log them: the batch verifier, on the batch path), read from the chain. */
export const committedOrders = (buyer: Hex, emitters: Hex | Hex[] = readLocalDeploymentConfig().figaroCore as Hex) =>
    scanContractEvents(localPublicClient(), { address: emitters, abi: CORE_ABI, eventName: 'OrderCommitted', args: { buyer } });

/** Every process `buyer` resolved, read from the chain; `emitters` as `committedOrders` takes them. */
export const resolvedProcesses = (buyer: Hex, emitters: Hex | Hex[] = readLocalDeploymentConfig().figaroCore as Hex) =>
    scanContractEvents(localPublicClient(), { address: emitters, abi: CORE_ABI, eventName: 'ProcessResolved', args: { buyer } });

/** Every resolution of the process `processId` that `emitter` logged, read from the chain. */
export const resolutionsOf = (processId: Hex, emitter: Hex) =>
    scanContractEvents(localPublicClient(), { address: emitter, abi: CORE_ABI, eventName: 'ProcessResolved', args: { processId } });

/**
 * Every attestation the coordinator (or `emitter`, the batch verifier on the
 * batch path) has emitted that matches `args`, read from the chain.
 */
export const attestations = (
    args: { processId?: Hex; orderHash?: Hex; attester?: Hex } = {},
    emitter = readLocalDeploymentConfig().attestationCoordinator as Hex,
) => localPublicClient().getContractEvents({
    address: emitter, abi: ATTESTATION_COORDINATOR_ABI, eventName: 'Attestation', args, fromBlock: 0n,
});

/**
 * The attestation `attester` filed on the process for the clause's stage
 * `stage`, once the chain holds it. `after` is how many attestations the
 * process had before, when an earlier one could be taken for it, and
 * `contentRef` the fingerprint it must carry, where the spec knows it.
 */
export async function landedAttestation(
    processId: Hex, clauseKey: Hex, stage: number, attester: Hex, message: string,
    { after = 0, contentRef }: { after?: number; contentRef?: Hex } = {},
) {
    const find = async () => (await attestations({ processId })).slice(after).find((e) => Number(e.args.stage) === stage
        && (e.args.clauseId as string).toLowerCase() === clauseKey.toLowerCase()
        && (e.args.attester as string).toLowerCase() === attester.toLowerCase()
        && (contentRef === undefined || (e.args.contentRef as string).toLowerCase() === contentRef.toLowerCase()));
    await expect.poll(async () => !!(await find()), { timeout: 60000, message }).toBe(true);
    return (await find())!;
}

/** How many orders committed on the Core stand in a process no buyer has resolved, whoever's they are. */
export async function inFlightOrders(): Promise<number> {
    const core = readLocalDeploymentConfig().figaroCore as Hex;
    const [allCommitted, allResolved] = await Promise.all([
        localPublicClient().getContractEvents({ address: core, abi: CORE_ABI, eventName: 'OrderCommitted', fromBlock: 0n }),
        localPublicClient().getContractEvents({ address: core, abi: CORE_ABI, eventName: 'ProcessResolved', fromBlock: 0n }),
    ]);
    const resolved = new Set(allResolved.map((e) => (e.args.processId as string).toLowerCase()));
    return allCommitted.filter((e) => !resolved.has((e.args.processId as string).toLowerCase())).length;
}

/**
 * The key registry's and `registrant`'s balances of the chain's own token as
 * a registration or a reclaim starts, and the deposit a registration locks.
 * Each check reads the one transaction of `registrant` since: its event, from
 * the block after the baseline, and the deposit moved, with the gas the
 * registrant paid counted on its side.
 */
export async function stakeBaseline(registrant: Hex) {
    const client = localPublicClient();
    const registry = keyRegistryAddress();
    const deposit = await registrationDeposit(registry);
    const fromBlock = (await client.getBlockNumber()) + 1n;
    const read = () => Promise.all([client.getBalance({ address: registry }), client.getBalance({ address: registrant })]);
    const [registry0, registrant0] = await read();
    const gasOf = async (hash: Hex, succeeded: string) => {
        const receipt = await client.getTransactionReceipt({ hash });
        expect(receipt.status, succeeded).toBe('success');
        return { receipt, gas: receipt.gasUsed * receipt.effectiveGasPrice };
    };
    return {
        deposit,
        /** `registrant` registered one key under `kind`: the registry holds the deposit, and the registrant paid it and the gas. Returns the key. */
        async expectDeposited(kind: Hex, words: { one: string; paid: string }) {
            const registered = await registeredKeys(kind, { registeredBy: registrant, fromBlock });
            expect(registered, words.one).toHaveLength(1);
            const { receipt, gas } = await gasOf(registered[0].transactionHash, 'the registration transaction succeeded');
            const [registry1, registrant1] = await read();
            expect(registry1 - registry0, 'registry escrow increased by exactly the deposit').toBe(deposit);
            expect(registrant0 - registrant1, words.paid).toBe(deposit + gas);
            return { key: registered[0].args.key as Hex, gas, receipt };
        },
        /** `registrant` reclaimed the stake of `key` under `kind` in its two steps, the request and the claim: the registry paid out the deposit, and the registrant received it less the gas of both. The claim is noted on the test. */
        async expectReclaimed(kind: Hex, key: Hex, received: string): Promise<void> {
            const of = { address: registry, abi: KEY_REGISTRY_ABI, args: { kind, key }, fromBlock } as const;
            const requested = await client.getContractEvents({ ...of, eventName: 'WithdrawalRequested' });
            expect(requested, 'exactly one WithdrawalRequested for this binding').toHaveLength(1);
            const withdrawn = await client.getContractEvents({ ...of, eventName: 'DepositWithdrawn' });
            expect(withdrawn, 'exactly one DepositWithdrawn for this binding').toHaveLength(1);
            expect((withdrawn[0].args.registeredBy as string).toLowerCase()).toBe(registrant.toLowerCase());
            expect((withdrawn[0].args.to as string).toLowerCase(), 'the stake is paid to the registrant').toBe(registrant.toLowerCase());
            expect(withdrawn[0].args.amount, 'the event carries the exact deposit').toBe(deposit);
            const request = await gasOf(requested[0].transactionHash, 'the request transaction succeeded');
            const { receipt, gas: claimGas } = await gasOf(withdrawn[0].transactionHash, 'the claim transaction succeeded');
            const gas = request.gas + claimGas;
            const [registry1, registrant1] = await read();
            expect(registry0 - registry1, 'registry escrow decreased by exactly the deposit').toBe(deposit);
            expect(registrant1 - registrant0, received).toBe(deposit - gas);
            test.info().annotations.push({
                type: 'DepositWithdrawn',
                description: `key=${key} deposit=${deposit} gas=${gas} tx=${receipt.transactionHash}`,
            });
        },
    };
}

/** The reclaim's button says the stake came back, and is offered no more. `message` and `timeout` are those of the wait for its words. */
export async function expectStakeReclaimed(reclaim: Locator, message?: string, timeout = 30000): Promise<void> {
    await expect(reclaim, message).toHaveText('Stake reclaimed', { timeout });
    await expect(reclaim).toBeDisabled();
}

/**
 * The registrant reclaims its stake in the reclaim's two steps: the request
 * withdraws the entry at once, and on the local chain, whose wait is zero,
 * the claim is open as soon as it is read.
 */
export async function reclaimStake(reclaim: Locator): Promise<void> {
    await reclaim.click();
    await expect(reclaim, 'the request landed: the stake is claimable').toHaveText('Claim stake', { timeout: 60000 });
    await reclaim.click();
    await expectStakeReclaimed(reclaim, 'the affordance reflects the reclaim', 60000);
}

/** A reclaim the page holds back: its button is disabled, and its reason names the one verified trade in flight that composes the registration. */
export async function expectReclaimHeldInFlight(reclaim: Locator): Promise<void> {
    await expect(reclaim, 'the reclaim is disabled while the composed trade is in flight').toBeDisabled();
    await expect(reclaim, 'the disabled reason names the verified in-flight count')
        .toHaveAttribute('title', /^Cannot reclaim the stake yet: 1 in-flight trade still composes this registration\./, { timeout: 60000 });
    // Still disabled once the gate is read, not only while it loads.
    await expect(reclaim).toBeDisabled();
}

/**
 * The reclaim's caveat, decided by the chain: with an order in flight that
 * this browser never witnessed, one party-private caveat renders (it informs,
 * it does not block), and with none, no caveat at all. `unit` is the word the
 * spec's message counts in.
 */
export async function expectForeignInFlightCaveat(caveat: Locator, unit: 'trade' | 'order' = 'trade'): Promise<void> {
    const foreignInFlight = await inFlightOrders();
    const caveatCount = foreignInFlight > 0 ? 1 : 0;
    await expect(
        caveat.filter({ hasText: /could not be checked/ }).filter({ hasText: /party-private/ }),
        `${foreignInFlight} foreign in-flight ${unit}(s) → ${caveatCount} party-private caveat`,
    ).toHaveCount(caveatCount, { timeout: 30000 });
    await expect(caveat, 'no other caveat renders').toHaveCount(caveatCount);
}

/** `seller`'s public page, opened as `wallet` and connected. */
export async function openSellerPage(page: Page, wallet: Hex, seller: Hex, query = 'e2e=devnet'): Promise<void> {
    await gotoAsWallet(page, wallet, `/s/view?seller=${seller}&${query}`);
    await page.getByTestId('member-detail-view').waitFor({ timeout: 30000 });
    await waitForConnected(page);
}

/** On the open seller page, the button that adds the item `itemId` to the cart, else that of the first item listed. */
export const addToCartButton = (page: Page, itemId?: string): Locator =>
    (itemId === undefined ? page.locator('[data-testid^="btn-add-"]').first() : page.getByTestId(`btn-add-${itemId}`));

/** On the open checkout, the profit-and-loss breakdown: one row per contributor. */
export const contributorBreakdown = (page: Page): Locator => page.getByTestId('cart-contributor-breakdown');

/**
 * On the open seller page, the buyer puts one item in the cart (the item
 * `itemId`, else the first listed) and opens the checkout. Returns the id of
 * the item it added. `patience` is how long the item, then the checkout, may
 * take to render, which a public chain's run lengthens.
 */
export async function cartToCheckout(page: Page, itemId?: string, patience = 20000): Promise<string> {
    const addBtn = addToCartButton(page, itemId);
    await addBtn.waitFor({ state: 'visible', timeout: patience });
    const added = (await addBtn.getAttribute('data-testid'))!.slice('btn-add-'.length);
    await addBtn.click();
    await page.getByTestId('btn-review-order').click();
    await page.getByTestId('checkout-view').waitFor({ timeout: patience });
    return added;
}

/** The buyer opens the seller's page (under `query`), puts one item in the cart (`itemId`, else the first) and opens the checkout. Returns the item's id. */
export async function openCheckout(page: Page, buyer: Hex, seller: Hex, { itemId, query }: { itemId?: string; query?: string } = {}): Promise<string> {
    await openSellerPage(page, buyer, seller, query);
    return cartToCheckout(page, itemId);
}

/** The open checkout is connected and states that the order takes the direct path. */
export async function expectDirectCheckout(page: Page): Promise<void> {
    await waitForConnected(page);
    await expect(page.getByTestId('checkout-path-direct'), 'the order is on the direct path').toBeVisible({ timeout: 30_000 });
}

/** The total the open checkout states the buyer locks, in the token's own units of `decimals` decimals. */
export async function checkoutLockedTotal(page: Page, decimals: number): Promise<bigint> {
    return parseUnits((await page.getByTestId('checkout-locked-total').textContent({ timeout: 30000 }))?.trim() ?? '', decimals);
}


/**
 * On the open order's agreements tab, the designer registers the order's
 * agreement on its own, with no process design published. Returns the hash
 * the order then binds, read from the bound key's title.
 */
export async function registerAgreementFromDrawer(page: Page): Promise<Hex> {
    const register = page.getByTestId('drawer-register-agreement');
    await expect(register, 'a composed order offers to register its agreement on its own').toBeEnabled({ timeout: 10000 });
    await register.click();
    const bound = page.getByTestId('drawer-bound-agreement-hash');
    await expect(bound, 'the order binds the agreement it just registered').toBeVisible({ timeout: 60000 });
    await expect(page.getByTestId('drawer-register-agreement-error')).toHaveCount(0);
    const agreementHash = (await bound.getAttribute('title')) as Hex;
    expect(agreementHash, 'the bound key is a full agreement hash').toMatch(/^0x[0-9a-fA-F]{64}$/);
    return agreementHash;
}

/** The buyer clicks "Place order" once the checkout is ready for it. `ready` is the message of that check, where a spec has its own;
 *  `patience` is how long the check waits, which a public chain's run lengthens. With `enabled`, the button is also
 *  awaited into being enabled before the click. */
export async function placeOrder(
    page: Page, ready = 'the buyer is connected and the order is ready → "Place order"', patience = 20000,
    enabled?: { within: number; message?: string },
): Promise<void> {
    const place = page.getByTestId('btn-place-order');
    await expect(place, ready).toHaveText(/Place order/, { timeout: patience });
    if (enabled) await expect(place, enabled.message).toBeEnabled({ timeout: enabled.within });
    await place.click();
}

/** The wallet confirms the agreement the preview shows. `onPreview` reads the open preview before the confirm;
 *  `patience` is how long the step waits for the preview. */
export async function confirmPreview(page: Page, onPreview?: (modal: Locator) => Promise<void>, patience = 30000): Promise<void> {
    const modal = page.getByTestId('agreement-preview-modal');
    await modal.waitFor({ state: 'visible', timeout: patience });
    await onPreview?.(modal);
    await page.getByTestId('preview-confirm').click();
}

/** The buyer sends the signed order to the seller, sealed. `sent` is the message of the check that the send was answered;
 *  `patience` is how long the step waits for the share panel, then for that answer. */
export async function sendSealed(page: Page, sent?: string, patience: { panel?: number; answer?: number } = {}): Promise<void> {
    await page.getByTestId('buyer-share-panel').waitFor({ timeout: patience.panel ?? 60000 });
    await page.getByTestId('send-commitment-sealed').click();
    await expect(page.getByTestId('commitment-send-status'), sent).toBeVisible({ timeout: patience.answer ?? 30000 });
}

/**
 * The buyer's direct order to `seller`, up to the sealed send: the seller
 * publishes a sealing key (every order goes sealed to its recipient's
 * published key), then the buyer opens the checkout, places the order,
 * confirms the preview and sends. `fill` authors the checkout's particulars
 * before the order is placed; `onPreview` reads the preview before the confirm.
 */
export async function placeSealedOrder(page: Page, buyer: Hex, seller: Hex, { fill, onPreview }: {
    fill?: () => Promise<void>;
    onPreview?: (modal: Locator) => Promise<void>;
} = {}): Promise<void> {
    await publishSealingKeys(page, [seller]);
    await openCheckout(page, buyer, seller);
    await fill?.();
    await placeOrder(page);
    await confirmPreview(page, onPreview);
    await sendSealed(page);
}

/** The open `/sign` page offers the seller neither a bond approval nor a counter-signature. `refused` names, in each message, the terms the page refuses. */
export async function expectNoSellerAct(page: Page, why = ''): Promise<void> {
    await expect(page.getByRole('button', { name: /Authorize Payment/ }), `no bond approval is asked for${why}`).toHaveCount(0);
    await expect(page.getByTestId('btn-counter-sign'), `no counter-signature is offered${why && ` for${why}`}`).toHaveCount(0);
}

/**
 * On the open `/sign` page, the page offers the seller its act (`next`: the
 * counter-sign, the return, the quote) or first asks it to authorize its
 * bond, which the seller then does. Leaves `next` visible.
 */
export async function authorizeIfAsked(page: Page, next: Locator, message?: string): Promise<void> {
    const authorize = page.getByRole('button', { name: /Authorize Payment/ });
    await expect(next.or(authorize), message).toBeVisible({ timeout: 60000 });
    if (await authorize.isVisible().catch(() => false)) await authorize.click();
    await next.waitFor({ state: 'visible', timeout: 60000 });
}

/**
 * On the open `/sign` page, the seller authorizes its bond where the page
 * asks for it, presses its act (`actTestId`: the counter-sign, unless it
 * answers a draft) once it is enabled, and confirms the preview, which
 * `onPreview` reads first. `message` is that of the check that the page
 * offers the authorization or the act; `beforeAct` reads or fills the page
 * once the act is offered.
 */
export async function counterSign(page: Page, { actTestId = 'btn-counter-sign', message = 'either the authorize step or the counter-sign renders', beforeAct, onPreview }: {
    actTestId?: string;
    message?: string;
    beforeAct?: (act: Locator) => Promise<void>;
    onPreview?: (modal: Locator) => Promise<void>;
} = {}): Promise<void> {
    const act = page.getByTestId(actTestId);
    await authorizeIfAsked(page, act, message);
    await beforeAct?.(act);
    await expect(act, 'the act is enabled').toBeEnabled({ timeout: 60000 });
    await act.click();
    await confirmPreview(page, onPreview);
}

/** On the open preview, the confirm surfaces the funding leg and the most it may take where the bond is `funded` through a swap, and no swap clause where it is not. */
export async function expectSwapClause(page: Page, funded: boolean): Promise<void> {
    await expect(page.getByTestId('preview-swap'), funded ? 'the funding leg is surfaced in the confirm' : 'no funding leg ⇒ no swap clause').toHaveCount(funded ? 1 : 0);
    if (!funded) return;
    await expect(page.getByTestId('preview-swap')).toBeVisible();
    await expect(page.getByTestId('preview-swap-max-input'), 'the authorized maxInput is shown').not.toBeEmpty();
}

/** The checkout's translation of the listed price under `key` into the picked
 *  token: the venue quote shown, and the amount in the field the buyer signs.
 *  `rendered` is the message of the wait for the quote; `onShown` reads beside
 *  the quote, before the two values. */
export async function readTranslation(page: Page, key: string, { rendered = 'the venue quote of the listed price renders', onShown }: {
    rendered?: string;
    onShown?: () => Promise<void>;
} = {}): Promise<{ quote: string; signed: string }> {
    await expect(page.getByTestId(`payment-translation-quote-${key}`), rendered).toBeVisible({ timeout: 30000 });
    await onShown?.();
    const quote = (await page.getByTestId(`payment-translation-quote-${key}`).innerText()).trim();
    const signed = (await page.getByTestId(`payment-translation-amount-${key}`).inputValue()).trim();
    return { quote, signed };
}

/** In the open funding panel, the party picks `token` and authorizes it. */
export async function pickFundingToken(page: Page, token: Hex): Promise<void> {
    await page.getByTestId(`funding-token-option-${token.toLowerCase()}`).click();
    await authorizeFundingToken(page);
}

/**
 * On the open `/sign` page, the seller funds its bond through a swap from
 * `fundingToken` and authorizes that token. `short` is the chain's word on
 * whether the seller holds less of the order's token than its bond: then the
 * funding panel opened by itself, else the seller opens it. `beforeOpen` reads
 * the page once the toggle says which.
 */
export async function fundBondFromToken(page: Page, fundingToken: Hex, short: boolean, beforeOpen?: () => Promise<void>): Promise<void> {
    const toggle = page.getByTestId('seller-funding-toggle');
    await expect(toggle, short
        ? 'the balance read auto-opened the funding panel (short of the bond)'
        : 'the funding panel stays collapsed when the bond is covered')
        .toHaveText(short ? /Bond from the order's token instead/ : /Fund bond from another token/, { timeout: 30000 });
    await beforeOpen?.();
    if (!short) await toggle.click();
    await page.getByTestId('swap-funding-panel').waitFor({ state: 'visible', timeout: 30000 });
    await pickFundingToken(page, fundingToken);
}

/** `wallet`'s orders page, opened and connected. */
export async function openOrders(page: Page, wallet: Hex): Promise<void> {
    await gotoAsWallet(page, wallet, '/orders?e2e=devnet');
    await page.getByTestId('orders-list').waitFor({ timeout: 30000 });
    await waitForConnected(page);
}

/**
 * The seller accepts the next order waiting on it. With `only`, exactly one
 * order waits: the locators are strict, so a second one fails the step.
 * `onPreview` reads the agreement preview before the seller confirms it.
 * `patience` is how long the card may take to show, `onShown` reads the card
 * once it shows, and `enabled` awaits the accept into being enabled.
 */
export async function acceptNextOrder(page: Page, seller: Hex, { only = false, patience = 30000, onShown, enabled, onPreview }: {
    only?: boolean;
    patience?: number;
    onShown?: () => Promise<void>;
    enabled?: { within: number; message?: string };
    onPreview?: (modal: Locator) => Promise<void>;
} = {}): Promise<void> {
    await openOrders(page, seller);
    const card = page.getByTestId('order-your-turn-card');
    const accept = page.getByTestId('btn-accept-order');
    await (only ? card : card.first()).waitFor({ state: 'visible', timeout: patience });
    await onShown?.();
    if (enabled) await expect(only ? accept : accept.first(), enabled.message).toBeEnabled({ timeout: enabled.within });
    await (only ? accept : accept.first()).click();
    await confirmPreview(page, onPreview);
}

/**
 * The chain gains one order: `queryCommitted` (a spec's own read of
 * `OrderCommitted`) reaches `before + 1` events. Returns the newest.
 * `message` is the message of that wait, where a spec has its own.
 * `patience` is how long the wait lasts and how often it reads, where a
 * chain confirms slower than the local one.
 */
export async function nextCommitted<E>(
    queryCommitted: () => Promise<readonly E[]>, before: number, message = 'a new OrderCommitted lands on-chain',
    patience: { timeout?: number; intervals?: number[] } = {},
): Promise<E> {
    await expect.poll(async () => (await queryCommitted()).length, { timeout: 60000, ...patience, message }).toBe(before + 1);
    const events = await queryCommitted();
    return events[events.length - 1];
}

/** The transaction that committed the order `event` names succeeded, read from its receipt, and the order is noted on the test. `label` opens both, where a spec names the seller. Returns the receipt. */
export async function expectCommitSucceeded(
    event: { transactionHash: Hex; args: { orderHash?: string; payment?: bigint; runningTotal?: bigint } }, label?: string,
) {
    const receipt = await localPublicClient().getTransactionReceipt({ hash: event.transactionHash });
    expect(receipt.status, `${label === undefined ? 'the' : `${label}'s`} commit transaction succeeded`).toBe('success');
    test.info().annotations.push({
        type: 'OrderCommitted',
        description: `${label === undefined ? '' : `${label}: `}order=${event.args.orderHash} payment=${event.args.payment} runningTotal=${event.args.runningTotal} tx=${receipt.transactionHash} block=${receipt.blockNumber} gasUsed=${receipt.gasUsed}`,
    });
    return receipt;
}

/**
 * The seller `seller` accepts the order waiting on it (`accept` is what
 * `acceptNextOrder` takes), and the chain gains it: `buyer`'s `OrderCommitted`
 * events, `before` of them when the buyer set out, are one more, and the new
 * one was committed against that seller. `against` is the message of that
 * last check, and `landed` that of the wait for the event. Returns the event.
 */
export async function acceptCommitted(
    page: Page, buyer: Hex, seller: Hex, before: number, against: string,
    { landed, ...accept }: NonNullable<Parameters<typeof acceptNextOrder>[2]> & { landed?: string } = {},
) {
    await acceptNextOrder(page, seller, accept);
    const event = await nextCommitted(() => committedOrders(buyer), before, landed);
    expect(event.args.seller?.toLowerCase(), against).toBe(seller.toLowerCase());
    return event;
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
    const event = await nextCommitted(queryCommitted, before, `${label}'s accept lands OrderCommitted on-chain`);
    await expectCommitSucceeded(event, label);
    expect(event.args.seller?.toLowerCase(), `${label}'s order committed against ${label}`)
        .toBe(seller.toLowerCase());
    return event;
}

/**
 * A scenario's accept by label: `acceptOrderAs` over the orders `buyer` committed,
 * so each commit transaction succeeded and the order was committed against that
 * seller, both read out of band.
 */
export function orderAcceptor(page: Page, buyer: Hex) {
    return (seller: Hex, label: string) => acceptOrderAs(page, seller, label, () => committedOrders(buyer));
}

/** The order page of the process `processId`, opened as `wallet` and connected. The page has `timeout` to render the order. */
export async function openOrderPage(page: Page, wallet: Hex, processId: string, query = 'e2e=devnet', timeout = 30000): Promise<void> {
    await gotoAsWallet(page, wallet, `/orders/view?process=${processId}&${query}`);
    await page.getByTestId('order-timeline-view').waitFor({ timeout });
    await waitForConnected(page);
}

/** What a spec says of its own resolve where the step's words do not fit it. */
interface ResolveWords {
    /** The message of the check that the resolve is offered and enabled. */
    canResolve?: string;
    /** The message of the wait for `ProcessResolved`. */
    landed?: string;
}

/**
 * On the open order page, the buyer clicks the resolve once the page shows it
 * and offers it enabled. `canResolve` is the message of that check;
 * `patience` is how long each of the two waits lasts.
 */
export async function clickResolve(page: Page, canResolve: string, patience = 30000): Promise<void> {
    const resolveBtn = page.getByTestId('capability-execute-resolve-process');
    await resolveBtn.waitFor({ state: 'visible', timeout: patience });
    await expect(resolveBtn, canResolve).toBeEnabled({ timeout: patience });
    await resolveBtn.click();
}

/**
 * On the open order page of `processId`, the buyer resolves the process: the
 * chain gains one resolution by that buyer, and exactly one of that process.
 */
export async function resolveOpenProcess(page: Page, buyer: Hex, processId: string, {
    canResolve = 'the buyer can resolve the active process', landed = 'ProcessResolved lands on-chain',
}: ResolveWords = {}): Promise<void> {
    const before = (await resolvedProcesses(buyer)).length;
    await clickResolve(page, canResolve);
    await expect.poll(async () => (await resolvedProcesses(buyer)).length, { timeout: 60000, message: landed }).toBe(before + 1);
    expect(
        (await resolvedProcesses(buyer)).filter((e) => e.args.processId?.toLowerCase() === processId.toLowerCase()),
        'exactly one ProcessResolved for the process',
    ).toHaveLength(1);
}

/** The buyer opens the process's page (under `query`) and resolves it; the chain gains that resolution. */
export async function resolveProcess(page: Page, buyer: Hex, processId: string, { query, ...words }: ResolveWords & { query?: string } = {}): Promise<void> {
    await openOrderPage(page, buyer, processId, query);
    await resolveOpenProcess(page, buyer, processId, words);
}

/**
 * On the open order page, the seller takes the ladder stage `stage` that the
 * rail's button `attest` offers, and the timeline shows it `times` times:
 * more than once where another order of the process took the same stage.
 */
export async function takeLadderStage(page: Page, attest: Locator, stage: string, label: string, times = 1): Promise<void> {
    await expect(attest, `the rail offers ${label}'s next stage: "${stage}"`)
        .toContainText(stage, { timeout: 30000 });
    await expect(attest).toBeEnabled({ timeout: 30000 });
    await attest.click();
    const landed = page.getByTestId('order-timeline').getByText(stage);
    await expect(landed, `"${stage}" lands on the timeline`).toHaveCount(times, { timeout: 60000 });
    await expect(landed.first()).toBeVisible();
}

/**
 * On the open order page, the seller walks `stages` of the ladder of the
 * clause `clauseKey` on the capability rail: each stage offered, executed, and
 * landed on the timeline. Returns the rail's buttons for that clause.
 */
export async function walkLadderStages(page: Page, clauseKey: Hex, stages: readonly string[], label: string): Promise<Locator> {
    const ladderBtn = page.locator(
        `[data-testid="capability-execute-submit-clause-attestation"][data-clause-key="${clauseKey}"]`,
    );
    for (const stage of stages) await takeLadderStage(page, ladderBtn.first(), stage, label);
    return ladderBtn;
}

/** The rail's card for the witness of the clause `clauseKey`, on the open order page. */
export const witnessCapability = (page: Page, clauseKey: Hex): Locator =>
    page.locator(`[data-testid="capability-submit-clause-attestation"][data-clause-key="${clauseKey}"]`);

/** The control of the field `field` in the witness form of the clause `clauseKey` (`capability-input-<clauseKey>-<field>[-<option>]`). */
export const witnessInput = (page: Page, clauseKey: Hex, field: string): Locator =>
    page.getByTestId(`capability-input-${clauseKey}-${field}`);

/** The button that files the witness, inside the rail card `capability`; given the page, every such button on it. */
export const witnessExecute = (capability: Locator | Page): Locator =>
    capability.getByTestId('capability-execute-submit-clause-attestation');

/**
 * A witness filed through `capability` lands on the timeline: the row of its
 * `stage` appears, labeled by the clause spec's `title`, and the capability
 * stays offered, since a witness is repeatable while the order is unresolved.
 */
export async function expectWitnessLanded(page: Page, capability: Locator, stage: number, title: string): Promise<void> {
    const row = page.getByTestId(`timeline-event-stage-${stage}`).first();
    await expect(row, 'the witness attestation lands on the timeline').toBeVisible({ timeout: 60000 });
    await expect(row, 'the row is labeled by the spec title').toContainText(title);
    await expect(capability, 'the witness capability remains offered after filing (repeatable while unresolved)')
        .toBeVisible({ timeout: 15000 });
}

/** On the open audit page, the rows of the cash-flow log: the line table of the process's consolidated statement. */
export const auditCashflowRows = (page: Page): Locator =>
    page.locator('[data-testid="document-lines-financial-statements-process"] tbody tr');

/** The audit page of the process `processId`, opened and connected: as `wallet` when one is named, else as the wallet the page is on. */
export async function openAudit(page: Page, processId: string, wallet?: Hex): Promise<void> {
    const path = `/audit/view?process=${processId}&e2e=devnet`;
    await (wallet === undefined ? page.goto(path, { waitUntil: 'domcontentloaded' }) : gotoAsWallet(page, wallet, path));
    await page.getByTestId('audit-page').waitFor({ timeout: 30000 });
    await waitForConnected(page);
}

/** The audit page of the process `processId` renders its financials and the consolidated statement; `wallet` as `openAudit` takes it. */
export async function openAuditFinancials(page: Page, processId: string, wallet?: Hex): Promise<void> {
    await openAudit(page, processId, wallet);
    await expect(
        page.getByTestId('financials-view'),
        'the audit package renders the process financials',
    ).toBeVisible({ timeout: 30000 });
    await expect(
        page.getByTestId('document-financial-statements-process'),
        'the consolidated financial statement renders',
    ).toBeVisible({ timeout: 30000 });
}

/** The statements document of each seller, on the open audit page. */
export const sellerStatements = (page: Page): Locator => page.getByTestId('document-financial-statements-seller');

/** The open audit page's clause evidence, once it is rendered. */
export async function auditEvidence(page: Page): Promise<Locator> {
    const evidence = page.getByTestId('audit-clause-evidence');
    await evidence.waitFor({ state: 'visible', timeout: 30000 });
    return evidence;
}

/** The audit page of the process `processId`, opened as `openAudit` opens it, with its clause evidence rendered. Returns the evidence. */
export async function openAuditEvidence(page: Page, processId: string, wallet?: Hex): Promise<Locator> {
    await openAudit(page, processId, wallet);
    return auditEvidence(page);
}

/** The audit's clause evidence `evidence` shows a leaf under each of `titles`. */
export async function expectEvidenceLeaves(evidence: Locator, titles: readonly string[]): Promise<void> {
    for (const title of titles) {
        // A title shows once under each order that committed or attested it,
        // so any one of them is the leaf.
        await expect(evidence.getByText(title).first(), `the "${title}" evidence leaf surfaces in the audit`).toBeVisible({ timeout: 30000 });
    }
}

/** The audit page's verifier recomputes a merkle root from the agreement's text, and it is the committed `checkoutHash`. `matches` is the message of that last check, where a spec has its own. */
export async function verifyAgreementOnAudit(
    page: Page, agreementJson: string, checkoutHash: Hex, matches = 'the recomputed root over every leaf matches the on-chain checkoutHash',
): Promise<void> {
    await page.getByTestId('verify-mode-agreement').click();
    await page.getByTestId('verify-agreement-input').fill(agreementJson);
    await page.getByTestId('verify-agreement-expected').fill(checkoutHash);
    await expect(
        page.getByTestId('verify-result-computed'),
        'the audit recomputes a merkle root from the IPFS agreement',
    ).toBeVisible({ timeout: 15000 });
    await expect(
        page.getByTestId('verify-result-status'),
        matches,
    ).toHaveText(/Matches expected hash/, { timeout: 15000 });
}

/** `member`'s published profile binds the design `slug`, and designates `coSellers` in it where named (as `fillCoSellers` takes them): its editor adds the binding when it is not there. */
export async function ensureDesignBound(page: Page, member: Hex, slug: string, lands = "the member's binding lands", coSellers: Record<Hex, readonly Hex[]> = {}): Promise<Hex> {
    const hash = await anchoredProcessDesignHash(slug);
    const bound = async () => {
        const binding = (await memberProfileBindings(member)).find((b) => isBindingOf(b, hash));
        return !!binding && Object.entries(coSellers).every(([clauseKey, addresses]) => addresses.every((address) => designates(binding, clauseKey, address)));
    };
    if (!(await bound())) {
        await gotoAsWallet(page, member, '/members/edit/processes?e2e=devnet');
        await checkDesignRow(page, slug);
        if (Object.keys(coSellers).length > 0) await fillCoSellers(page, slug, coSellers);
        await page.getByRole('button', { name: 'Save changes' }).click();
    }
    await expect.poll(bound, { timeout: 60000, message: lands }).toBe(true);
    return hash;
}

/** `member` holds a live registration: with none, it registers under a profile of `profile`'s name and specialty, and locks the deposit. */
export async function ensureRegisteredMember(member: PrivateKeyAccount, profile: { name: string; specialty: string }): Promise<void> {
    if (await isRegisteredMember(member.address)) return;
    const registry = membersRegistryAddress();
    const { uri } = await pinJSONToIPFS({ subjectAddress: member.address, ...profile });
    await sendAs(member, { address: registry, abi: MEMBERS_REGISTRY_ABI, functionName: 'register', args: [uri] }, await registrationDeposit(registry));
}

/** The delivery design exists, authored when the chain holds none, and `merchant`'s published profile binds it. */
export async function ensureDeliveryBound(page: Page, merchant: Hex): Promise<{ deliverySlug: string; deliveryHash: Hex }> {
    const deliverySlug = await ensureDeliveryProcessDesign(page);
    return { deliverySlug, deliveryHash: await ensureDesignBound(page, merchant, deliverySlug) };
}

/** Whether `binding` names a co-seller for the clause `clauseKey`: `address` when one is given, else anyone. */
export function designates(
    binding: { coSellerBindings?: readonly { clauseKey: string; addresses: readonly string[] }[] } | undefined, clauseKey: string, address?: string,
): boolean {
    return (binding?.coSellerBindings ?? []).some((cb) => cb.clauseKey.toLowerCase() === clauseKey.toLowerCase()
        && (address === undefined || cb.addresses.some((a) => a.toLowerCase() === address.toLowerCase())));
}

/** `merchant`'s binding of the delivery design names no courier, read from its pinned profile. */
export async function expectNoCourierDesignated(merchant: Hex, deliveryHash: Hex, message: string): Promise<void> {
    const binding = (await memberProfileBindings(merchant)).find((b) => isBindingOf(b, deliveryHash));
    // A profile that cannot be read binds nothing, and nothing designates no one: the binding has to be there first.
    expect(binding, `${message}: the merchant's profile binds the delivery design`).toBeDefined();
    expect(designates(binding, deliveryClauseKeys().courier), message).toBe(false);
}

/** The race panel's rows for `candidates`, once the buyer's drafts went out: the first within a minute, the others soon after. */
export async function raceCandidateRows(page: Page, candidates: readonly Hex[]): Promise<Locator[]> {
    const rows = candidates.map((candidate) => page.getByTestId(`race-candidate-${candidate.toLowerCase()}`));
    for (const [i, row] of rows.entries()) await row.waitFor({ state: 'visible', timeout: i === 0 ? 60000 : 15000 });
    return rows;
}

/**
 * The buyer opens the merchant's checkout under the design `slug`, whose
 * courier order no one is bound to, fills the delivery's particulars (each
 * draft carries them) and sends the drafts out. `onOffered` reads the checkout
 * once the race panel shows; `start` sends the drafts, by the race's own
 * button unless a spec asks for quotes. Returns the rows of `candidates`.
 */
export async function openRace(page: Page, { buyer, merchant, slug, candidates, onOffered, start = () => page.getByTestId('race-start').click() }: {
    buyer: Hex;
    merchant: Hex;
    slug: string;
    candidates: readonly Hex[];
    onOffered?: () => Promise<void>;
    start?: () => Promise<void>;
}): Promise<Locator[]> {
    await openCheckout(page, buyer, merchant);
    expect(await chooseMethod(page, slug), 'the order runs under the delivery process design').toBe(slug);
    await expect(page.getByTestId('race-panel'), 'the race panel renders').toBeVisible({ timeout: 30000 });
    await onOffered?.();
    await fillDeliveryCheckout(page);
    await start();
    return raceCandidateRows(page, candidates);
}

/** The answer of the candidate whose row is `row` reaches the buyer's panel. */
export async function expectReplied(row: Locator, message: string, timeout = 60000): Promise<void> {
    await expect.poll(async () => row.getAttribute('data-replied'), { timeout, message }).toBe('true');
}

/**
 * A candidate answers the draft sent to it, on its own `/sign` in a new tab of
 * `page`'s context: it authorizes its bond where asked, presses its act
 * (`actTestId`: the counter-sign and return, or the quote), confirms the
 * preview, and the page says the answer went back. `beforeAct` reads or fills
 * the tab once the act is offered. Returns the tab.
 */
export async function answerDraftInTab(page: Page, candidate: Hex, actTestId: string, { message, beforeAct }: {
    /** The message of the check that the page offers the authorization or the act. */
    message?: string;
    beforeAct?: (tab: Page) => Promise<void>;
} = {}): Promise<Page> {
    const tab = await newWalletPage(page.context());
    await openSign(tab, candidate);
    // The wallet-wide listener replays the bus; the party filter surfaces
    // exactly this candidate's draft.
    await tab.getByTestId('agreement-review').waitFor({ state: 'visible', timeout: 60000 });
    await counterSign(tab, { actTestId, message, beforeAct: beforeAct && (() => beforeAct(tab)) });
    await tab.getByTestId('sign-offer-returned').waitFor({ state: 'visible', timeout: 60000 });
    return tab;
}

/** The buyer closes the race on the answers it has, and the panel names `winner` as the winner. */
export async function closeRace(page: Page, winner: Hex, message: string): Promise<void> {
    await page.getByTestId('race-select-now').click();
    const won = page.getByTestId('race-winner');
    await won.waitFor({ state: 'visible', timeout: 15000 });
    expect((await won.getAttribute('data-seller'))!.toLowerCase(), message).toBe(winner.toLowerCase());
}

/**
 * The seller sends the chain the order signed by both that waits in its
 * "Ready to submit" lane. With `only`, exactly one waits: the locators are
 * strict. `onPreview` reads the commit preview before the seller confirms it.
 */
export async function submitReadyOrder(page: Page, seller: Hex, { only = false, onPreview }: {
    only?: boolean;
    onPreview?: (modal: Locator) => Promise<void>;
} = {}): Promise<void> {
    await openOrders(page, seller);
    await page.getByTestId('orders-ready-section').waitFor({ state: 'visible', timeout: 60000 });
    const card = page.getByTestId('order-ready-to-submit-card');
    const submit = page.getByTestId('btn-submit-ready-order');
    await (only ? card : card.first()).waitFor({ state: 'visible', timeout: 60000 });
    await (only ? submit : submit.first()).click();
    await confirmPreview(page, onPreview);
}

/**
 * The checkout's method row renders, and where the seller offers a choice the
 * buyer chooses the design `slug`. Returns the slug the order runs under: the
 * one chosen, or the one the row states when the seller binds a single design.
 */
export async function chooseMethod(page: Page, slug: string): Promise<string | null> {
    const methodSelect = page.getByTestId('select-method');
    await expect(methodSelect.or(page.getByTestId('method-static')), 'the method row renders').toBeVisible({ timeout: 30000 });
    // The select's option values and the static row's data-method are slugs.
    return (await methodSelect.isVisible().catch(() => false))
        ? (await methodSelect.selectOption(slug))[0]
        : page.getByTestId('method-static').getAttribute('data-method');
}

/**
 * A seller registered with a catalog of one item, paid in the local chain's
 * token, its profile binding the design `processDesignHash`, the co-sellers
 * `coSellerBindings` names, none by default, and the `paths` it accepts
 * orders on, the direct one alone by default. Returns the address of the
 * catalog it pinned.
 */
export async function seedOneItemSeller(walletKey: Hex, listing: {
    name: string;
    description: string;
    item: { id: string; name: string; description: string; price: string; category: string; image?: string };
    bindingId: string;
    processDesignHash: Hex;
    coSellerBindings?: Array<{ clauseKey: string; addresses: string[] }>;
    paths?: Array<'direct' | 'batch'>;
    extra?: Partial<SeedMemberProfile>;
}): Promise<string> {
    const token = readLocalDeploymentConfig().tokenAddress as Hex;
    const { address } = privateKeyToAccount(walletKey);
    const { uri: catalogURI } = await pinJSONToIPFS({
        subjectAddress: address,
        version: '1.0.0',
        unitSystem: 'metric' as const,
        items: [{ ...listing.item, available: true }],
    });
    await seedRegisteredMember({
        walletKey,
        profile: {
            name: listing.name,
            description: listing.description,
            catalogURI,
            acceptedTokens: [{ address: token, symbol: await tokenSymbol(token), chainId: LOCAL_ANVIL.id }],
            defaultTokenAddress: token,
            processDesignBindings: [{
                bindingId: listing.bindingId, subjectAddress: address, processDesignHash: listing.processDesignHash,
                coSellerBindings: listing.coSellerBindings ?? [], paths: listing.paths,
            }],
            ...listing.extra,
        },
    });
    return catalogURI;
}

/**
 * The wallet of `walletKey` is a seller bound to the listing's design: when its
 * pinned profile does not bind it yet, the listing is seeded and the binding
 * polled for, with `message` naming the seller. Returns the wallet's address.
 */
export async function ensureBoundSeller(walletKey: Hex, listing: Parameters<typeof seedOneItemSeller>[1], message: string): Promise<Hex> {
    const { address } = privateKeyToAccount(walletKey);
    const bound = () => profileBinds(address, listing.processDesignHash);
    if (!(await bound())) {
        await seedOneItemSeller(walletKey, listing);
        await expect.poll(bound, { timeout: 60000, message }).toBe(true);
    }
    return address;
}

/** A courier registered with one delivery item at `price`, bound to the design `processDesignHash`. */
export async function seedCourier(walletKey: Hex, name: string, price: string, processDesignHash: Hex, extra: Partial<SeedMemberProfile> = {}): Promise<void> {
    const tag = privateKeyToAccount(walletKey).address.slice(2, 8).toLowerCase();
    await seedOneItemSeller(walletKey, {
        name,
        description: 'Courier seeded for the market-formation specs',
        item: { id: `race-delivery-${tag}`, name: 'Raced delivery', description: `Posted delivery rate (${price} MOCK)`, price, category: 'delivery', image: '🚲' },
        bindingId: `race-binding-${tag}`,
        processDesignHash,
        extra,
    });
}

/**
 * Two couriers stand ready to answer one order of the design `processDesignHash`, each registered at its posted
 * price: they and the buyer hold tokens, the balances of the buyer, the merchant and both couriers are read before
 * any bond moves, and the merchant's and the couriers' sealing keys are published in the page's browser.
 */
export async function readyTwoCouriers(page: Page, race: {
    buyer: Hex; merchant: Hex; processDesignHash: Hex;
    cheap: { key: Hex; price: string }; dear: { key: Hex; price: string };
}) {
    const { buyer, merchant, processDesignHash, cheap, dear } = race;
    await seedCourier(cheap.key, 'Race Courier (cheap)', cheap.price, processDesignHash);
    await seedCourier(dear.key, 'Race Courier (dear)', dear.price, processDesignHash);
    // The deploy's mint funds only anvil's first wallets; the mock token's mint is open.
    const [winner, loser] = [cheap, dear].map(({ key }) => privateKeyToAccount(key).address);
    await mintTestTokens([buyer, winner, loser], parseUnits('1000', 18));
    const queryCommitted = () => committedOrders(buyer);
    const committedBefore = (await queryCommitted()).length;
    const balances = await processBalances(buyer, { 'the merchant': merchant, 'the winning courier': winner, 'the losing courier': loser });
    await publishSealingKeys(page, [merchant, winner, loser]);
    return { queryCommitted, committedBefore, balances };
}

/**
 * A spec's own buyer and seller, from its two keys: funded, and signed for in
 * `page`'s browser with the buyer as the default account. The seller lists
 * one digital item, accepts the local chain's token, and binds the seeded single-order process design; its pinned
 * profile is read back to hold that binding.
 */
export async function seedSingleOrderTrade(page: Page, keys: { buyer: Hex; seller: Hex }, listing: {
    sellerName: string;
    /** The spec's file name, stated in the seller's description. */
    seededBy: string;
    item: { id: string; name: string; description: string; price: string };
    bindingId: string;
}): Promise<{ buyer: PrivateKeyAccount; seller: PrivateKeyAccount; processDesignHash: Hex }> {
    const buyer = privateKeyToAccount(keys.buyer);
    const seller = privateKeyToAccount(keys.seller);
    await fundAndAttach(page, [buyer, seller]);
    const { blank } = await discoverSeedProcessDesigns();
    expect(blank, 'a single-order process design is registered (run populate-test-data)').toBeTruthy();
    const processDesignHash = blank!.processDesignHash;
    await seedOneItemSeller(keys.seller, {
        name: listing.sellerName,
        description: `seeded by ${listing.seededBy}`,
        item: { ...listing.item, category: 'digital' },
        bindingId: listing.bindingId,
        processDesignHash,
    });
    expect(
        await profileBinds(seller.address, processDesignHash),
        'the seller\'s pinned profile binds the process design',
    ).toBe(true);
    return { buyer, seller, processDesignHash };
}

/** A seller the rate-priced trade onboards through the wizard: what `onboardSeller` takes, less the design and the designation the step sets. */
type RateTradeSeller = Omit<Parameters<typeof onboardSeller>[1], 'slugs' | 'designate'>;

/**
 * A two-order trade whose second order is priced by rate, up to the buyer's
 * signature. The design is drawn when the chain holds none; the lead binds it
 * and designates the provider, and the provider lists its item by rate, each
 * through the wizard when its pinned profile does not say so yet. The buyer
 * opens the lead's checkout, fills what the rate is measured over, reads the
 * derivation and the total, signs both orders and sends them.
 */
export async function signRatePricedOrder(page: Page, trade: {
    buyer: Hex;
    /** What the drawn order composes beside commerce: the ladder the lead designates by, then the clause the quantity is read from.
     *  The design is found among the anchored ones by this shape: a process design holds no value that could name it. */
    clauses: readonly [Hex, Hex];
    designText: Parameters<typeof reviewDraft>[1];
    lead: RateTradeSeller;
    /** Its `product.rate` names the unit the rate is per. */
    provider: RateTradeSeller & { product: { rate: { unit: string; source: string } } };
    /** The buyer's fills on the open checkout: what the quantity is measured over. */
    fill: () => Promise<void>;
    /** The quantity the derivation bills. */
    billed: number;
    /** The total the checkout states. */
    total: bigint;
    messages: { designFound: string; leadBound: string; providerBound: string; rateOnPage: string; billed: string; total: string };
}): Promise<void> {
    const { buyer, lead, provider, messages } = trade;
    const [processClause, quantityClause] = trade.clauses;
    const unit = provider.product.rate.unit;

    // The canvas steps run only when the chain does not hold the design yet;
    // the check after them runs on every run. Design time is structural: the
    // clauses are selected here, and their values are the buyer's, at checkout.
    // Two agreements: the rate-priced one composes commerce, the ladder and
    // the quantity clause and nothing more; the lead's composes commerce alone.
    const findDesign = async (): Promise<string | undefined> => (await discoverAnchoredProcessDesigns()).find((design) => {
        if (design.agreements.length !== 2) return false;
        const keysets = design.agreements.map((entry) => Object.keys(entry.clauses ?? {}));
        const priced = keysets.find((keys) => keys.includes(processClause) && keys.includes(quantityClause));
        const leading = keysets.find((keys) => !keys.includes(processClause));
        return !!priced && priced.length === 3 && !!leading && leading.length === 1;
    })?.slug;
    const slug = await findOrAuthor(findDesign, async () => {
        await drawTwoOrderDesign(page);
        await registryClause(page, processClause).check();
        await registryClause(page, quantityClause).check();
        return publishOrAdoptReviewed(page, await reviewDraft(page, trade.designText));
    }, messages.designFound);
    const processDesignHash = await anchoredProcessDesignHash(slug);

    const leadConformant = async () => designates(
        (await memberProfileBindings(lead.wallet)).find((b) => isBindingOf(b, processDesignHash)), processClause, provider.wallet,
    );
    if (!(await leadConformant())) {
        await onboardSeller(page, { ...lead, slugs: [slug], designate: { clauseKey: processClause, coSeller: provider.wallet } });
    }
    await expect.poll(leadConformant, { timeout: 60000, message: messages.leadBound }).toBe(true);
    const providerBound = () => profileBinds(provider.wallet, processDesignHash);
    if (!(await providerBound())) await onboardSeller(page, { ...provider, slugs: [slug] });
    await expect.poll(providerBound, { timeout: 60000, message: messages.providerBound }).toBe(true);

    // Every order goes sealed to its recipient's published key.
    await publishSealingKeys(page, [lead.wallet, provider.wallet]);
    // The provider's public page reads the item as a rate, not a price.
    await openSellerPage(page, buyer, provider.wallet);
    await expect(page.getByText(`/ ${unit}`).first(), messages.rateOnPage).toBeVisible({ timeout: 30000 });

    // The buyer orders from the lead; the rate-priced order derives live,
    // shown before anything is signed.
    await openCheckout(page, buyer, lead.wallet);
    await waitForConnected(page);
    await expect(contributorBreakdown(page), 'checkout shows the two-contributor P&L')
        .toBeVisible({ timeout: 30000 });
    await trade.fill();
    const derivation = page.locator('[data-testid^="rate-derivation-"]');
    await expect(derivation, 'the rate derivation surfaces in the P&L').toBeVisible({ timeout: 30000 });
    await expect(derivation, messages.billed).toContainText(`billed ${trade.billed}`);
    await expect(derivation, 'the per-unit rate is named').toContainText(`/${unit}`);
    await expect(page.getByTestId('cart-kit-total'), messages.total)
        .toHaveText(new RegExp(`^${formatEther(trade.total).replace('.', '\\.')}0*$`), { timeout: 15000 });

    // The buyer signs both orders through the standard gate and sends them.
    await placeOrder(page);
    await confirmAgreementPreviews(page, 2);
    await sendSealed(page, 'the signed root is relayed to the lead');
}

/**
 * How much each wallet's balance of `token` moved since the read made here,
 * or since the block `sinceBlock`. A difference, so what earlier runs left on
 * a persistent chain does not matter, and gas is paid in the chain's own token.
 */
async function balancesMoved(token: Hex, wallets: readonly Hex[], sinceBlock?: bigint): Promise<(who: Hex) => Promise<bigint>> {
    const key = (who: Hex) => who.toLowerCase();
    const start = new Map(await Promise.all(wallets.map(async (who) => [key(who), await tokenBalance(token, who, sinceBlock)] as const)));
    return async (who) => (await tokenBalance(token, who)) - start.get(key(who))!;
}

/** Where a trade's bonds are held (the Core unless a spec trades on the batch path), and the block its balances are read since (now, unless named). */
interface BondsHeld { holder?: Hex; sinceBlock?: bigint }

/** What a commit's event says of the order, as far as its bonds go. */
type BondedOrder = { seller?: Hex; runningTotal?: bigint; payment?: bigint };

/**
 * The buyer's, the seller's and the Core's balance of `token` as a trade
 * starts, and what the contract that holds the bonds has moved since.
 */
export async function tradeBalances(
    buyer: Hex, seller: Hex, token = readLocalDeploymentConfig().tokenAddress as Hex,
    { holder = readLocalDeploymentConfig().figaroCore as Hex, sinceBlock }: BondsHeld = {},
) {
    const moved = await balancesMoved(token, [buyer, seller, holder], sinceBlock);
    return {
        /** The order's commit locked both bonds. `when` opens each message. */
        async expectBonded(order: BondedOrder, when = ''): Promise<void> {
            const { buyerBond, sellerBond } = calculateBonds(order.runningTotal!, order.payment!);
            expect(-await moved(buyer), `${when}buyer balance decreased by the buyer bond`).toBe(buyerBond);
            expect(-await moved(seller), `${when}seller balance decreased by the seller bond`).toBe(sellerBond);
            expect(await moved(holder), `${when}the escrow increased by both bonds`).toBe(buyerBond + sellerBond);
        },
        /** The resolve returned the bonds and paid the seller. `when` opens each message. */
        async expectSettled(payment: bigint, when = ''): Promise<void> {
            expect(-await moved(buyer), `${when}buyer net paid exactly the payment`).toBe(payment);
            expect(await moved(seller), `${when}seller net earned exactly the payment`).toBe(payment);
            expect(await moved(holder), `${when}the escrow returned to its baseline`).toBe(0n);
        },
        /** Nothing was committed: no balance moved. */
        async expectUnmoved(): Promise<void> {
            expect(await moved(buyer), 'the buyer bonded nothing').toBe(0n);
            expect(await moved(seller), 'the seller bonded nothing').toBe(0n);
            expect(await moved(holder), 'the escrow holds nothing new').toBe(0n);
        },
    };
}

/**
 * The balances of a process of several orders as it starts: those of the
 * buyer, of each of `sellers` by the name the messages call it, and of the
 * contract that holds the bonds. A seller that commits no order (a candidate
 * that lost a race) is held to an untouched balance.
 */
export async function processBalances(
    buyer: Hex, sellers: Record<string, Hex>,
    { token = readLocalDeploymentConfig().tokenAddress as Hex, holder = readLocalDeploymentConfig().figaroCore as Hex, sinceBlock }: BondsHeld & { token?: Hex } = {},
) {
    const moved = await balancesMoved(token, [buyer, holder, ...Object.values(sellers)], sinceBlock);
    const nameOf = (seller: Hex) => Object.keys(sellers).find((name) => sellers[name].toLowerCase() === seller.toLowerCase())!;
    const paid = new Map<string, bigint>();
    /** What a seller funded through a swap: its bond came from another token and is returned in this one. */
    const swapped = new Map<string, bigint>();
    let buyerBonds = 0n;
    let escrow = 0n;
    const bonded = async (orders: readonly BondedOrder[], fromSwap: boolean): Promise<void> => {
        const locked = new Map<string, bigint>();
        for (const { seller, runningTotal, payment } of orders) {
            const name = nameOf(seller!);
            const { buyerBond, sellerBond } = calculateBonds(runningTotal!, payment!);
            buyerBonds += buyerBond;
            escrow += buyerBond + sellerBond;
            paid.set(name, payment!);
            if (fromSwap) swapped.set(name, sellerBond);
            locked.set(name, fromSwap ? 0n : sellerBond);
        }
        const after = `after ${[...locked.keys()].join(' and ')}`;
        expect(-await moved(buyer), `${after}: the buyer is down by its bonds so far`).toBe(buyerBonds);
        for (const [name, bond] of locked) {
            expect(-await moved(sellers[name]), fromSwap
                ? `${after}: the seller's balance is untouched, since its bond came from the swap`
                : `${after}: ${name} is down by twice the running total through its order`).toBe(bond);
        }
        expect(await moved(holder), `${after}: the escrow holds every bond so far`).toBe(escrow);
    };
    return {
        /** How much `who`'s balance moved since the process started. */
        moved,
        /** The orders committed since the last check locked their bonds, beside every bond before them. */
        expectBonded: (...orders: BondedOrder[]) => bonded(orders, false),
        /** The order's seller funded its bond from another token through the coordinator. */
        expectSwapBonded: (order: BondedOrder) => bonded([order], true),
        /** One resolve closed every order: each seller net earned its payment, the buyer net paid them all, and the escrow is back at its baseline. */
        async expectSettled(): Promise<void> {
            for (const [name, seller] of Object.entries(sellers)) {
                const payment = paid.get(name);
                expect(await moved(seller), payment === undefined
                    ? `${name}, which committed no order, has its balance untouched`
                    : `${name} net earned exactly its payment`).toBe((payment ?? 0n) + (swapped.get(name) ?? 0n));
            }
            expect(-await moved(buyer), 'the buyer net paid exactly the sum of the payments').toBe([...paid.values()].reduce((sum, payment) => sum + payment, 0n));
            expect(await moved(holder), 'the escrow returned to its baseline').toBe(0n);
        },
    };
}

/** What `seller` lets the Core take of the local chain's token, as its accept starts. */
export async function bondAllowance(seller: Hex) {
    const { figaroCore, tokenAddress } = readLocalDeploymentConfig();
    const read = () => tokenAllowance(tokenAddress as Hex, seller, figaroCore as Hex);
    const before = await read();
    return {
        /** No approval was sent since. */
        async expectUntouched(message: string): Promise<void> {
            expect(await read(), message).toBe(before);
        },
        /**
         * The accept approved exactly the seller bond the Core pulled, and the
         * commit spent all of it; or an allowance that already covered the
         * bond was spent down by it and nothing was approved. An unlimited
         * allowance is never spent down (ERC-20 convention).
         */
        async expectSpent(order: BondedOrder): Promise<void> {
            expect(await read(), 'the allowance after the commit is the allowance before less the seller bond, or zero when the flow approved exactly the bond')
                .toBe(spentAllowance(before, calculateBonds(order.runningTotal!, order.payment!).sellerBond));
        },
    };
}
