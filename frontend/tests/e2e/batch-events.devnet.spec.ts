/**
 * batch-events.devnet.spec.ts — a batch-resolved order, read in the app from
 * chain events alone, end to end.
 *
 * Batch and Core are equivalent to a reader: FigaroBatchVerifier emits
 * FigaroCore's own order events for every batched order, and the order
 * readers fold both emitters. No relay is read by the page.
 *
 *   relay    → the sequencer this tree built, started with nothing and
 *              REBUILD_FROM_CHAIN=1, so it rebuilds the state behind the
 *              devnet verifier's root from the chain whatever other specs
 *              settled, and serves only as transport
 *   commit   → an agent for the buyer and one for the seller fund their bonds,
 *              sign one commitment under the verifier's EIP-712 domain and
 *              submit it through the relay; the relay proves and lands it
 *   evidence → OUT OF BAND: the verifier's root moved, the buyer bond left the
 *              buyer (read from the token), and the verifier's OrderCommitted
 *              names the order
 *   fee      → the order fee read back from the landing transaction with the
 *              SDK's `batchOrderFeesPaidIn`: the buyer paid it, and the order
 *              names no process design, so the designer's share and the
 *              DAO's own are two transfers to the DAO and the third is the
 *              founder's; each balance rose by exactly those amounts in that
 *              transaction
 *   attest   → the seller signs an attestation of a process-log clause of the
 *              agreement and the relay lands it; the verifier emits the
 *              `Attestation`, the coordinator emits none
 *   resolve  → the buyer signs the resolution, the relay lands it; the verifier
 *              emits `OrderResolved` and `ProcessResolved`, FigaroCore none
 *   read     → each surface, with no relay endpoint anywhere:
 *              /orders/view lists the batched attestation, tagged batch, and,
 *              with no relay named, offers the buyer of the open process no
 *              resolve and no attestation (the Core does not know the process,
 *              read out of band) and states that it sends nothing, and
 *              the sealed handoff key the buyer's tab held for the order is
 *              purged when the batched resolution lands (useHandoffCleanup);
 *              once the resolution lands, /orders/view reads the order as
 *              completed, with the payment sent and the bond returned;
 *              /audit/view renders the order, its signatures "Proved in a
 *              batch", bound to the batch the chain names, and the clause
 *              evidence lists the batched attestation, tagged batch;
 *              /evidence-display lists the commit, the attestation and the
 *              resolution, each tagged batch
 *   payout   → the seller, paid by the batch, splits part of its receipts to
 *              two recipients through a payout-routing contract it names on its
 *              order page; both recipients' balances and its own are read
 *              from the token, out of band
 *
 * Every batch act here is signed in Node, beside the page, and sent with the
 * SDK's `SequencerClient`: this spec reads a batched order. Its twin that
 * makes every act through the page is `relay-transport.devnet.spec.ts`.
 * Out of band it holds the verifier's `OrderCommitted` (seller, payment,
 * running total), the `Attestation` (attester, clause, stage, fingerprint),
 * `OrderResolved` and `ProcessResolved`, and both parties' balances at the
 * commit and after the resolve.
 *
 * A second test commits, the same way, an order that names a registered
 * process design: a designer publishes one through the canvas
 * (`publishProbeAssembly`), the order's agreement names it, and the landing
 * transaction pays the designer, the DAO and the founder, each balance read
 * from the chain.
 *
 * Wallets: keys derived from this spec's name and the role, funded by
 * `fundDevnetWallets` and signed for in the browser through the local-key
 * signer bridge, so no other spec moves their balances.
 *
 * Fails when no relay binary is built, naming the binary and its build
 * command. It is in the Playwright `devnet-relay` project, which the full
 * devnet scope in CI runs after building the binary. Depends on
 * populate-test-data, as every devnet spec does; needs nothing it seeds.
 */
