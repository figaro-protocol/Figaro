/**
 * credential-presentation-runtime.devnet.spec.ts — a credential presentation
 * on /sign, before the counterparty signs, and on the audit page, once the
 * order is committed, UI both ends.
 *
 * The clause is the one the list of keys holds whose committed field declares
 * the presentation request format and whose stage declares the presentation
 * format (`presentationFieldsOf`, chain → IPFS). Its request names a standard
 * this site registers a verifier for, and every presentation here names
 * another standard: the check refuses it on the standard alone, before any
 * verifier runs, so no issuer document is read and no outside service is
 * reached.
 *
 *   /sign, the seller reviews a buyer-signed order (built and signed out of
 *          band) whose request names the buyer: with the buyer's
 *          presentation attached, the outcome is "does not verify", with the
 *          reason; with none attached, "unchecked". Nothing commits: out of
 *          band, no OrderCommitted for the buyer.
 *   /sign, the seller reviews a draft whose request names the seller: its
 *          own attach panel shows the order's challenge and audience, the
 *          order hash and contract this spec derives out of band.
 *   audit, an order composing the clause, its request naming the seller,
 *          signed by the buyer out of band: the seller attaches its
 *          presentation on /sign through its own attach panel, which keeps
 *          it in the browser for the wallet (`keepOwnPresentations`). The
 *          order is then committed out of band. On the order page the
 *          rail offers the kept presentation for the clause's stage; the
 *          seller files it with that one act, and the Attestation event
 *          lands, out of band, its contentRef the fingerprint of the bytes
 *          the browser kept, which decode to exactly the presentation the
 *          seller attached. The seller's audit page, which holds the
 *          kept copy, shows the check run again: "does not verify", with the
 *          time it used. The buyer's audit page, in a browser that holds no
 *          copy, shows it unchecked: no presentation is attached.
 *
 * The buyer's own attach panel at checkout (`CommitmentSharePanel`) needs a
 * registered process design that composes the clause; the devnet seed
 * carries none, so the unit suite holds it
 * (`tests/components/CommitmentSharePanelPresentations.test.tsx`).
 *
 * Requires Anvil + ./scripts/devup.sh (deploy + populate) + Kubo + :3100.
 */
