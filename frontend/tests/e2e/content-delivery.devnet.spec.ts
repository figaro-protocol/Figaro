/**
 * content-delivery.devnet.spec.ts — the DIGITAL hand-off ceremony, UI both
 * ends (the `ecdh-content` interaction's `encrypted-transfer` mode; the
 * public-release mode is clause-coverage's rung).
 *
 * The scenario: a buyer orders a digital deliverable; the artifact travels
 * the per-order ECDH channel counterparty-private (wallet-authenticated —
 * the transport proves nothing), the seller's stage-1 attestation anchors
 * a fingerprint of keccak256 of the artifact's bytes and a blinding value
 * as the completion evidence, and the buyer VERIFIES BY REHASHING what it
 * decrypted, with the value the envelope carried, against that on-chain
 * anchor. The chain never learns the bytes.
 *
 *   compose  → the assembly composing figaro-content-handoff is authored on
 *              the REAL canvas and published — or ADOPTED when the identical
 *              composition is already anchored (first-write-wins; the
 *              Review screen names the slug); identity is the composition
 *   bind     → a fresh member registers through the REAL wizard and binds
 *              the assembly (funded by a plain ETH transfer — the one
 *              mainnet-real way a new wallet arrives)
 *   commit   → the buyer PICKS encrypted-transfer at checkout (the mode is
 *              a transaction particular), places, relays; the seller
 *              accepts; the asymmetric bonds move in the payment token
 *   ceremony → buyer requests the deliverable on the process page; the
 *              seller delivers a file through the panel (encrypt → channel
 *              → stage-1 attestation in one gesture); the buyer decrypts,
 *              sees the rehash match the on-chain evidence, and saves the
 *              artifact
 *
 * Out-of-band: the REGISTERED spec (Registered → IPFS — the same read
 * every consumer does) declares the stage-1 set private. The Attestation
 * event's contentRef equals keccak of the content the seller's browser kept,
 * which holds the artifact's keccak256 and a blinding value drawn for this
 * attestation; the artifact's hash with an invented value misses it.
 *
 * No resolve — the rung precedent: the bond LOCK is the commit's on-chain
 * effect; full-cycle resolution is permissionless-clause's assertion.
 *
 * Requires Anvil + ./scripts/deploy-local.sh + populate-test-data + Kubo + :3100.
 *
 * The channel: by default the order and the sealed content cross the mock
 * bus every devnet session uses. A build whose .env.local carries
 * NEXT_PUBLIC_E2E_HANDOFF_CHANNEL=xmtp, NEXT_PUBLIC_XMTP_ENV=local and
 * NEXT_PUBLIC_XMTP_API_URL (the `devnet-xmtp-local` job of
 * .github/workflows/on-demand-docker.yml) sends them over a real local XMTP
 * broker instead. Then the spec also reads, out of band from the broker's
 * node, that both wallets hold an inbox there, and that the mock bus carried
 * nothing. Over the mock bus it reads that the bus carried the order and the
 * ceremony.
 */
import { test, expect, gotoAsWallet } from './devnet-multi-test';
import { createPublicClient, createWalletClient, http, keccak256, parseEther, type Hex } from 'viem';
import { mnemonicToAccount, privateKeyToAccount } from 'viem/accounts';
import {
    readLocalDeploymentConfig,
    publishOrAdoptReviewed,
    keyOf,
    primeRegisteredClauseSpecs,
    composeCommerceOn,
    E2E_HANDOFF_OVER_XMTP,
    xmtpInboxOnLocalBroker,
    waitForConnected,
    openFreshDesigner,
    RPC_URL,
    LOCAL_ANVIL,
    witnessedAgreementLocator,
    publishSealingKeys,
} from './devnet-helpers';
import { ANVIL_KEYS } from '../anvilAccounts';
import { CORE_ABI } from '@/lib/core/contracts';
import { calculateBonds, ATTESTATION_COORDINATOR_ABI, ERC20_ABI } from '@figaro-protocol/sdk';
import { decodeContentFromSpec, encodeContentFromSpec } from '@figaro-protocol/sdk/clauses';
import { getClauseSpec } from '@/lib/shared/clauseSpecSource';
import type { Page } from '@playwright/test';

/** The kept private witness entry in this browser whose place ends at the
 *  content reference, read out of band from localStorage; null when none. */
