/**
 * relay-transport.devnet.spec.ts — one trade on the batch path, every act in
 * the app's UI, sent through a relay the seller's profile names.
 *
 *   relay    → the relay this tree built, started with nothing and rebuilt
 *              from the chain (`startRelay`), proving under the mock prover
 *              the devnet verifier accepts
 *   design   → a designer publishes a single-order process design carrying a
 *              per-run probe clause, through the canvas (`publishProbeProcessDesign`)
 *   bind     → the seller's profile binds that process design with both paths
 *              declared (`paths: ["direct", "batch"]`) and lists the relay
 *              among its services (`services.relay`), registered on chain
 *   checkout → the buyer, in the UI, is offered both paths, picks the batch
 *              path, approves its bond to the batch verifier and signs for
 *              the verifier's domain; the order is relayed to the seller
 *   accept   → the seller, in the UI, approves its bond to the verifier and
 *              reads the confirmation that states the ETH allowance, then
 *              counter-signs; its wallet is asked for that allowance to the
 *              relay's operator (ERC-7715), and the app sends the order to the
 *              relay, which the page reads from the seller's profile and
 *              checks against the chain
 *   attest   → the seller advances the probe ladder on the order page; the
 *              app signs under the verifier's domain and sends it to the relay
 *   resolve  → the buyer resolves on the order page, the same way
 *
 * Every chain fact is read OUT OF BAND, never from the screen: the bonds'
 * allowances to the verifier, the verifier's `OrderCommitted`, `Attestation`,
 * `OrderResolved` and `ProcessResolved`, FigaroCore's and the coordinator's
 * silence, and the buyer's, the seller's and the verifier's token balances.
 * After the resolve the order page reads the process as completed. The
 * count of a use and the claim on the batch path are
 * `batch-process.devnet.spec.ts`.
 *
 * Fails when no relay binary is built, naming the binary and its build
 * command. It is in the Playwright `devnet-relay` project, which the full
 * devnet scope in CI runs after building the binary. Requires Anvil +
 * ./scripts/devup.sh (deploy + populate) + Kubo + :3100.
 */
