/**
 * party-transfer.devnet.spec.ts — a party of an open process puts a problem
 * right before the buyer resolves: it sends tokens of the process's token
 * from its own wallet to another party, through the order page, end to end.
 *
 * `/orders/view` mounts `PartyTransferPanel` for a party of an open process.
 * The transfer is the wallet's own ERC-20 `transfer`, outside the Core: no
 * contract of Figaro's sees it and it moves no bond. The component alone is
 * `tests/components/PartyTransferPanel.test.tsx`; this spec drives the page
 * over the chain.
 *
 *   commit   → one order, buyer anvil[0] and seller anvil[14], its agreement
 *              composing the commerce clause and the property-transfer clause
 *              (a declared witness stage), located by name over the clauses
 *              the chain registered; signed by both, committed on FigaroCore
 *   witness  → the seller's browser holds what the seller's inbox keeps when
 *              it receives an order: the agreement's public form pinned to
 *              IPFS, and its address under the seller's own key
 *              (`agreementUriKey`). The order page reads the committed
 *              clauses from it; with no address the page has no clause, so
 *              it offers no stage card
 *   fund     → the seller holds tokens of the process's token beyond its bond
 *   send     → /orders/view as the seller: the panel names the buyer among
 *              the parties, the seller enters an amount and sends; the panel
 *              shows the transfer it sent
 *   evidence → OUT OF BAND: the token's Transfer event from the seller to the
 *              buyer for the amount; the buyer's balance rose by the amount;
 *              FigaroCore's own balance did not move (no bond moved)
 *   report   → the clause's stage card is still offered to the seller on the
 *              same page: the transfer touched no term
 *   attest   → on that card the seller files stage 1 of the property-transfer
 *              clause: the event in its own words, one netting transfer from
 *              the seller to the buyer for the amount the token's Transfer
 *              event carries, and the revised terms affixed as a document
 *              (pinned, keccak256 of its bytes)
 *   evidence → OUT OF BAND: the coordinator's Attestation event for the order
 *              and the seller names the clause, stage 1, and a contentRef
 *              equal to keccak256 of the stage-1 content encoded by the
 *              registered spec from the values the card was filled with
 *   close    → the buyer resolves (ProcessResolved, out of band); the page
 *              then shows the seller no panel
 *
 * Wallets: anvil[0] (the suite's fixture buyer) and anvil[14] (a counterparty
 * across the suite, seeded with no profile), as attestations-compared uses
 * them. The spec mints its own tokens; a fresh salt keeps re-runs independent.
 *
 * Requires Anvil + ./scripts/devup.sh (deploy + populate) + Kubo + :3100.
 */