function keptEntryAt(page: Page, holder: string, contentRef: string): Promise<string | null> {
    return page.evaluate(({ owner, suffix }) => {
        for (let i = 0; i < window.localStorage.length; i++) {
            const key = window.localStorage.key(i)!;
            if (key.startsWith('figaro-kept-witness-content:') && key.toLowerCase().includes(owner) && key.endsWith(suffix)) {
                return window.localStorage.getItem(key);
            }
        }
        return null;
    }, { owner: holder.toLowerCase(), suffix: contentRef });
}

const ANVIL_MNEMONIC = 'test test test test test test test test test test test junk';

let TARGET_CLAUSE: Hex;
test.beforeAll(async () => {
    // Clause KEYS, located by the names their specs carry over the specs the
    // chain registered — never a hardcoded key.
    await primeRegisteredClauseSpecs();
    TARGET_CLAUSE = keyOf('figaro-content-handoff');
});
/** The seller's declared locality (profile geohash) — the value the checkout offers
 *  to every geohash-format field, and the origin the committed agreement must carry. */
const SELLER_GEOHASH = '9q8yyk';

const BUYER = privateKeyToAccount(ANVIL_KEYS[0] as Hex).address; // anvil[0] — the fixture default buyer
// This scenario's seller — anvil[19], SHARED with assembly-withdraw and
// clause-authoring by design: every sharer's wizard leg self-establishes
// (uncheck all bindings, bind its own), the tolerance the wizard's
// profile-update path exists for.
const seller = mnemonicToAccount(ANVIL_MNEMONIC, { addressIndex: 19 });
const SELLER = seller.address;

// The deliverable — TEST INPUT (what a seller would deliver): a small
// artifact whose bytes the completion evidence hashes.
const ARTIFACT_NAME = 'production-cut-v1.svg';
const ARTIFACT_BYTES = Buffer.from(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8"><title>the paid deliverable</title><rect width="8" height="8"/></svg>',
);
const ARTIFACT_HASH = keccak256(new Uint8Array(ARTIFACT_BYTES));