import { test, expect, gotoAsWallet } from './devnet-multi-test';
import { formatEther, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import {
    LOCAL_ANVIL, RPC_URL, confirmAgreementPreviews, discoverAnchoredProcessDesigns, isBindingOf, localPublicClient, memberProfileBindings, readLocalDeploymentConfig,
    publishSealingKeys,
} from './devnet-helpers';
import { attachLocalSigner } from './local-signer';
import { publishProbeProcessDesign } from './probeProcessDesign';
import { expectBatchCompleted, requireRelayBinary, withRelay, appOriginOf, takeBatchPath } from './relayProcess';
import { BATCH_VERIFIER_ABI, CORE_ABI, calculateBonds, type ExecutionPermissionRequest } from '@figaro-protocol/sdk';
import { SequencerClient } from '@figaro-protocol/sdk/agent';
import { openCheckout, sendSealed, tokenBalance, specKey, tokenAllowance, attestations, openOrderPage, witnessCapability, witnessExecute, seedOneItemSeller, fundDevnetWallets, mintTestTokens, clickResolve, placeOrder, acceptNextOrder, tokenDecimals } from './devnet-steps';

const RELAY_PORT = 3012;

// Keys this spec derives from its own name and the role (no anvil index: every
// one of 0..46 is some spec's), funded by `fundDevnetWallets` and signed for
// in the browser through the local-key signer bridge.
const DESIGNER_KEY = specKey('relay-transport.devnet.spec.ts', 'designer');
const SELLER_KEY = specKey('relay-transport.devnet.spec.ts', 'seller');
const BUYER_KEY = specKey('relay-transport.devnet.spec.ts', 'buyer');
const RELAY_SIGNER_KEY = specKey('relay-transport.devnet.spec.ts', 'relay');

test.describe('RELAY TRANSPORT — a trade on the batch path, every act in the UI (devnet)', () => {
    test.setTimeout(900_000);

    test('the buyer picks the batch path at checkout, the seller accepts, attests, and the buyer resolves, each through a checked relay; the verifier emits the order events and the order page reads the resolution', async ({ page, baseURL }) => {
        requireRelayBinary();

        const config = readLocalDeploymentConfig();
        const verifier = config.batchVerifier as Hex;
        const core = config.figaroCore as Hex;
        const coordinator = config.attestationCoordinator as Hex;
        const token = config.tokenAddress as Hex;
        expect(verifier, 'the devnet names its batch verifier').toMatch(/^0x[0-9a-fA-F]{40}$/);
        const publicClient = localPublicClient();

        const designer = privateKeyToAccount(DESIGNER_KEY);
        const seller = privateKeyToAccount(SELLER_KEY);
        const buyer = privateKeyToAccount(BUYER_KEY);
        const relaySigner = privateKeyToAccount(RELAY_SIGNER_KEY);
        await fundDevnetWallets([designer.address, seller.address, buyer.address, relaySigner.address]);
        // Every allowance request (ERC-7715) the app makes of a wallet.
        const allowanceRequests: ExecutionPermissionRequest[] = [];
        await attachLocalSigner(page.context(), {
            accounts: [designer, seller, buyer], chain: LOCAL_ANVIL, rpcUrl: RPC_URL, defaultAccount: designer.address,
            onRequest: (method, params) => {
                if (method === 'wallet_requestExecutionPermissions') allowanceRequests.push(params[0] as ExecutionPermissionRequest);
            },
        });

        const balanceOf = (who: Hex) => tokenBalance(token, who);
        const allowanceToVerifier = (who: Hex) => tokenAllowance(token, who, verifier);
        const decimals = await tokenDecimals(token);
        // The one catalog item is priced at 1 token: the order's payment.
        const payment = 10n ** BigInt(decimals);
        const bonds = calculateBonds(payment, payment);
        await mintTestTokens([buyer.address, seller.address], bonds.sellerBond * 2n, token);

        // The relay lets the app under test submit from the browser: its origin
        // is the one BROWSER_SUBMIT_ORIGINS entry.
        const appOrigin = appOriginOf(baseURL);
        await withRelay({ port: RELAY_PORT, signerKey: RELAY_SIGNER_KEY, scratchPrefix: 'figaro-relay-transport-', browserOrigins: [appOrigin] }, async (relay) => {
            // PRECONDITION, out of band: the relay proves with the program whose
            // key the devnet's verifier holds (the deploy pins the key the built
            // relay reports), and it lets the app's origin submit.
            const relayStatus = await new SequencerClient({ url: relay.url }).status();
            const pinnedKey = await publicClient.readContract({ address: verifier, abi: BATCH_VERIFIER_ABI, functionName: 'programVKey' }) as Hex;
            expect(relayStatus.program_vkey.toLowerCase(), 'the relay proves with the key the verifier holds: build the relay, then deploy the devnet').toBe(pinnedKey.toLowerCase());
            expect(relayStatus.batch_verifier.toLowerCase()).toBe(verifier.toLowerCase());
            expect(relayStatus.browser_submit_origins).toEqual([appOrigin]);
            // ── DESIGN: a single-order process design with a per-run probe clause. ──
            await gotoAsWallet(page, designer.address, '/?e2e=devnet');
            const { slug, clauseKey: probeClauseKey } = await publishProbeProcessDesign(page);
            const anchored = (await discoverAnchoredProcessDesigns()).find((a) => a.slug === slug);
            expect(anchored, 'the published process design hydrates from chain → IPFS').toBeTruthy();
            const processDesignHash = anchored!.processDesignHash;

            // ── BIND: both paths declared, the relay among the profile's services. ──
            const bindingId = `relay-transport-${slug}`;
            await seedOneItemSeller(SELLER_KEY, {
                name: 'Relay transport seller',
                description: 'Seeded by relay-transport.devnet.spec.ts',
                item: { id: 'relay-transport-item', name: 'Batch item', description: 'Sold on the batch path', price: '1', category: 'digital' },
                symbol: 'MOCK',
                bindingId,
                processDesignHash,
                extra: {
                    processDesignBindings: [{ bindingId, subjectAddress: seller.address, processDesignHash, coSellerBindings: [], paths: ['direct', 'batch'] }],
                    services: { relay: relay.url },
                },
            });
            expect(
                (await memberProfileBindings(seller.address)).some((b) => isBindingOf(b, processDesignHash)),
                "the seller's pinned profile binds this run's process design",
            ).toBe(true);

            const buyerBefore = await balanceOf(buyer.address);
            const sellerBefore = await balanceOf(seller.address);
            const verifierBefore = await balanceOf(verifier);
            const committedAt = (address: Hex) => publicClient.getContractEvents({
                address, abi: BATCH_VERIFIER_ABI, eventName: 'OrderCommitted', args: { buyer: buyer.address }, fromBlock: 0n,
            });

            // Every order goes sealed to its recipient's published key: each wallet
            // this run sends an order to publishes one first, in this context.
            await publishSealingKeys(page, [seller.address]);
            // ── CHECKOUT: the buyer is offered both paths and picks the batch path. ──
            await openCheckout(page, buyer.address, seller.address);
            await expect(page.getByTestId('checkout-path-option-direct'), 'the direct path is offered').toBeVisible({ timeout: 60000 });
            await takeBatchPath(page, verifier, {
                offered: 'the batch path is offered once the profile\'s relay passes the check',
                signed: 'the order is signed for the verifier',
                onOffered: () => expect(page.getByTestId('checkout-relay-in-use'), 'the relay in use is the one the profile names').toContainText(relay.url, { timeout: 60000 }),
            });
            await page.locator(`[data-testid^="checkout-field-"][data-testid$="-${probeClauseKey}-probeStage-probe-opened"]`).check();
            await placeOrder(page, undefined, 20000, { within: 60000, message: 'the order is placed only once the path and the relay are read' });
            await confirmAgreementPreviews(page, 1);
            await sendSealed(page);
            // CHAIN FACT: the buyer's bond is approved to the verifier, not to FigaroCore.
            // The page approves the exact bond, and an approval replaces the last.
            expect(await allowanceToVerifier(buyer.address), 'the buyer approved exactly its bond to the batch verifier').toBe(bonds.buyerBond);

            // ── ACCEPT: the seller counter-signs; the app sends the order to the relay. ──
            const committedBefore = (await committedAt(verifier)).length;
            let allowanceShown = '';
            await acceptNextOrder(page, seller.address, {
                onShown: () => expect(page.getByTestId('orders-relay-in-use').first(), 'the card sends through the relay the profile names').toContainText(relay.url, { timeout: 60000 }),
                enabled: { within: 60000, message: 'the accept opens once the order\'s path and the relay are read' },
                onPreview: async (modal) => {
                    await expect(modal.getByTestId('preview-order-fee-batch'), 'the confirmation states the allowance the wallet is asked for next').toContainText(
                        new RegExp(`your wallet asks you to allow the operator ${relaySigner.address} to draw up to [0-9.]+ ETH for the next \\d+ minutes`, 'i'),
                    );
                    allowanceShown = await modal.getByTestId('preview-order-allowance').innerText();
                    expect(allowanceRequests, 'no wallet is asked before the confirmation').toHaveLength(0);
                },
            });
            await expect.poll(async () => (await committedAt(verifier)).length, {
                timeout: 180_000, message: 'the relay lands the batch that carries the commit',
            }).toBe(committedBefore + 1);
            expect(await committedAt(core), 'FigaroCore emitted no OrderCommitted for this buyer: the order is batch-only').toHaveLength(0);
            const committed = (await committedAt(verifier)).at(-1)!;
            expect(committed.args.seller?.toLowerCase(), 'committed against the bound seller').toBe(seller.address.toLowerCase());
            expect(
                allowanceRequests.map((r) => [r.permission.type, r.from.toLowerCase(), r.to.toLowerCase(), `${formatEther(BigInt(r.permission.data.allowanceAmount))} ETH`]),
                'the seller\'s wallet alone was asked, once, for an ETH allowance to the operator of the amount the confirmation showed',
            ).toEqual([['native-token-allowance', seller.address.toLowerCase(), relaySigner.address.toLowerCase(), allowanceShown]]);
            const processId = committed.args.processId as Hex;
            const orderHash = committed.args.orderHash as Hex;
            expect(await balanceOf(buyer.address), 'the verifier pulled the buyer bond').toBe(buyerBefore - bonds.buyerBond);
            expect(await balanceOf(seller.address), 'the verifier pulled the seller bond').toBe(sellerBefore - bonds.sellerBond);
            expect(await allowanceToVerifier(buyer.address), 'the verifier pulled the whole approved bond').toBe(0n);
            expect(await allowanceToVerifier(seller.address), 'and the seller\'s').toBe(0n);
            expect(await balanceOf(verifier) - verifierBefore, 'the verifier holds both bonds').toBe(bonds.buyerBond + bonds.sellerBond);

            // ── ATTEST: the seller advances the probe ladder through the relay. ──
            await openOrderPage(page, seller.address, processId, undefined, 60000);
            await expect(page.getByTestId('order-relay-in-use'), 'the page sends through the relay the profile names').toContainText(relay.url, { timeout: 60000 });
            const ladder = witnessExecute(witnessCapability(page, probeClauseKey));
            await expect(ladder, 'the seller is offered its ladder step on the batch path').toBeEnabled({ timeout: 60000 });
            await ladder.click();
            await expect.poll(async () => (await attestations({ orderHash }, verifier)).length, {
                timeout: 180_000, message: 'the relay lands the batch that carries the attestation',
            }).toBe(1);
            expect(await attestations({ orderHash }, coordinator), 'the coordinator emitted none: the attestation is batch-only').toHaveLength(0);
            const [attested] = await attestations({ orderHash }, verifier);
            expect([attested.args.attester!.toLowerCase(), attested.args.clauseId!.toLowerCase(), attested.args.stage, attested.args.processId],
                'the seller filed the first step of the probe ladder, on this process')
                .toEqual([seller.address.toLowerCase(), probeClauseKey.toLowerCase(), 0, processId]);

            // ── RESOLVE: the buyer resolves through the relay. ──
            const resolvedAt = (address: Hex) => publicClient.getContractEvents({
                address, abi: BATCH_VERIFIER_ABI, eventName: 'OrderResolved', args: { orderHash }, fromBlock: 0n,
            });
            const processResolvedAt = (address: Hex) => publicClient.getContractEvents({
                address, abi: BATCH_VERIFIER_ABI, eventName: 'ProcessResolved', args: { processId }, fromBlock: 0n,
            });
            await openOrderPage(page, buyer.address, processId, undefined, 60000);
            await clickResolve(page, 'the buyer can resolve the batched process', 60000);
            await expect.poll(async () => (await processResolvedAt(verifier)).length, {
                timeout: 180_000, message: 'the relay lands the batch that carries the resolution',
            }).toBe(1);
            expect(await resolvedAt(verifier), 'the verifier emitted the order\'s OrderResolved').toHaveLength(1);
            expect(await resolvedAt(core), 'FigaroCore emitted no OrderResolved').toHaveLength(0);
            const [coreRootBuyer] = await publicClient.readContract({ address: core, abi: CORE_ABI, functionName: 'processes', args: [processId] });
            expect(coreRootBuyer, 'FigaroCore never held the process').toMatch(/^0x0{40}$/);
            // VALUE LEGS, from the token: the buyer paid the payment, the seller received it, bonds back.
            expect(await balanceOf(buyer.address), 'the buyer\'s bond came back less the payment').toBe(buyerBefore - payment);
            expect(await balanceOf(seller.address), 'the seller received the payment and its bond back').toBe(sellerBefore + payment);
            expect(await balanceOf(verifier), 'the verifier holds none of this process').toBe(verifierBefore);

            // ── READ: the order page after the batch that resolves the process. ──
            await page.reload();
            await expectBatchCompleted(page);
        });
    });
});