import { test, expect, gotoAsWallet } from './devnet-multi-test';
import { createWalletClient, http, keccak256, maxUint256, parseEther, stringToHex, type Hex, type PublicClient } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { LOCAL_ANVIL, RPC_URL, deployPayoutRoutingStandIn, discoverAnchoredAssemblies, expectOrderFeeSharesReceived, fundDevnetWallets, keyOf, localPublicClient, namePayoutRoutingContract, pinJSONToIPFS, primeRegisteredClauseSpecs, readLocalDeploymentConfig, waitForConnected, agreementUriKey } from './devnet-helpers';
import { attachLocalSigner } from './local-signer';
import { grantAllowance, installAccountCode } from './allowanceWallet';
import { publishProbeAssembly } from './probeAssembly';
import { requireRelayBinary, startRelay } from './relayProcess';
import {
    BATCH_VERIFIER_ABI,
    CORE_ABI,
    ERC20_ABI,
    batchOrderCost,
    batchOrderFeesPaidIn,
    buildCommitment,
    buildDomain,
    buildOrderAgreement,
    buildSignedClauseInclusionProof,
    calculateBonds,
    computeCheckoutHash,
    computeCommitmentProcessId,
    computeOrderHash,
    hashClauseData,
    orderFee,
    orderFeeShares,
    readProcessDesigner,
    RESOLVE_PROCESS_TYPES,
    type Agreement,
    type OrderFeePaid,
    type OrderFeeShare,
    type ProcessDesignerReader,
} from '@figaro-protocol/sdk';
import { ATTEST_SELLER_TYPES, SequencerClient, batchPayment } from '@figaro-protocol/sdk/agent';
import { specSource } from '@/lib/shared/clauseSpecSource';
import { ZERO_ADDRESS } from '@/lib/shared/evm';
import { TEST_TOKEN_ABI, tokenBalance, specKey } from './devnet-steps';

const RELAY_PORT = 3011;

// Keys derived from this spec's name and the role: no anvil index, so no
// other spec moves these balances while this one reads exact differences.
const BUYER = privateKeyToAccount(specKey('batch-events.devnet.spec.ts', 'buyer'));
const SELLER = privateKeyToAccount(specKey('batch-events.devnet.spec.ts', 'seller'));
const RELAY_SIGNER_KEY = specKey('batch-events.devnet.spec.ts', 'relay');
// The second test's own: the designer of the design its order names, and the order's parties.
const DESIGNER = privateKeyToAccount(specKey('batch-events.devnet.spec.ts', 'designer'));
const DESIGN_BUYER = privateKeyToAccount(specKey('batch-events.devnet.spec.ts', 'design-buyer'));
const DESIGN_SELLER = privateKeyToAccount(specKey('batch-events.devnet.spec.ts', 'design-seller'));

const PAYMENT = 1n * 10n ** 18n;

/** The order fee the commit of `orderHash` paid, read back from the transaction that
 *  landed its batch as the reports read it (`batchOrderFeesPaidIn`), with that
 *  transaction's hash. The fee is the order fee, of an order that opens its process,
 *  at one base fee: the one the relay planned at. */
async function orderFeeReadBack(publicClient: PublicClient, verifier: Hex, orderHash: Hex): Promise<{ paid: OrderFeePaid; landingHash: Hex }> {
    const [committed] = await publicClient.getContractEvents({
        address: verifier, abi: BATCH_VERIFIER_ABI, eventName: 'OrderCommitted', args: { orderHash }, fromBlock: 0n,
    });
    const landingHash = committed.transactionHash;
    const landing = await publicClient.getTransaction({ hash: landingHash });
    const batchCommits = (await publicClient.getContractEvents({
        address: verifier, abi: BATCH_VERIFIER_ABI, eventName: 'OrderCommitted', fromBlock: committed.blockNumber, toBlock: committed.blockNumber,
    })).filter((log) => log.transactionHash === landingHash);
    const read = batchOrderFeesPaidIn(landing, verifier, batchCommits.map((log) => ({ buyer: log.args.buyer!, seller: log.args.seller! })));
    if (!read || !('fees' in read)) throw new Error(`the landing transaction ${landingHash} is not read as a relay's: ${read?.unread ?? 'it carries no payment'}`);
    const paid = read.fees[batchCommits.findIndex((log) => log.args.orderHash === orderHash)];
    const plannedBaseFee = paid.fee / orderFee(true, 1n);
    expect(plannedBaseFee > 0n && paid.fee === orderFee(true, plannedBaseFee), 'the fee is the order fee at one base fee').toBe(true);
    return { paid, landingHash };
}

/** Transfers, or shares, as addresses in lower case and amounts, in their order. */
const paidTo = (transfers: readonly { to: string; value: bigint }[]) => transfers.map((t) => ({ to: t.to.toLowerCase(), value: t.value }));

// The batch path's typed data (the verifier's EIP-712 domain) is the SDK's
// (`RESOLVE_PROCESS_TYPES`, `ATTEST_SELLER_TYPES`): the signature replaces
// msg.sender, as the direct path's caller does.