test.describe('CONTENT DELIVERY — the digital hand-off ceremony, encrypted to the counterparty (devnet)', () => {
    test.setTimeout(420_000);

    test('compose → bind → encrypted-transfer checkout → deliver through the panel → rehash matches the on-chain evidence', async ({ page }) => {
        page.on('dialog', (dialog) => { void dialog.accept().catch(() => {}); });

        const config = readLocalDeploymentConfig();
        const core = config.figaroCore as Hex;
        const token = config.tokenAddress as Hex;
        const publicClient = createPublicClient({ chain: LOCAL_ANVIL, transport: http(RPC_URL) });
        const balanceOf = (who: Hex) =>
            publicClient.readContract({ address: token, abi: ERC20_ABI, functionName: 'balanceOf', args: [who] }) as Promise<bigint>;

        // ── FUND the seller wallet (idempotent): a plain ETH transfer from
        //    the buyer — how any new wallet arrives on mainnet. ──
        if ((await publicClient.getBalance({ address: SELLER })) < parseEther('1')) {
            const funder = createWalletClient({
                account: privateKeyToAccount(ANVIL_KEYS[0] as Hex), chain: LOCAL_ANVIL, transport: http(RPC_URL),
            });
            const hash = await funder.sendTransaction({ to: SELLER, value: parseEther('10') });
            await publicClient.waitForTransactionReceipt({ hash });
        }

        // ── COMPOSE-OR-ADOPT: author the digital-deliverable assembly on the
        //    real canvas; identity is the composition, so a re-run adopts the
        //    anchored slug the Review screen names. ──
        await openFreshDesigner(page);
        const rootNode = page.locator('[data-testid^="order-node-"]:not([data-testid$="-delete"])').first();
        await rootNode.waitFor({ state: 'visible', timeout: 10000 });
        await rootNode.click();
        await page.getByTestId('agreement-drawer').waitFor({ state: 'visible', timeout: 10000 });
        await page.getByTestId('drawer-tab-registry').click();
        await page.getByTestId('drawer-section-registry').waitFor({ state: 'visible', timeout: 5000 });
        // The designer composes the commerce clause, as any clause.
        await composeCommerceOn(page);
        const checkbox = page.getByTestId(`drawer-registry-clause-${TARGET_CLAUSE}`);
        await expect(checkbox, `the drawer surfaces ${TARGET_CLAUSE} from the live registry`).toHaveCount(1, { timeout: 20000 });
        await checkbox.check();
        // The composition IS the freelancer reference (process-designs/freelancer.json):
        // content-handoff + geolocation. Identity is the
        // composition, so publishing collapses onto the reference's anchor —
        // this spec is the freelancer reference's named test
        // (process-designs/README.md).
        await page.getByTestId(`drawer-registry-clause-${keyOf('figaro-geolocation')}`).check();
        await page.getByTestId('designer-name-input').fill('Freelance deliverable');
        await page.getByTestId('designer-summary-input').fill('A single-order digital hand-off: the artifact travels the encrypted channel.');
        await page.getByTestId('designer-description-input').fill('Composes the content hand-off clause; the deliverable is counterparty-private and completion-evidenced by content hash.');
        await expect(page.getByTestId('designer-review')).toBeEnabled({ timeout: 5000 });
        await page.getByTestId('designer-review').click();
        await page.waitForURL(/\/processes\/designer\/view\/?\?slug=asm-/, { timeout: 15000 });
        const handle = page.url().match(/[?&]slug=(asm-[a-z0-9-]+)/)?.[1];
        expect(handle, 'review navigated to a draft handle').toBeTruthy();

        const slug = await publishOrAdoptReviewed(page, handle!);

        // ── BIND: the member onboards through the REAL wizard and binds
        //    exactly this assembly. ──
        await gotoAsWallet(page, SELLER, '/members');
        await page.goto('/members/identity', { waitUntil: 'domcontentloaded' });
        await expect(page.locator('#profile-name')).toBeVisible({ timeout: 30000 });
        await page.locator('#profile-name').fill('Digital Deliverables Studio');
        await page.locator('#profile-specialty').fill('digital production work');
        await page.locator('#profile-geohash').fill(SELLER_GEOHASH);
        await page.getByRole('button', { name: /\+ MOCK$/ }).click();
        await page.locator('input[name="defaultTokenAddress"]').first().check();
        await page.getByRole('button', { name: /^Next/ }).click();
        await expect(page).toHaveURL(/\/members\/processes/);
        const checkedRows = page.locator('[data-testid^="seller-assembly-row-"] input[type="checkbox"]:checked');
        while ((await checkedRows.count()) > 0) await checkedRows.first().uncheck();
        const myRow = page.getByTestId(`seller-assembly-row-${slug}`);
        await myRow.waitFor({ state: 'visible', timeout: 30000 });
        await myRow.locator('input[type="checkbox"]').first().check();
        await page.getByRole('button', { name: /^Next/ }).click();
        await expect(page).toHaveURL(/\/members\/buyer/);
        await page.getByRole('button', { name: /^Next/ }).click();
        await expect(page).toHaveURL(/\/members\/catalog/);
        await page.locator('[id^="item-"][id$="-name"]').first().fill('Production cut');
        await page.locator('[id^="item-"][id$="-price"]').first().fill('1');
        await page.getByRole('button', { name: /^Next/ }).click();
        await expect(page).toHaveURL(/\/members\/agents/);
        await page.getByRole('button', { name: /^Next/ }).click();
        await expect(page).toHaveURL(/\/members\/endpoints/);
        await page.getByRole('button', { name: /^Next/ }).click();
        await page.waitForURL(/\/members\/review/, { timeout: 30000 });
        await page.getByTestId('review-confirm-publish').click();
        await expect(page.getByRole('heading', { name: /Registered\.|Profile updated/i })).toBeVisible({ timeout: 60000 });

        // The one build setting E2E_HANDOFF_OVER_XMTP picks the channel
        // (lib/data/handoff/channel.ts): a real local XMTP broker, or the mock
        // bus that persists every message in this origin's localStorage. A
        // mock-bus build runs no broker, so the broker holds no inbox there.
        const brokerHoldsInbox = async (address: string) =>
            E2E_HANDOFF_OVER_XMTP && Boolean(await xmtpInboxOnLocalBroker(address));
        const mockBusTypes = async () => {
            const stored = await page.evaluate((key) => window.localStorage.getItem(key), '__FIGARO_COORDINATION_MOCK_MESSAGES__');
            return (JSON.parse(stored ?? '[]') as Array<{ type?: string }>).map((m) => m.type);
        };

        // Every order goes sealed to its recipient's published key: each wallet
        // this run sends an order to publishes one first, in this context.
        await publishSealingKeys(page, [SELLER]);
        // Over a real broker the buyer can open a conversation only with a
        // wallet that already holds an inbox there. The seller's page opens
        // its channel with the wallet's signer, which registers the inbox;
        // the broker's node is read until it holds it.
        await gotoAsWallet(page, SELLER, '/orders?e2e=devnet');
        await page.getByTestId('orders-list').waitFor({ timeout: 30000 });
        await waitForConnected(page);
        await expect.poll(() => brokerHoldsInbox(SELLER), {
            timeout: 120000, message: `the local XMTP broker ${E2E_HANDOFF_OVER_XMTP ? 'holds' : 'runs no'} inbox for the seller`,
        }).toBe(E2E_HANDOFF_OVER_XMTP);

        // ── COMMIT: the buyer picks the ENCRYPTED-TRANSFER mode at checkout
        //    (a transaction particular on the spec-routed fill surface),
        //    places, relays; the seller accepts; bonds move. ──
        const committedBefore = (await publicClient.getContractEvents({
            address: core, abi: CORE_ABI, eventName: 'OrderCommitted', args: { buyer: BUYER }, fromBlock: 0n,
        })).length;
        const [buyerBefore, sellerBefore, coreBefore] = await Promise.all([
            balanceOf(BUYER), balanceOf(SELLER), balanceOf(core),
        ]);
        await gotoAsWallet(page, BUYER, `/s/view?seller=${SELLER}&e2e=devnet`);
        await page.getByTestId('member-detail-view').waitFor({ timeout: 30000 });
        await waitForConnected(page);
        const addBtn = page.locator('[data-testid^="btn-add-"]').first();
        await addBtn.waitFor({ state: 'visible', timeout: 20000 });
        await addBtn.click();
        await page.getByTestId('btn-review-order').click();
        await page.getByTestId('checkout-view').waitFor({ timeout: 20000 });
        await page.locator(`[data-testid^="checkout-field-"][data-testid$="-${TARGET_CLAUSE}-contentHandoff-encrypted-transfer"]`).first().check();
        // The freelancer reference's remaining particulars: the
        // geolocation endpoints carry jurisdiction. The
        // origin is the seller's own place, taken from the offer the checkout
        // makes to every geohash-format field (no device read, no code to
        // know); the destination is typed.
        await page.locator(`[data-testid^="checkout-field-"][data-testid$="-${keyOf('figaro-geolocation')}-origin-preset-0"]`).first().click();
        await expect(page.locator(`[data-testid^="checkout-field-"][data-testid$="-${keyOf('figaro-geolocation')}-origin"]`).first())
            .toHaveValue(SELLER_GEOHASH);
        await page.locator(`[data-testid^="checkout-field-"][data-testid$="-${keyOf('figaro-geolocation')}-destination"]`).first().fill('u15pk4');
        const place = page.getByTestId('btn-place-order');
        await expect(place, 'buyer connected + order ready → "Place order"').toHaveText(/Place order/, { timeout: 20000 });
        await place.click();
        await page.getByTestId('agreement-preview-modal').waitFor({ state: 'visible', timeout: 30000 });
        await page.getByTestId('preview-confirm').click();
        await page.getByTestId('buyer-share-panel').waitFor({ timeout: 60000 });
        await page.getByTestId('send-commitment-sealed').click();
        await expect(page.getByTestId('commitment-send-status')).toBeVisible({ timeout: 30000 });
        // The same test id carries the channel's error; only the sent line
        // counts. CommitmentSharePanel renders that line whichever channel
        // carried the order, and the channel decides where it went.
        await expect(page.getByTestId('commitment-send-status')).toContainText(/sent sealed to/);
        await expect.poll(() => brokerHoldsInbox(BUYER), {
            timeout: 60000, message: `the local XMTP broker ${E2E_HANDOFF_OVER_XMTP ? 'holds' : 'runs no'} inbox for the buyer`,
        }).toBe(E2E_HANDOFF_OVER_XMTP);
        expect((await mockBusTypes()).includes('SEALED_COMMITMENT_PAYLOAD'),
            E2E_HANDOFF_OVER_XMTP ? 'the order crossed the broker, not the mock bus' : 'the order crossed the mock bus')
            .toBe(!E2E_HANDOFF_OVER_XMTP);

        await gotoAsWallet(page, SELLER, '/orders?e2e=devnet');
        await page.getByTestId('orders-list').waitFor({ timeout: 30000 });
        await waitForConnected(page);
        await page.getByTestId('order-your-turn-card').first().waitFor({ state: 'visible', timeout: 30000 });
        await page.getByTestId('btn-accept-order').first().click();
        await page.getByTestId('agreement-preview-modal').waitFor({ state: 'visible', timeout: 30000 });
        await page.getByTestId('preview-confirm').click();

        const queryCommitted = () => publicClient.getContractEvents({
            address: core, abi: CORE_ABI, eventName: 'OrderCommitted', args: { buyer: BUYER }, fromBlock: 0n,
        });
        await expect.poll(async () => (await queryCommitted()).length, {
            timeout: 60000, message: 'a new OrderCommitted lands on-chain',
        }).toBe(committedBefore + 1);
        const committed = await queryCommitted();
        const event = committed[committed.length - 1];
        expect(event.args.seller?.toLowerCase(), 'committed against the digital seller').toBe(SELLER.toLowerCase());
        const processId = event.args.processId!;

        // Value leg — the bond LOCK, read from the token contract.
        const { buyerBond, sellerBond } = calculateBonds(event.args.runningTotal!, event.args.payment!);
        const [buyerAfter, sellerAfter, coreAfter] = await Promise.all([
            balanceOf(BUYER), balanceOf(SELLER), balanceOf(core),
        ]);
        expect(buyerBefore - buyerAfter, 'buyer balance decreased by the buyer bond').toBe(buyerBond);
        expect(sellerBefore - sellerAfter, 'seller balance decreased by the seller bond').toBe(sellerBond);
        expect(coreAfter - coreBefore, 'FigaroCore escrow increased by both bonds').toBe(buyerBond + sellerBond);

        // Out-of-band: the committed agreement (its locator keyed on the
        // committed checkoutHash) carries the seller's locality as the
        // geolocation origin — the offer wrote the value that was signed.
        const checkoutHash = event.args.checkoutHash as `0x${string}`;
        const agreementUri = await witnessedAgreementLocator(page, checkoutHash, [BUYER, SELLER]);
        expect(agreementUri, 'the committed agreement has a network (IPFS) locator').toMatch(/^ipfs:\/\//);
        const agreementIpfsApi = process.env.NEXT_PUBLIC_IPFS_API_URL ?? 'http://127.0.0.1:5001';
        const agreement = JSON.parse(await (await fetch(
            `${agreementIpfsApi}/api/v0/cat?arg=${agreementUri!.replace(/^ipfs:\/\//, '')}`, { method: 'POST' },
        )).text()) as { clauses: { clause: string; data: Record<string, unknown> }[] };
        const geolocation = agreement.clauses.find((sec) => sec.clause.toLowerCase() === keyOf('figaro-geolocation'));
        expect(geolocation?.data.origin, "the committed origin is the seller's declared locality").toBe(SELLER_GEOHASH);

        // ── CEREMONY, buyer side: the declared interaction mounts on the
        //    process page; the buyer requests the deliverable. ──
        await gotoAsWallet(page, BUYER, `/orders/view?process=${processId}&e2e=devnet`);
        await waitForConnected(page);
        await expect(
            page.getByTestId('interaction-content-panel'),
            "the content clause's declared interaction mounts on the buyer's page",
        ).toBeVisible({ timeout: 30000 });
        await page.getByTestId('interaction-content-request').click();
        await expect(page.getByTestId('interaction-content-request')).toContainText(/Requested/, { timeout: 30000 });

        // ── CEREMONY, seller side: the request arrives (wallet-verified);
        //    the seller delivers the file — encrypt → channel → stage-1
        //    attestation in one gesture. ──
        const attestationsBefore = (await publicClient.getContractEvents({
            address: config.attestationCoordinator as Hex, abi: ATTESTATION_COORDINATOR_ABI,
            eventName: 'Attestation', args: { processId }, fromBlock: 0n,
        })).length;
        await gotoAsWallet(page, SELLER, `/orders/view?process=${processId}&e2e=devnet`);
        await waitForConnected(page);
        await expect(page.getByTestId('interaction-content-panel')).toBeVisible({ timeout: 30000 });
        const fileInput = page.getByTestId('interaction-content-file');
        await fileInput.waitFor({ state: 'visible', timeout: 30000 });
        await fileInput.setInputFiles({ name: ARTIFACT_NAME, mimeType: 'image/svg+xml', buffer: ARTIFACT_BYTES });
        await expect(
            page.getByTestId('interaction-content-sent'),
            'the artifact delivers privately and the completion evidence anchors',
        ).toBeVisible({ timeout: 60000 });

        // Out-of-band: the Attestation event landed at stage 1, by the
        // seller. The REGISTERED spec (Registered → IPFS) declares the
        // stage-1 set private, so the event's contentRef is keccak of the
        // content the seller's browser kept: the artifact hash and a
        // blinding value drawn for this attestation. The hash alone, encoded
        // with any value an outsider could invent, gives another reference.
        const registeredSpec = getClauseSpec(TARGET_CLAUSE);
        expect(registeredSpec, 'the clause is anchored on the list of keys under the clause kind and its pinned spec loads').toBeTruthy();
        const sellerFilings = async () => (await publicClient.getContractEvents({
            address: config.attestationCoordinator as Hex, abi: ATTESTATION_COORDINATOR_ABI,
            eventName: 'Attestation', args: { processId }, fromBlock: 0n,
        })).slice(attestationsBefore).filter((log) =>
            Number(log.args.stage) === 1
            && (log.args.attester as string).toLowerCase() === SELLER.toLowerCase());
        await expect.poll(async () => (await sellerFilings()).length, {
            timeout: 60000, message: "the seller's stage-1 completion evidence lands on-chain",
        }).toBe(1);
        const contentRef = ((await sellerFilings())[0].args.contentRef as string).toLowerCase();
        const sellerKept = await keptEntryAt(page, SELLER, contentRef);
        expect(sellerKept, "the seller's browser keeps the private stage-1 content it attested").toBeTruthy();
        const keptContent = (JSON.parse(sellerKept!) as { content: Hex }).content;
        expect(keccak256(keptContent).toLowerCase(), 'the kept bytes hash to the on-chain contentRef').toBe(contentRef);
        const keptValues = decodeContentFromSpec(registeredSpec!, keptContent, { stage: 1 });
        expect(keptValues.contentHash, 'the kept content holds the artifact hash').toBe(ARTIFACT_HASH);
        expect(String(keptValues.blinding)).toMatch(/^0x[0-9a-f]{64}$/);
        expect(
            keccak256(encodeContentFromSpec(registeredSpec!, { contentHash: ARTIFACT_HASH, blinding: `0x${'00'.repeat(32)}` }, { stage: 1 })).toLowerCase(),
            'the artifact hash with an invented blinding value does not confirm the artifact against the chain',
        ).not.toBe(contentRef);

        // ── CEREMONY, buyer side again: decrypt, REHASH, verify against the
        //    anchor, save the artifact. The chain never learned the bytes —
        //    what the buyer verifies is its OWN rehash of what it received. ──
        await gotoAsWallet(page, BUYER, `/orders/view?process=${processId}&e2e=devnet`);
        await waitForConnected(page);
        await expect(
            page.getByTestId('interaction-content-received'),
            'the buyer decrypts the delivered artifact',
        ).toBeVisible({ timeout: 60000 });
        await expect(page.getByTestId('interaction-content-received')).toContainText(ARTIFACT_NAME);
        await expect(
            page.getByTestId('interaction-content-hash'),
            "the buyer's rehash of the DECRYPTED bytes equals the artifact hash",
        ).toHaveText(ARTIFACT_HASH);
        await expect(
            page.getByTestId('interaction-content-verified'),
            'the rehash matches the on-chain completion evidence',
        ).toBeVisible({ timeout: 60000 });
        // Out of band: the buyer's browser keeps the content it verified as a
        // copy received from the seller, at the place the chain names.
        await expect.poll(() => keptEntryAt(page, BUYER, contentRef), {
            timeout: 30000, message: "the buyer keeps the seller's stage-1 content it verified",
        }).toBeTruthy();
        const buyerKept = await keptEntryAt(page, BUYER, contentRef);
        const buyerEntry = JSON.parse(buyerKept!) as { content: Hex; received?: boolean };
        expect(buyerEntry.content.toLowerCase(), 'the buyer holds the bytes the seller attested').toBe(keptContent.toLowerCase());
        expect(buyerEntry.received, 'the copy is marked received from the seller').toBe(true);
        const download = page.waitForEvent('download');
        await page.getByTestId('interaction-content-download').click();
        expect((await download).suggestedFilename(), 'the buyer saves what it paid for').toBe(ARTIFACT_NAME);

        // Over a real broker, the content the buyer decrypted crossed it: the
        // mock bus, which persists every message it carries in this origin's
        // localStorage, carried none. Over the mock bus, it carried them all.
        expect((await mockBusTypes()).length === 0,
            E2E_HANDOFF_OVER_XMTP ? 'the mock bus carried no message' : 'the mock bus carried the ceremony')
            .toBe(E2E_HANDOFF_OVER_XMTP);
    });
});