import { test, expect, gotoAsWallet } from './devnet-multi-test';
import { createWalletClient, http, keccak256, parseAbi, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import type { Page } from '@playwright/test';
import {
    ATTESTATION_COORDINATOR_ABI,
    ERC20_ABI,
    SD_JWT_VC_STANDARD,
    buildCommitment,
    buildDomain,
    buildOrderAgreement,
    calculateBonds,
    generateSalt,
    presentationChallenge,
    type Agreement,
    type Commitment,
} from '@figaro-protocol/sdk';
import {
    decodeContentFromSpec,
    encodePresentation,
    encodePresentationRequest,
    presentationFieldsOf,
    type ClauseSpec,
    type PresentationRequestV1,
} from '@figaro-protocol/sdk/clauses';
import { serializeCommitmentPayload, type CommitmentPayload } from '@figaro-protocol/sdk/agent';
import { specSource } from '@/lib/shared/clauseSpecSource';
import { CORE_ABI } from '@/lib/core/contracts';
import {
    LOCAL_ANVIL, RPC_URL, advanceChainClock, keyOf, localPublicClient, pinJSONToIPFS, primeRegisteredClauseSpecs,
    readLocalDeploymentConfig, waitForConnected, agreementUriKey,
} from './devnet-helpers';
import { ANVIL_KEYS } from '../anvilAccounts';

const MINT_ABI = parseAbi(['function mint(address to, uint256 amount) external']);
const BUYER = privateKeyToAccount(ANVIL_KEYS[40] as Hex);
const SELLER = privateKeyToAccount(ANVIL_KEYS[41] as Hex);
const PAYMENT = 10n ** 18n;
const KEPT_PREFIX = 'figaro-kept-witness-content';
/** A standard the request does not name: a presentation of it does not
 *  verify against the request, on the standard alone. */
const OTHER_STANDARD = 'e2e-another-presentation-standard';

/** The registered clause that declares the two formats, with its fields. */
let CLAUSE: { key: Hex; request: string; presentation: string; stage: number };
let COMMERCE: Hex;

/** The request this spec writes, held by `holder`. */
function request(holder: PresentationRequestV1['holder']): string {
    return encodePresentationRequest({ holder, standard: SD_JWT_VC_STANDARD, query: { claims: [{ path: ['licensed'] }] }, issuers: [] });
}

/** A presentation of another standard than the request's, made for `c`. */
function otherStandardPresentation(c: Commitment, contract: Hex): string {
    const { challenge, audience } = presentationChallenge(c, LOCAL_ANVIL.id, contract);
    return encodePresentation({ standard: OTHER_STANDARD, presentation: { challenge, audience } });
}

/** One order of BUYER and SELLER composing commerce and the clause, its
 *  request held by `holder`. */
async function order(holder: PresentationRequestV1['holder'], core: Hex, token: Hex) {
    const nonce = `${Date.now()}-${holder}`;
    const { agreement, checkoutHash } = buildOrderAgreement(BUYER.address, SELLER.address, {
        [COMMERCE]: { lineItems: [{ itemId: `credential-${nonce}`, name: 'Licensed work', quantity: 1, unitPrice: PAYMENT.toString() }] },
        [CLAUSE.key]: { [CLAUSE.request]: request(holder) },
    }, specSource());
    // A local chain mines only when a transaction arrives, so its latest block can be
    // hours old; the commit's own block carries the present time. Mine one block first,
    // so the deadline is read from a block of now.
    await advanceChainClock(0n);
    const { commitment, typedData } = buildCommitment({
        processId: `0x${'0'.repeat(64)}` as Hex,
        buyer: BUYER.address,
        seller: SELLER.address,
        token,
        payment: PAYMENT,
        runningTotal: PAYMENT,
        checkoutHash,
        salt: generateSalt(),
        commitDeadline: BigInt((await localPublicClient().getBlock()).timestamp) + 3600n,
    }, buildDomain(LOCAL_ANVIL.id, core));
    return { agreement: agreement as Agreement, commitment, typedData };
}

/** Paste `payload` into /sign as the seller and wait for the terms read. */
async function reviewAsSeller(page: Page, payload: CommitmentPayload): Promise<void> {
    await gotoAsWallet(page, SELLER.address, '/sign?e2e=devnet');
    await waitForConnected(page);
    await page.getByTestId('input-commitment-payload').fill(serializeCommitmentPayload(payload));
    await page.getByTestId('btn-parse-payload').click();
}

test.beforeAll(async () => {
    await primeRegisteredClauseSpecs();
    // Located by the name its spec carries over the specs the chain
    // registered, then checked by its declared formats: the test fails,
    // never skips, when no registered clause declares them.
    const key = keyOf('figaro-credential-proof');
    const spec = specSource().get(key) as ClauseSpec | undefined;
    const fields = spec ? presentationFieldsOf(spec) : null;
    expect(fields, 'a registered clause declares a presentation request and a presentation stage').toBeTruthy();
    CLAUSE = { key, ...fields! };
    COMMERCE = keyOf('figaro-commerce');
});

test.describe('A credential presentation, checked before signing and again on the audit page (devnet)', () => {
    test.setTimeout(300_000);

    test('/sign: the seller sees the outcome of the buyer\'s presentation, and its own attach panel names the order\'s challenge', async ({ page }) => {
        const config = readLocalDeploymentConfig();
        const core = config.figaroCore as Hex;
        const token = config.tokenAddress as Hex;
        const publicClient = localPublicClient();
        const committedForBuyer = async () => (await publicClient.getContractEvents({
            address: core, abi: CORE_ABI, eventName: 'OrderCommitted', args: { buyer: BUYER.address }, fromBlock: 0n,
        })).length;
        const committedBefore = await committedForBuyer();

        // A buyer-signed order whose request names the buyer, with the
        // buyer's presentation of another standard attached.
        const held = await order('buyer', core, token);
        const buyerSig = await BUYER.signTypedData(held.typedData);
        const attached: CommitmentPayload = {
            commitment: held.commitment, agreement: held.agreement, buyerSig,
            presentations: [{ clause: CLAUSE.key, stage: CLAUSE.stage, content: { [CLAUSE.presentation]: otherStandardPresentation(held.commitment, core) } }],
        };
        await reviewAsSeller(page, attached);
        const outcome = page.getByTestId('sign-presentations-outcome');
        await expect(outcome, 'the seller reads the outcome of the buyer\'s presentation before it signs').toHaveAttribute('data-kind', 'does-not-verify', { timeout: 60000 });
        await expect(outcome).toContainText(OTHER_STANDARD);
        await expect(outcome).toHaveAttribute('data-clause', CLAUSE.key.toLowerCase());
        await expect(page.getByTestId('sign-presentations-limits')).toContainText('gates nothing');

        // The same order with no presentation attached: unchecked.
        await reviewAsSeller(page, { commitment: held.commitment, agreement: held.agreement, buyerSig });
        await expect(page.getByTestId('sign-presentations-outcome'), 'no presentation attached is unchecked')
            .toHaveAttribute('data-kind', 'unchecked', { timeout: 60000 });
        await expect(page.getByTestId('sign-presentations-outcome')).toContainText('no presentation is attached');

        // A draft whose request names the seller: its own attach panel shows
        // the challenge and audience of this order on the direct path.
        const draft = await order('seller', core, token);
        await reviewAsSeller(page, { commitment: draft.commitment, agreement: draft.agreement });
        const { challenge, audience } = presentationChallenge(draft.commitment, LOCAL_ANVIL.id, core);
        await expect(page.getByTestId('sign-own-presentations-challenge'), 'the seller\'s panel names the order\'s challenge')
            .toHaveText(challenge, { timeout: 60000 });
        await expect(page.getByTestId('sign-own-presentations-audience')).toHaveText(audience);
        await expect(page.getByTestId('sign-presentations'), 'a request the seller holds is not checked against itself').toHaveCount(0);

        // Out of band: nothing reached the chain.
        expect(await committedForBuyer(), 'no OrderCommitted for the buyer').toBe(committedBefore);
    });

    test('audit: the seller attaches its presentation on /sign, files it at the stage from the rail\'s offer, and its page runs the check again; a page that holds none shows it unchecked', async ({ page }) => {
        const config = readLocalDeploymentConfig();
        const core = config.figaroCore as Hex;
        const coordinator = config.attestationCoordinator as Hex;
        const token = config.tokenAddress as Hex;
        const publicClient = localPublicClient();
        const wallet = (account: typeof BUYER) => createWalletClient({ account, chain: LOCAL_ANVIL, transport: http(RPC_URL) });
        const send = async (who: typeof BUYER, args: Parameters<ReturnType<typeof wallet>['writeContract']>[0]) => {
            const receipt = await publicClient.waitForTransactionReceipt({ hash: await wallet(who).writeContract(args) });
            expect(receipt.status, `${String(args.functionName)} succeeded`).toBe('success');
            return receipt;
        };

        // ── ATTACH, seller, on /sign: the buyer-signed order whose request
        //    names the seller; its own attach panel keeps what it loads. ──
        const built = await order('seller', core, token);
        const buyerSig = await BUYER.signTypedData(built.typedData);
        const attachedPresentation = otherStandardPresentation(built.commitment, core);
        await reviewAsSeller(page, { commitment: built.commitment, agreement: built.agreement, buyerSig });
        await page.getByTestId(`sign-own-presentations-input-${CLAUSE.key.toLowerCase()}`).fill(attachedPresentation, { timeout: 60000 });
        const presentationPrefix = `${KEPT_PREFIX}:${LOCAL_ANVIL.id}:${SELLER.address.toLowerCase()}:held-presentation:`;
        const keptPresentations = () => page.evaluate((prefix) => {
            const out: string[] = [];
            for (let i = 0; i < window.localStorage.length; i++) {
                const key = window.localStorage.key(i)!;
                if (key.startsWith(prefix)) out.push(key.slice(prefix.length));
            }
            return out;
        }, presentationPrefix);
        await expect.poll(keptPresentations, { timeout: 60000, message: 'the attach panel keeps the seller\'s presentation for its wallet' })
            .toHaveLength(1);

        // ── COMMIT, out of band: the same order, both signatures. ──
        const bonds = calculateBonds(PAYMENT, PAYMENT);
        await send(BUYER, { address: token, abi: MINT_ABI, functionName: 'mint', args: [BUYER.address, bonds.buyerBond] });
        await send(BUYER, { address: token, abi: MINT_ABI, functionName: 'mint', args: [SELLER.address, bonds.sellerBond] });
        await send(BUYER, { address: token, abi: ERC20_ABI, functionName: 'approve', args: [core, bonds.buyerBond] });
        await send(SELLER, { address: token, abi: ERC20_ABI, functionName: 'approve', args: [core, bonds.sellerBond] });
        const receipt = await send(BUYER, {
            address: core, abi: CORE_ABI, functionName: 'commit',
            args: [built.commitment, buyerSig, await SELLER.signTypedData(built.typedData)],
        });
        const committed = await publicClient.getContractEvents({
            address: core, abi: CORE_ABI, eventName: 'OrderCommitted',
            args: { buyer: BUYER.address }, fromBlock: receipt.blockNumber, toBlock: receipt.blockNumber,
        });
        expect(committed, 'OrderCommitted lands').toHaveLength(1);
        const processId = committed[0].args.processId as Hex;
        const orderHash = committed[0].args.orderHash as Hex;
        expect(await keptPresentations(), 'the presentation is kept under the committed order\'s hash, its clause and stage')
            .toEqual([`${orderHash}:${CLAUSE.key}:${CLAUSE.stage}`.toLowerCase()]);

        // Both parties witnessed the agreement: its locator is in their browser.
        const { uri } = await pinJSONToIPFS(built.agreement);
        await page.addInitScript(([keys, value]) => {
            try { for (const key of keys) window.localStorage.setItem(key, value); } catch { /* noop */ }
        }, [[agreementUriKey(BUYER.address, built.commitment.checkoutHash), agreementUriKey(SELLER.address, built.commitment.checkoutHash)], uri] as const);

        // ── ATTEST, seller: the rail offers the kept presentation at the
        //    clause's stage, and the seller files it with that one act. ──
        await gotoAsWallet(page, SELLER.address, `/orders/view?process=${processId}&e2e=devnet`);
        await waitForConnected(page);
        const witnessCap = page.locator(`[data-testid="capability-submit-clause-attestation"][data-clause-key="${CLAUSE.key}"]`);
        await expect(witnessCap, 'the rail derives the clause\'s presentation stage from its declaration').toBeVisible({ timeout: 60000 });
        const offer = page.getByTestId(`capability-input-${CLAUSE.key}-${CLAUSE.presentation}-preset`);
        await expect(offer, 'the rail offers the presentation the seller attached, naming the standard it declares').toContainText(OTHER_STANDARD, { timeout: 60000 });
        await offer.click();
        await witnessCap.getByTestId('capability-execute-submit-clause-attestation').click();
        const attestationOf = async () => (await publicClient.getContractEvents({
            address: coordinator, abi: ATTESTATION_COORDINATOR_ABI, eventName: 'Attestation', args: { processId }, fromBlock: 0n,
        })).find((e) => Number(e.args.stage) === CLAUSE.stage
            && (e.args.clauseId as string).toLowerCase() === CLAUSE.key.toLowerCase()
            && (e.args.attester as string).toLowerCase() === SELLER.address.toLowerCase());
        await expect.poll(async () => !!(await attestationOf()), {
            timeout: 60000, message: 'the seller\'s stage attestation lands on the chain',
        }).toBe(true);
        // The chain's fingerprint is that of the bytes the browser kept for
        // the filing, and they decode to exactly the presentation attached.
        const contentRef = ((await attestationOf())!.args.contentRef as Hex).toLowerCase();
        const keptWitness = await page.evaluate((key) => window.localStorage.getItem(key),
            `${KEPT_PREFIX}:${LOCAL_ANVIL.id}:${SELLER.address.toLowerCase()}:${[orderHash, CLAUSE.key, CLAUSE.stage, contentRef].join(':').toLowerCase()}`);
        expect(keptWitness, 'the filing\'s bytes are kept under the attestation\'s place').toBeTruthy();
        const keptBytes = (JSON.parse(keptWitness!) as { content: Hex }).content;
        expect(keccak256(keptBytes), 'the Attestation event\'s contentRef is the fingerprint of the kept bytes').toBe(contentRef);
        const decoded = decodeContentFromSpec(specSource().get(CLAUSE.key) as ClauseSpec, keptBytes, { stage: CLAUSE.stage });
        expect(decoded[CLAUSE.presentation], 'the filed presentation is exactly the one attached on /sign').toBe(attachedPresentation);

        // ── AUDIT, seller: the page holds the kept copy and checks it again. ──
        await gotoAsWallet(page, SELLER.address, `/audit/view?process=${processId}&e2e=devnet`);
        await waitForConnected(page);
        const card = page.getByTestId(`audit-presentations-${orderHash}`);
        const outcome = card.getByTestId(`audit-presentations-${orderHash}-outcome`);
        await expect(outcome, 'the kept presentation is checked again against the signed request').toHaveAttribute('data-kind', 'does-not-verify', { timeout: 60000 });
        await expect(outcome).toContainText(OTHER_STANDARD);
        await expect(outcome).toContainText('presented by the seller');
        const at = Number(await card.getByTestId(`audit-presentations-${orderHash}-time`).getAttribute('data-at'));
        const latest = Number((await publicClient.getBlock({ blockTag: 'latest' })).timestamp);
        expect(at, 'the check used the chain\'s time, no later than its latest block').toBeLessThanOrEqual(latest);
        expect(at).toBeGreaterThanOrEqual(Number((await publicClient.getBlock({ blockNumber: receipt.blockNumber })).timestamp));

        // ── AUDIT, buyer, in a browser that holds no copy: unchecked. ──
        await page.evaluate((prefix) => {
            for (let i = window.localStorage.length - 1; i >= 0; i--) {
                const key = window.localStorage.key(i)!;
                if (key.startsWith(prefix)) window.localStorage.removeItem(key);
            }
        }, KEPT_PREFIX);
        await gotoAsWallet(page, BUYER.address, `/audit/view?process=${processId}&e2e=devnet`);
        await waitForConnected(page);
        const unheld = page.getByTestId(`audit-presentations-${orderHash}-outcome`);
        await expect(unheld, 'a page that holds no presentation shows the request unchecked').toHaveAttribute('data-kind', 'unchecked', { timeout: 60000 });
        await expect(unheld).toContainText('no presentation is attached');
    });
});