test.describe('BATCH EVENTS — a batch-resolved order renders from chain events alone (devnet)', () => {
    test.setTimeout(900_000);

    test('one order signed beside the page and sent through a relay rebuilt from the chain, attested and resolved in batches: the chain names each, and every surface shows it tagged batch', async ({ page }) => {
        requireRelayBinary();

        const config = readLocalDeploymentConfig();
        const verifier = config.batchVerifier as Hex;
        const token = config.tokenAddress as Hex;
        expect(verifier, 'the devnet names its batch verifier').toMatch(/^0x[0-9a-fA-F]{40}$/);
        const publicClient = localPublicClient();
        await fundDevnetWallets([BUYER.address, SELLER.address, privateKeyToAccount(RELAY_SIGNER_KEY).address]);
        await attachLocalSigner(page.context(), {
            accounts: [BUYER, SELLER], chain: LOCAL_ANVIL, rpcUrl: RPC_URL, defaultAccount: BUYER.address,
        });
        const wallet = (account: typeof BUYER) => createWalletClient({ account, chain: LOCAL_ANVIL, transport: http(RPC_URL) });
        const balanceOf = (who: Hex) => tokenBalance(token, who);
        const chainRoot = () => publicClient.readContract({ address: verifier, abi: BATCH_VERIFIER_ABI, functionName: 'stateRoot' }) as Promise<Hex>;

        // ── The relay: started with nothing, rebuilt from the chain (`startRelay`). ──
        const relay = await startRelay({ port: RELAY_PORT, signerKey: RELAY_SIGNER_KEY, scratchPrefix: 'figaro-batch-events-' });

        try {
            const client = new SequencerClient({ url: relay.url });
            const settledBefore = (await client.status()).batches_settled;
            const rootBefore = await chainRoot();

            // ── Both agents fund their bonds on the devnet token. ──
            const bonds = calculateBonds(PAYMENT, PAYMENT);
            const send = async (who: typeof BUYER, args: Parameters<ReturnType<typeof wallet>['writeContract']>[0]) =>
                publicClient.waitForTransactionReceipt({ hash: await wallet(who).writeContract(args) });
            await send(BUYER, { address: token, abi: TEST_TOKEN_ABI, functionName: 'mint', args: [BUYER.address, bonds.buyerBond] });
            await send(BUYER, { address: token, abi: TEST_TOKEN_ABI, functionName: 'mint', args: [SELLER.address, bonds.sellerBond] });
            await send(BUYER, { address: token, abi: ERC20_ABI, functionName: 'approve', args: [verifier, bonds.buyerBond] });
            await send(SELLER, { address: token, abi: ERC20_ABI, functionName: 'approve', args: [verifier, bonds.sellerBond] });
            const buyerBefore = await balanceOf(BUYER.address);
            const sellerBefore = await balanceOf(SELLER.address);

            // ── The agreement and the commitment, signed by both, submitted. ──
            await primeRegisteredClauseSpecs();
            const { agreement, checkoutHash } = buildOrderAgreement(BUYER.address, SELLER.address, {
                [keyOf('figaro-commerce')]: {
                    lineItems: [{ itemId: 'batch-events-1', name: 'One batch-resolved order', quantity: 1, unitPrice: PAYMENT.toString() }],
                },
                // A process-log clause: the seller's attestation below names it, and the
                // audit page's clause evidence and the order page's timeline list it.
                [keyOf('figaro-merchant-process')]: {},
            }, specSource());
            const domain = buildDomain(31337, verifier);
            const { commitment, typedData } = buildCommitment({
                processId: `0x${'0'.repeat(64)}` as Hex,
                buyer: BUYER.address,
                seller: SELLER.address,
                token: token,
                payment: PAYMENT,
                runningTotal: PAYMENT,
                checkoutHash,
                salt: BigInt(Date.now()),
                commitDeadline: BigInt((await publicClient.getBlock()).timestamp) + 3600n,
            }, domain);
            const buyerSig = await BUYER.signTypedData(typedData);
            const sellerSig = await SELLER.signTypedData(typedData);
            // The buyer grants the relay's operator what this order costs.
            const quote = await client.quote();
            await installAccountCode(BUYER, LOCAL_ANVIL, RPC_URL);
            const delegation = await grantAllowance(BUYER, quote.operator, batchOrderCost(quote, true).allowance, LOCAL_ANVIL.id, Number(commitment.commitDeadline));
            const submitted = await client.submitCommit(commitment, buyerSig, sellerSig, batchPayment(agreement, delegation));
            expect(typeof submitted.id, 'the relay admits the commit').toBe('number');
            const processId = computeCommitmentProcessId(commitment, 31337, verifier);
            const orderHash = computeOrderHash(commitment, 31337, verifier);

            // ── The batch lands: CHAIN FACTS, read out of band. ──
            await expect.poll(async () => (await client.status()).batches_settled, {
                timeout: 120_000, message: 'the relay lands the batch that carries the commit',
            }).toBeGreaterThanOrEqual(settledBefore + 1);
            expect(await chainRoot(), 'the verifier moved off the root it held').not.toBe(rootBefore);
            expect(await balanceOf(BUYER.address), 'the buyer bond left the buyer on the batch path').toBe(buyerBefore - bonds.buyerBond);
            expect(await balanceOf(SELLER.address), 'the seller bond left the seller').toBe(sellerBefore - bonds.sellerBond);
            const committed = await publicClient.getContractEvents({
                address: verifier, abi: BATCH_VERIFIER_ABI, eventName: 'OrderCommitted',
                args: { orderHash }, fromBlock: 0n,
            });
            expect(committed, 'the verifier names the order in the Core\'s own event').toHaveLength(1);
            expect([committed[0].args.processId, committed[0].args.seller?.toLowerCase(), committed[0].args.payment, committed[0].args.runningTotal],
                'the order as signed: its process, its seller, its payment and its running total')
                .toEqual([processId, SELLER.address.toLowerCase(), PAYMENT, PAYMENT]);

            // ── The order fee, read back from the transaction that landed the batch, as the
            //    reports read it (`batchOrderFeesPaidIn`), and held to the chain's own balances. ──
            const { paid, landingHash } = await orderFeeReadBack(publicClient as PublicClient, verifier, orderHash);
            expect(paid.payer.toLowerCase(), 'the buyer, whose delegation was redeemed, paid the order fee').toBe(BUYER.address.toLowerCase());
            // The agreement names no process design, so the designer's share is paid to the
            // DAO: three transfers, the designer's share and the DAO's own each to the DAO,
            // and the founder's.
            const shares: OrderFeeShare[] = orderFeeShares(paid.fee, { dao: quote.dao, founder: quote.founder });
            expect(shares.map((share) => [share.role, share.to.toLowerCase()]), 'the fee\'s rule pays the designer\'s share to the DAO, beside the DAO\'s own')
                .toEqual([['designer', quote.dao.toLowerCase()], ['dao', quote.dao.toLowerCase()], ['founder', quote.founder.toLowerCase()]]);
            expect(paidTo(paid.transfers), 'the designer\'s share and the DAO\'s to the DAO, the founder\'s to the founder').toEqual(paidTo(shares));
            expect(quote.dao.toLowerCase(), 'the relay pays the devnet\'s own DAO').toBe(config.daoTreasury!.toLowerCase());
            // CHAIN FACT, out of band: each recipient's balance rose by exactly what it was
            // paid in the landing transaction, the only one of its block; the DAO's by the
            // designer's share and its own together.
            await expectOrderFeeSharesReceived(publicClient as PublicClient, landingHash, shares);

            // ── The seller's attestation, through the relay. ──
            const processClause = keyOf('figaro-merchant-process');
            const processClauseEntry = agreement.clauses.find((c) => c.clause.toLowerCase() === processClause.toLowerCase())!;
            const { proof } = buildSignedClauseInclusionProof(agreement, processClause);
            const contentRef = keccak256(stringToHex('batch-events: preparation started'));
            const attestSig = await SELLER.signTypedData({
                domain, types: ATTEST_SELLER_TYPES, primaryType: 'AttestSeller',
                message: { orderHash, clauseId: processClause, stage: 0, contentRef },
            });
            const attested = await client.submitAttestAsSeller({
                target: commitment, clauseId: processClause, stage: 0, contentRef, sellerSig: attestSig,
                clauseDataHash: hashClauseData(processClauseEntry), inclusionProof: proof,
            });
            expect(typeof attested.id, 'the relay admits the attestation').toBe('number');
            // CHAIN FACT, out of band: the verifier emitted the Attestation; the coordinator emitted none.
            const attestationsAt = (address: Hex) => publicClient.getContractEvents({
                address, abi: BATCH_VERIFIER_ABI, eventName: 'Attestation', args: { orderHash }, fromBlock: 0n,
            });
            await expect.poll(async () => (await attestationsAt(verifier)).length, {
                timeout: 120_000, message: 'the relay lands the batch that carries the attestation',
            }).toBe(1);
            expect(await attestationsAt(config.attestationCoordinator as Hex), 'the coordinator emitted none: the attestation is batch-only').toHaveLength(0);
            const [filed] = await attestationsAt(verifier);
            expect([filed.args.attester?.toLowerCase(), filed.args.clauseId?.toLowerCase(), filed.args.stage, filed.args.contentRef],
                'the seller\'s attestation, under the clause, stage and fingerprint it signed')
                .toEqual([SELLER.address.toLowerCase(), processClause.toLowerCase(), 0, contentRef]);

            // ── The agreement's content is the parties' own: pin it for the buyer's browser. ──
            // The chain holds the agreement's fingerprint only; its content is pinned by the buyer's
            // client when the buyer signs (`publishAgreement` → the wallet's
            // `figaro:agreement-uri:<chain>:<wallet>:<checkoutHash>` locator). This spec signed for the buyer out of
            // band, so it does that one step the buyer's client would have done. Nothing here comes
            // from a relay.
            const { uri: agreementUri } = await pinJSONToIPFS(agreement);
            const ecdhKey = `${BUYER.address.toLowerCase()}:${orderHash}`;
            await page.addInitScript(([locatorKey, uri, storeKey]: [string, string, string]) => {
                window.localStorage.setItem(locatorKey, uri);
                // The buyer's tab holds a sealed-handoff key for the order (seeded once, so a later
                // navigation does not put back what the purge removed).
                if (!window.sessionStorage.getItem('batch-events-seeded')) {
                    window.sessionStorage.setItem('batch-events-seeded', '1');
                    window.sessionStorage.setItem('figaro-ecdh-keys', JSON.stringify({
                        [storeKey]: { privateKeyHex: '11'.repeat(32), publicKeyHex: '02' + '22'.repeat(32), createdAt: Date.now() },
                    }));
                }
            }, [agreementUriKey(BUYER.address, checkoutHash), agreementUri, ecdhKey] as [string, string, string]);
            const ecdhHeld = () => page.evaluate((key) => {
                const store = JSON.parse(window.sessionStorage.getItem('figaro-ecdh-keys') ?? '{}');
                return key in store;
            }, ecdhKey);

            // ── The order page, while the order is still open: the batched attestation. ──
            await gotoAsWallet(page, BUYER.address, `/orders/view?process=${processId}&e2e=devnet`);
            await page.getByTestId('order-timeline-view').waitFor({ timeout: 60000 });
            await expect(page.getByTestId('timeline-event-prep-started').getByTestId('timeline-event-path'), 'the order page lists the batched attestation, tagged batch')
                .toHaveAttribute('data-universe', 'batch', { timeout: 60000 });
            expect(await ecdhHeld(), 'the buyer\'s tab holds the sealed-handoff key while the order is open').toBe(true);

            // ── With no relay named anywhere (no wallet setting, no profile entry), the order page
            //    offers the buyer of the open batched process no act, and states that it sends
            //    nothing (OrderTimelineView, RelayPanel; the unit-level twin is
            //    tests/components/OrderTimelineBatchPathActs.test.tsx; the acts through a relay are
            //    relay-transport.devnet.spec.ts). ──
            const [coreRootBuyer] = await publicClient.readContract({
                address: config.figaroCore as Hex, abi: CORE_ABI, functionName: 'processes', args: [processId],
            });
            expect(coreRootBuyer, 'FigaroCore does not know the batched process, so a resolve sent there would revert')
                .toBe(ZERO_ADDRESS);
            await expect(page.getByTestId('order-relay-none'), 'the order page states that no relay matching the verifier is known')
                .toContainText('so this page sends nothing on the batch path', { timeout: 60000 });
            await expect(page.getByTestId('capability-resolve-process'), 'no resolve is offered for the batched process').toHaveCount(0);
            await expect(page.getByTestId('capability-rail'), 'no attestation card and no capability rail on the batched process').toHaveCount(0);

            // ── The buyer's resolution, through the relay. ──
            const resolveSig = await BUYER.signTypedData({
                domain, types: RESOLVE_PROCESS_TYPES, primaryType: 'ResolveProcess',
                message: { processId, runningTotal: PAYMENT },
            });
            const resolved = await client.submitResolve(processId, PAYMENT, [commitment], resolveSig);
            expect(typeof resolved.id, 'the relay admits the resolution').toBe('number');
            const resolvedAt = (address: Hex) => publicClient.getContractEvents({
                address, abi: BATCH_VERIFIER_ABI, eventName: 'OrderResolved', args: { orderHash }, fromBlock: 0n,
            });
            await expect.poll(async () => (await resolvedAt(verifier)).length, {
                timeout: 120_000, message: 'the relay lands the batch that carries the resolution',
            }).toBe(1);
            expect(await resolvedAt(config.figaroCore as Hex), 'FigaroCore emitted no OrderResolved: the resolution is batch-only').toHaveLength(0);
            expect(await balanceOf(BUYER.address), 'the buyer\'s bond came back less the payment, on the batch path').toBe(buyerBefore - PAYMENT);
            expect(await balanceOf(SELLER.address), 'the seller was paid and its bond came back').toBe(sellerBefore + PAYMENT);
            const processResolved = await publicClient.getContractEvents({
                address: verifier, abi: BATCH_VERIFIER_ABI, eventName: 'ProcessResolved', args: { processId }, fromBlock: 0n,
            });
            expect(processResolved.map((e) => e.args.orderCount), 'one ProcessResolved, closing the one order').toEqual([1n]);

            // ── The cleanup of sealed handoff data, on the buyer's open tab. ──
            await expect.poll(ecdhHeld, {
                timeout: 60000, message: 'the batched OrderResolved purges the sealed-handoff key the tab held',
            }).toBe(false);

            // ── The order page, after the batch that resolves the order has landed: what it shows
            //    for a resolved order, as on the direct path (OrderTimelineView, ResolutionProceedsPanel;
            //    the unit-level twin is tests/components/OrderTimelineResolvedBothPaths.test.tsx). ──
            await gotoAsWallet(page, BUYER.address, `/orders/view?process=${processId}&e2e=devnet`);
            await page.getByTestId('order-timeline-view').waitFor({ timeout: 60000 });
            await expect(page.getByTestId('order-status-pill'), 'the batched resolution reads as completed')
                .toHaveText('Completed', { timeout: 60000 });
            await expect(page.getByRole('heading', { level: 1 })).toHaveText('Order completed');
            // The buyer sent the payment, 1 token; its bond, twice the payment, came back less the payment.
            await expect(page.getByTestId('resolution-proceeds'), 'the resolution panel shows what the batch moved')
                .toContainText('Payment sent', { timeout: 30000 });
            await expect(page.getByTestId('resolution-payment')).toHaveText(/^1( \S+)?$/);
            await expect(page.getByTestId('resolution-bond-returned')).toHaveText(/^1( \S+)?$/);
            await expect(page.getByTestId('order-timeline'), 'the timeline ends with the resolution').toContainText('order completed');
            await expect(page.getByTestId('timeline-event-prep-started').getByTestId('timeline-event-path'), 'the batched attestation stays tagged batch')
                .toHaveAttribute('data-universe', 'batch');
            await expect(page.getByTestId('link-your-data')).toBeVisible();

            // ── The audit page, with no relay endpoint anywhere. ──
            await gotoAsWallet(page, BUYER.address, `/audit/view?process=${processId}&e2e=devnet`);
            await page.getByTestId('audit-page').waitFor({ timeout: 30000 });
            await expect(page.getByTestId('financials-empty'), 'the order is found, from events').toHaveCount(0, { timeout: 60000 });
            await expect(page.getByTestId(`audit-sig-buyer-${orderHash}`), 'the buyer\'s signature was checked inside the proof')
                .toContainText('Proved in a batch', { timeout: 60000 });
            await expect(page.getByTestId(`audit-sig-seller-${orderHash}`), 'and the seller\'s')
                .toContainText('Proved in a batch');
            await expect(page.getByTestId(`audit-sig-batch-${orderHash}`), 'bound to the batch the chain names')
                .toContainText('Batch #', { timeout: 30000 });
            await expect(page.getByTestId(`audit-attestation-path-${processClause.toLowerCase()}-0`), 'the clause evidence lists the batched attestation, tagged batch')
                .toHaveAttribute('data-universe', 'batch', { timeout: 60000 });

            // ── The evidence timeline: the commit, the attestation and the resolution, each from the verifier. ──
            await page.goto(
                `/evidence-display?processId=${processId}&chainID=31337&coreAddress=${config.figaroCore}` +
                `&arbitrableJsonRpcUrl=${encodeURIComponent(RPC_URL)}&e2e=devnet`,
                { waitUntil: 'domcontentloaded' },
            );
            await expect(page.getByRole('heading', { name: 'Figaro Process Timeline' })).toBeVisible({ timeout: 30000 });
            await expect(page.getByTestId('evidence-batch-verifier'), 'the header names the verifier it read').toContainText('batch verifier', { timeout: 30000 });
            const paths = page.getByTestId('evidence-event-path');
            await expect(paths, 'three events: committed, attested, resolved').toHaveCount(3, { timeout: 60000 });
            for (const path of await paths.all()) await expect(path).toHaveAttribute('data-universe', 'batch');
            await expect(page.getByText('Order Committed').first()).toBeVisible();
            await expect(page.getByText('Order Resolved').first()).toBeVisible();

            // ── PAYOUT ROUTING: the seller, paid by the batch, splits part of its receipts
            //    onward through a payout-routing contract it names itself (the spec deploys
            //    its own stand-in, MockDisperse; the app names none), one atomic disperse,
            //    as local-commerce does on the direct path. The panel keys on a resolved
            //    order and the seller's role, read from either emitter. VALUE LEGS from the
            //    token, out of band, never from the screen. ──
            const PAYOUT_FIRST = '0x00000000000000000000000000000000000000c3' as Hex;
            const PAYOUT_SECOND = '0x00000000000000000000000000000000000000d4' as Hex;
            const payoutRouter = await deployPayoutRoutingStandIn();
            const allowanceToRouter = () =>
                publicClient.readContract({ address: token, abi: ERC20_ABI, functionName: 'allowance', args: [SELLER.address, payoutRouter] }) as Promise<bigint>;
            const [first0, second0, sellerPaid, allowance0] = await Promise.all([
                balanceOf(PAYOUT_FIRST), balanceOf(PAYOUT_SECOND), balanceOf(SELLER.address), allowanceToRouter(),
            ]);
            await gotoAsWallet(page, SELLER.address, `/orders/view?process=${processId}&e2e=devnet`);
            await page.getByTestId('order-timeline-view').waitFor({ timeout: 60000 });
            await waitForConnected(page);
            await expect(page.getByTestId('payout-routing'), 'the routing surface derives for the seller of a batch-resolved order')
                .toBeVisible({ timeout: 60000 });
            await namePayoutRoutingContract(page, payoutRouter);
            await page.getByTestId('payout-routing-recipient-0').fill(PAYOUT_FIRST);
            await page.getByTestId('payout-routing-amount-0').fill('0.3');
            await page.getByTestId('payout-routing-add-leg').click();
            await page.getByTestId('payout-routing-recipient-1').fill(PAYOUT_SECOND);
            await page.getByTestId('payout-routing-amount-1').fill('0.25');
            await page.getByTestId('payout-routing-execute').click();
            await expect(page.getByTestId('payout-routing-success'), 'the split routes (approve + one atomic disperse)')
                .toBeVisible({ timeout: 60000 });
            expect(await balanceOf(PAYOUT_FIRST) - first0, 'the first leg arrived exactly').toBe(parseEther('0.3'));
            expect(await balanceOf(PAYOUT_SECOND) - second0, 'the second leg arrived exactly').toBe(parseEther('0.25'));
            const splitTotal = parseEther('0.55');
            expect(sellerPaid - await balanceOf(SELLER.address), 'the seller paid exactly the split total').toBe(splitTotal);
            expect(await allowanceToRouter(), 'the seller authorized the payout-routing contract for exactly the split total')
                .toBe(allowance0 === maxUint256 ? maxUint256 : allowance0 >= splitTotal ? allowance0 - splitTotal : 0n);
        } finally {
            await relay.stop();
        }
    });

    test('an order that names a registered process design, sent through a relay: the landing transaction pays its designer, the DAO and the founder exactly their shares', async ({ page }) => {
        requireRelayBinary();
        const config = readLocalDeploymentConfig();
        const verifier = config.batchVerifier as Hex;
        const token = config.tokenAddress as Hex;
        const publicClient = localPublicClient();
        await fundDevnetWallets([DESIGNER.address, DESIGN_BUYER.address, DESIGN_SELLER.address, privateKeyToAccount(RELAY_SIGNER_KEY).address]);
        await attachLocalSigner(page.context(), {
            accounts: [DESIGNER], chain: LOCAL_ANVIL, rpcUrl: RPC_URL, defaultAccount: DESIGNER.address,
        });

        // ── A registered process design with a designer: published through the canvas, as
        //    relay-transport.devnet.spec.ts publishes its own. ──
        await gotoAsWallet(page, DESIGNER.address, '/?e2e=devnet');
        const { slug, clauseKey } = await publishProbeAssembly(page);
        const design = (await discoverAnchoredAssemblies()).find((a) => a.slug === slug);
        expect(design, 'the published design is read back from the chain').toBeTruthy();
        const designer = await readProcessDesigner(publicClient as unknown as ProcessDesignerReader, config.keyRegistry as Hex, design!.processDesignHash);
        expect([designer?.registeredBy.toLowerCase(), designer?.depositWithdrawn], 'the list of keys names this spec\'s designer for the design, and its deposit stands')
            .toEqual([DESIGNER.address.toLowerCase(), false]);

        const relay = await startRelay({ port: RELAY_PORT, signerKey: RELAY_SIGNER_KEY, scratchPrefix: 'figaro-batch-events-design-' });
        try {
            const client = new SequencerClient({ url: relay.url });
            const settledBefore = (await client.status()).batches_settled;

            // ── Both parties approve their bonds to the verifier (`fundDevnetWallets` gave each the tokens). ──
            const bonds = calculateBonds(PAYMENT, PAYMENT);
            for (const [who, bond] of [[DESIGN_BUYER, bonds.buyerBond], [DESIGN_SELLER, bonds.sellerBond]] as const) {
                const wallet = createWalletClient({ account: who, chain: LOCAL_ANVIL, transport: http(RPC_URL) });
                await publicClient.waitForTransactionReceipt({ hash: await wallet.writeContract({ address: token, abi: ERC20_ABI, functionName: 'approve', args: [verifier, bond] }) });
            }

            // ── The order's agreement carries the design's clause and names the design in its
            //    provenance leaf, which the relay opens against the signed checkoutHash. ──
            await primeRegisteredClauseSpecs();
            const built = buildOrderAgreement(DESIGN_BUYER.address, DESIGN_SELLER.address, { [clauseKey]: { probeStage: 'probe-opened' } }, specSource());
            const agreement: Agreement = {
                ...built.agreement,
                provenance: { agreementHash: design!.agreements[0].agreementHash, processDesignHash: design!.processDesignHash },
            };
            const { commitment, typedData } = buildCommitment({
                processId: `0x${'0'.repeat(64)}` as Hex,
                buyer: DESIGN_BUYER.address,
                seller: DESIGN_SELLER.address,
                token,
                payment: PAYMENT,
                runningTotal: PAYMENT,
                checkoutHash: computeCheckoutHash(agreement),
                salt: BigInt(Date.now()),
                commitDeadline: BigInt((await publicClient.getBlock()).timestamp) + 3600n,
            }, buildDomain(31337, verifier));
            const buyerSig = await DESIGN_BUYER.signTypedData(typedData);
            const sellerSig = await DESIGN_SELLER.signTypedData(typedData);
            // The buyer grants the relay's operator what this order costs.
            const quote = await client.quote();
            await installAccountCode(DESIGN_BUYER, LOCAL_ANVIL, RPC_URL);
            const delegation = await grantAllowance(DESIGN_BUYER, quote.operator, batchOrderCost(quote, true).allowance, LOCAL_ANVIL.id, Number(commitment.commitDeadline));
            const payment = batchPayment(agreement, delegation);
            expect(payment.provenance?.process_design_hash, 'the payment names the order\'s process design').toBe(design!.processDesignHash);
            const submitted = await client.submitCommit(commitment, buyerSig, sellerSig, payment);
            expect(typeof submitted.id, 'the relay admits the commit').toBe('number');
            await expect.poll(async () => (await client.status()).batches_settled, {
                timeout: 120_000, message: 'the relay lands the batch that carries the commit',
            }).toBeGreaterThanOrEqual(settledBefore + 1);

            // ── The order fee, read back from the landing transaction: three transfers, to the
            //    designer, the DAO and the founder, in that order. ──
            const orderHash = computeOrderHash(commitment, 31337, verifier);
            const { paid, landingHash } = await orderFeeReadBack(publicClient as PublicClient, verifier, orderHash);
            expect(paid.payer.toLowerCase(), 'the buyer, whose delegation was redeemed, paid the order fee').toBe(DESIGN_BUYER.address.toLowerCase());
            const shares = orderFeeShares(paid.fee, { designer: DESIGNER.address, dao: quote.dao, founder: quote.founder });
            expect(shares.map((share) => [share.role, share.to.toLowerCase()]), 'each share is its own recipient\'s')
                .toEqual([['designer', DESIGNER.address.toLowerCase()], ['dao', quote.dao.toLowerCase()], ['founder', quote.founder.toLowerCase()]]);
            expect(paidTo(paid.transfers), 'the designer\'s share to the designer, the DAO\'s to the DAO, the founder\'s to the founder').toEqual(paidTo(shares));
            expect(quote.dao.toLowerCase(), 'the relay pays the devnet\'s own DAO').toBe(config.daoTreasury!.toLowerCase());
            // CHAIN FACT, out of band: the designer's, the DAO's and the founder's ETH balances
            // each rose by exactly its share in the landing transaction, the only one of its block.
            await expectOrderFeeSharesReceived(publicClient as PublicClient, landingHash, shares);
        } finally {
            await relay.stop();
        }
    });
});