import { test, expect, gotoAsWallet } from './devnet-multi-test';
import { createWalletClient, http, keccak256, parseAbi, parseUnits, toHex, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import {
    ATTESTATION_COORDINATOR_ABI,
    ERC20_ABI,
    buildCommitment,
    buildDomain,
    buildOrderAgreement,
    calculateBonds,
    generateSalt,
    publicForm,
} from '@figaro-protocol/sdk';
import { encodeContentFromSpec } from '@figaro-protocol/sdk/clauses';
import { getClauseSpec, specSource } from '@/lib/shared/clauseSpecSource';
import { CORE_ABI } from '@/lib/core/contracts';
import { LOCAL_ANVIL, RPC_URL, agreementUriKey, keyOf, localPublicClient, pinJSONToIPFS, primeRegisteredClauseSpecs, readLocalDeploymentConfig } from './devnet-helpers';
import { ANVIL_KEYS } from '../anvilAccounts';

const MINT_ABI = parseAbi(['function mint(address to, uint256 amount) external']);
const BUYER = privateKeyToAccount(ANVIL_KEYS[0] as Hex);
const SELLER = privateKeyToAccount(ANVIL_KEYS[14] as Hex);
const PAYMENT = 10n ** 18n;
const STAGE = 1;
const REVISED_TERMS = 'Revised terms: the consignment passes to the buyer at resolution, the seller having paid the agreed difference.';

test.describe('PARTY TRANSFER — a party sends tokens to another party of an open process from the order page (devnet)', () => {
    test.setTimeout(300_000);

    test('the seller sends the buyer tokens of the process\'s token; no bond moves; the seller attests the transfer on the stage card; the buyer then resolves', async ({ page }) => {
        const config = readLocalDeploymentConfig();
        const core = config.figaroCore as Hex;
        const token = config.tokenAddress as Hex;
        const publicClient = localPublicClient();
        const wallet = (account: typeof BUYER) => createWalletClient({ account, chain: LOCAL_ANVIL, transport: http(RPC_URL) });
        const send = async (who: typeof BUYER, args: Parameters<ReturnType<typeof wallet>['writeContract']>[0]) => {
            const receipt = await publicClient.waitForTransactionReceipt({ hash: await wallet(who).writeContract(args) });
            expect(receipt.status, `${String(args.functionName)} succeeded`).toBe('success');
            return receipt;
        };
        const balanceOf = (who: Hex) => publicClient.readContract({ address: token, abi: ERC20_ABI, functionName: 'balanceOf', args: [who] }) as Promise<bigint>;
        const decimals = Number(await publicClient.readContract({ address: token, abi: ERC20_ABI, functionName: 'decimals' }));

        // ── The clauses, located by name over what the chain registered. ──
        await primeRegisteredClauseSpecs();
        const COMMERCE = keyOf('figaro-commerce');
        const TRANSFER = keyOf('figaro-property-transfer');
        const transferSpec = getClauseSpec(TRANSFER);
        expect(transferSpec?.stages?.[STAGE], 'the property-transfer clause\'s registered spec declares stage 1').toBeTruthy();

        // ── One open order on FigaroCore, both parties signing. ──
        const { agreement, checkoutHash } = buildOrderAgreement(BUYER.address, SELLER.address, {
            [COMMERCE]: { lineItems: [{ itemId: 'party-transfer', name: 'Consignment', quantity: 1, unitPrice: PAYMENT.toString() }] },
            [TRANSFER]: { anticipatedEvents: ['Cargo resold in transit'] },
        }, specSource());
        const { commitment, typedData } = buildCommitment({
            processId: `0x${'0'.repeat(64)}` as Hex,
            buyer: BUYER.address,
            seller: SELLER.address,
            token,
            payment: PAYMENT,
            runningTotal: PAYMENT,
            checkoutHash,
            salt: generateSalt(),
            commitDeadline: BigInt((await publicClient.getBlock()).timestamp) + 3600n,
        }, buildDomain(LOCAL_ANVIL.id, core));
        const bonds = calculateBonds(PAYMENT, PAYMENT);
        await send(BUYER, { address: token, abi: MINT_ABI, functionName: 'mint', args: [BUYER.address, bonds.buyerBond] });
        await send(BUYER, { address: token, abi: MINT_ABI, functionName: 'mint', args: [SELLER.address, bonds.sellerBond] });
        await send(BUYER, { address: token, abi: ERC20_ABI, functionName: 'approve', args: [core, bonds.buyerBond] });
        await send(SELLER, { address: token, abi: ERC20_ABI, functionName: 'approve', args: [core, bonds.sellerBond] });
        const commitReceipt = await send(BUYER, {
            address: core, abi: CORE_ABI, functionName: 'commit',
            args: [commitment, await BUYER.signTypedData(typedData), await SELLER.signTypedData(typedData)],
        });
        const committed = await publicClient.getContractEvents({
            address: core, abi: CORE_ABI, eventName: 'OrderCommitted',
            args: { buyer: BUYER.address }, fromBlock: commitReceipt.blockNumber, toBlock: commitReceipt.blockNumber,
        });
        expect(committed, 'OrderCommitted lands').toHaveLength(1);
        const processId = committed[0].args.processId as Hex;
        const orderHash = committed[0].args.orderHash as Hex;

        // ── The seller holds tokens beyond its bond, its own to spend. ──
        const AMOUNT = parseUnits('3', decimals);
        await send(BUYER, { address: token, abi: MINT_ABI, functionName: 'mint', args: [SELLER.address, AMOUNT] });

        const buyerBefore = await balanceOf(BUYER.address);
        const coreBefore = await balanceOf(core);

        // ── The seller witnessed the order: its browser holds the address of
        //    the agreement's public pin under its own key, as its inbox keeps
        //    it on receipt (`publishAgreement`). ──
        const { uri: agreementUri } = await pinJSONToIPFS(publicForm(agreement, specSource()));
        await page.addInitScript(([key, uri]: [string, string]) => {
            window.localStorage.setItem(key, uri);
        }, [agreementUriKey(SELLER.address, checkoutHash), agreementUri] as [string, string]);

        // ── The order page, as the seller: send the buyer the amount. ──
        await gotoAsWallet(page, SELLER.address, `/orders/view?process=${processId}&e2e=devnet`);
        await page.getByTestId('order-timeline-view').waitFor({ timeout: 60000 });
        const panel = page.getByTestId('party-transfer');
        await expect(panel, 'a party of the open process is offered the transfer').toBeVisible({ timeout: 60000 });
        await expect(panel.getByTestId('party-transfer-intro')).toContainText('it moves no bond and changes no amount of the process');
        const to = panel.getByTestId('party-transfer-to');
        const buyerOption = to.locator('option').filter({ hasText: new RegExp(BUYER.address, 'i') });
        await expect(buyerOption, 'the buyer is among the parties the order events name').toHaveCount(1, { timeout: 30000 });
        await expect(to.locator('option').filter({ hasText: new RegExp(SELLER.address, 'i') }), 'the connected wallet is not offered to itself').toHaveCount(0);
        await to.selectOption((await buyerOption.getAttribute('value'))!);
        await panel.getByTestId('party-transfer-amount').fill('3');
        await panel.getByTestId('party-transfer-send').click();
        const sent = panel.getByTestId('party-transfer-sent');
        await expect(sent, 'the panel shows the transfer it sent').toBeVisible({ timeout: 60000 });
        await expect(sent.getByTestId('party-transfer-sent-to')).toContainText(new RegExp(BUYER.address, 'i'));
        await expect(sent).toContainText('in the stage cards on this page');

        // ── CHAIN FACTS, out of band: the token's Transfer event and the balances. ──
        const transfers = await publicClient.getContractEvents({
            address: token, abi: ERC20_ABI, eventName: 'Transfer',
            args: { from: SELLER.address, to: BUYER.address }, fromBlock: commitReceipt.blockNumber,
        });
        expect(transfers.map((t) => t.args.value), 'the token emits one Transfer from the seller to the buyer, for the amount').toEqual([AMOUNT]);
        expect(await balanceOf(BUYER.address), 'the buyer\'s balance rose by the amount').toBe(buyerBefore + AMOUNT);
        expect(await balanceOf(core), 'FigaroCore\'s balance did not move: no bond moved').toBe(coreBefore);

        // ── The clause's stage card is still offered: the transfer touched no term. ──
        const card = page.locator(`[data-testid="capability-submit-clause-attestation"][data-clause-key="${TRANSFER}" i]`).first();
        await expect(card, 'the property-transfer clause\'s stage card is offered to the seller').toBeVisible({ timeout: 60000 });

        // ── Attest: the seller files stage 1 on that card. The netting
        //    transfer is the one the token's Transfer event carries; the
        //    revised terms are affixed as a document, which pins it and fills
        //    the field with keccak256 of its bytes. ──
        const input = `capability-input-${await card.getAttribute('data-clause-key')}`;
        const filed = {
            event: 'Cargo resold in transit',
            transfers: [{ from: SELLER.address, to: BUYER.address, amount: transfers[0].args.value!.toString() }],
            revisedTermsHash: keccak256(toHex(REVISED_TERMS)),
        };
        await card.getByTestId(`${input}-event`).fill(filed.event);
        await card.getByTestId(`${input}-transfers-add`).click();
        await card.getByTestId(`${input}-transfers-0-from`).fill(filed.transfers[0].from);
        await card.getByTestId(`${input}-transfers-0-to`).fill(filed.transfers[0].to);
        await card.getByTestId(`${input}-transfers-0-amount`).fill(filed.transfers[0].amount);
        await card.getByTestId(`${input}-revisedTermsHash-affix`).setInputFiles({
            name: 'revised-terms.txt', mimeType: 'text/plain', buffer: Buffer.from(REVISED_TERMS),
        });
        // The affix pins and anchors before the fingerprint renders.
        await card.getByTestId(`${input}-revisedTermsHash`).waitFor({ state: 'visible', timeout: 30000 });
        const attestButton = card.getByTestId('capability-execute-submit-clause-attestation');
        await expect(attestButton, 'the filled stage card is executable').toBeEnabled({ timeout: 15000 });
        await attestButton.click();

        // ── CHAIN FACTS, out of band: the coordinator's Attestation event for
        //    the order and the seller, and its fingerprint recomputed here from
        //    the values the card was filled with, encoded by the registered spec. ──
        const coordinator = config.attestationCoordinator as Hex;
        const sellerAttestations = () => publicClient.getContractEvents({
            address: coordinator, abi: ATTESTATION_COORDINATOR_ABI, eventName: 'Attestation',
            args: { orderHash, attester: SELLER.address }, fromBlock: commitReceipt.blockNumber,
        });
        await expect.poll(async () => (await sellerAttestations()).length, {
            timeout: 60000, message: 'the seller\'s Attestation event lands for the order',
        }).toBe(1);
        const [attestation] = await sellerAttestations();
        expect((attestation.args.clauseId as string).toLowerCase(), 'the attestation names the property-transfer clause').toBe(TRANSFER.toLowerCase());
        expect(Number(attestation.args.stage), 'the attestation is at stage 1').toBe(STAGE);
        expect(attestation.args.processId, 'the attestation is of the process').toBe(processId);
        expect((attestation.args.contentRef as string).toLowerCase(), 'its contentRef is keccak256 of the stage-1 content the card submitted')
            .toBe(keccak256(encodeContentFromSpec(transferSpec!, filed, { stage: STAGE })).toLowerCase());

        // ── Close: the buyer resolves, out of band. ──
        const resolveReceipt = await send(BUYER, {
            address: core, abi: CORE_ABI, functionName: 'resolveProcess', args: [processId, [commitment]],
        });
        const resolved = await publicClient.getContractEvents({
            address: core, abi: CORE_ABI, eventName: 'ProcessResolved',
            args: { processId }, fromBlock: resolveReceipt.blockNumber, toBlock: resolveReceipt.blockNumber,
        });
        expect(resolved, 'ProcessResolved lands').toHaveLength(1);

        // ── The resolved process shows no panel. ──
        await gotoAsWallet(page, SELLER.address, `/orders/view?process=${processId}&e2e=devnet`);
        await expect(page.getByTestId('order-status-pill')).toHaveText('Completed', { timeout: 60000 });
        await expect(page.getByTestId('party-transfer')).toHaveCount(0);
    });
});
