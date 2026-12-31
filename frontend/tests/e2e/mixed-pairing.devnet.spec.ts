/**
 * mixed-pairing.devnet.spec.ts — HUMAN BUYER × AGENT CANDIDATE: the dispatch
 * race across BOTH worlds in one race, end to end.
 *
 * The parity claim, proven live: a human buyer's browser and an agent's
 * headless service exchange the SAME artifacts — only the transport differs
 * per candidate.
 *
 *   - The AGENT courier (anvil[30]) is a Node HTTP service run BY THIS SPEC —
 *     real key, real signatures, no browser, no UI. Its member profile
 *     declares `services.rest`, which is what makes it an agent candidate:
 *     the buyer's race POSTs the unsigned draft to the endpoint (the
 *     HttpChannel wire: 200 = countersigned, 204 = declined) and the HTTP
 *     response IS the reply. It prices at 1.5 — the cheapest — so the AGENT
 *     wins a race that also has a human in it.
 *   - The HUMAN courier (anvil[29], posted 2) counter-signs on their own
 *     /sign tab over the wallet coordination channel — same race, other
 *     transport, proving coexistence.
 *   - The winner being an agent, the commit-ready payload (both signatures)
 *     is ALSO delivered to its endpoint; once the root lands, the spec, with
 *     the agent wallet's own key, approves its bond and broadcasts the commit
 *     from that payload — no browser ever acts for the agent wallet. No SDK
 *     agent code sends this commit.
 *
 * Every order and every answer travels sealed. The merchant and the human
 * courier each make a sealing key on their profile's Agents page, in the
 * browser context their tabs share, and publish it; the agent's profile
 * publishes the key its service opens drafts with. The buyer publishes none:
 * its wallet signs a reply key into each draft, and each answer is sealed to
 * it. No party is offered a way to send an order unsealed.
 *
 * Value legs from chain: agent nets exactly its posted price, the human
 * courier (who counter-signed and lost) nets exactly zero, escrow to
 * baseline.
 *
 * Cast: buyer anvil[14] · merchant anvil[6] · human courier
 * anvil[29] · AGENT courier anvil[30].
 *
 * No evmSnapshot/evmRevert — devnet is a mainnet rehearsal.
 * Requires Anvil + ./scripts/deploy-local.sh + populate-test-data + Kubo + :3100.
 */
import { createServer, type Server } from 'node:http';
import { test, expect } from './devnet-multi-test';
import { createWalletClient, http, parseUnits, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import {
    confirmAgreementPreviews, chainProfileReader, publishSealingKeys, chainDesignReader, RPC_URL, LOCAL_ANVIL, standAtDeliveryDevice,
    localPublicClient,
} from './devnet-helpers';
import { specSource } from '@/lib/shared/clauseSpecSource';
import { ANVIL_ACCOUNTS, ANVIL_KEYS } from '../anvilAccounts';
import { CORE_ABI } from '@/lib/core/contracts';
import { calculateBonds } from '@figaro-protocol/sdk';
import { generateOrderKeypair, openSealedOrder, parseSealedOrderMessage, signedSealingKey } from '@figaro-protocol/sdk/handoff';
import {
    makeHttpOfferResponder,
    makeSellerRaceHandler,
    deserializeCommitmentPayload,
    type CommitmentPayload,
    type OfferPolicy,
} from '@figaro-protocol/sdk/agent';
import { TEST_TOKEN_ABI, committedOrders, mintTestTokens, placeOrder, resolveProcess, seedCourier, sendSealed, ensureDeliveryBound, sendAs, answerDraftInTab, closeRace, processBalances, openRace, expectReplied, acceptCommitted, coreTokenBalances } from './devnet-steps';


const BUYER = ANVIL_ACCOUNTS[14] as Hex;
const MERCHANT = ANVIL_ACCOUNTS[6] as Hex;
const HUMAN_COURIER = ANVIL_ACCOUNTS[29] as Hex;  // posted 2, countersigns in a tab
const AGENT_ACCOUNT = privateKeyToAccount(ANVIL_KEYS[30]);                 // posted 1.5, answers over HTTP
const AGENT_COURIER = AGENT_ACCOUNT.address as Hex;
/** The sealing key the agent's service opens drafts with; its profile publishes the public half. */
const AGENT_SEALING = generateOrderKeypair();
const AGENT_PORT = 8993;
const AGENT_ENDPOINT = `http://127.0.0.1:${AGENT_PORT}`;

const CORS_HEADERS = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'content-type, accept',
    'Access-Control-Allow-Private-Network': 'true',
} as const;

test.describe('MIXED PAIRING — a human buyer races an agent service and a human courier together (devnet)', () => {
    test.setTimeout(480_000);

    test('agent candidate replies over HTTP, beats the human courier, receives the commit-ready payload, and the agent wallet\'s own key commits it', async ({ page }) => {

        const { core, token } = coreTokenBalances();
        const publicClient = localPublicClient();
        const agentWallet = createWalletClient({ account: AGENT_ACCOUNT, chain: LOCAL_ANVIL, transport: http(RPC_URL) });

        await standAtDeliveryDevice(page);

        // ── THE AGENT: a real headless service holding anvil[12]'s key.
        //    Race drafts hit the SDK responder (counterSignDraft behind the
        //    two floors); the commit-ready payload (both sigs) is stashed for
        //    the broadcast step. Shape-dispatch exactly as the operator doc
        //    describes. ──
        const policy: OfferPolicy = { tokenAllowlist: [token], maxValue: parseUnits('1000', 18) };
        const respondToRaceDraft = makeHttpOfferResponder(
            // The agent reads its OWN profile when a draft arrives (a draft under
            // a process design it has not bound is refused) and runs the sign gate
            // over the clause specs and the design the draft names.
            makeSellerRaceHandler(agentWallet, { chainId: LOCAL_ANVIL.id, core }, {
                chainClient: publicClient, accept: () => true, policy, specs: specSource(), readDesign: chainDesignReader(), readProfile: chainProfileReader(),
            }),
            // The agent opens each draft sealed to its published key and seals
            // its answer to the reply key the buyer signed into the draft.
            {
                sealing: { address: AGENT_COURIER, sealingPrivateKeyHex: AGENT_SEALING.privateKeyHex, deployment: { chainId: LOCAL_ANVIL.id, contract: core } },
                readProfile: chainProfileReader(),
            },
        );
        let commitReady: CommitmentPayload | null = null;
        const agentServer: Server = createServer((req, res) => {
            if (req.method === 'OPTIONS') {
                res.writeHead(204, CORS_HEADERS);
                res.end();
                return;
            }
            let body = '';
            req.on('data', (chunk) => { body += chunk; });
            req.on('end', () => {
                void (async () => {
                    try {
                        // Every delivery arrives sealed to the agent's key.
                        const opened = await openSealedOrder({
                            message: parseSealedOrderMessage(body),
                            recipientAddress: AGENT_COURIER,
                            recipientPrivateKeyHex: AGENT_SEALING.privateKeyHex,
                            deployment: { chainId: LOCAL_ANVIL.id, contract: core },
                        });
                        const payload = deserializeCommitmentPayload(opened.payload);
                        if (payload.buyerSig && payload.sellerSig) {
                            // The winner's commit-ready delivery.
                            commitReady = payload;
                            res.writeHead(200, { ...CORS_HEADERS, 'content-type': 'application/json' });
                            res.end('{}');
                            return;
                        }
                        const out = await respondToRaceDraft(body);
                        res.writeHead(out.status, { ...CORS_HEADERS, 'content-type': 'application/json' });
                        res.end(out.body);
                    } catch {
                        res.writeHead(400, CORS_HEADERS);
                        res.end();
                    }
                })();
            });
        });
        await new Promise<void>((resolve) => agentServer.listen(AGENT_PORT, resolve));

        try {
            // ── GATES (idempotent): process design, Aurora's undesignated binding,
            //    the two couriers (human posted 2 / agent posted 1.5 +
            //    services.rest), funding. ──
            const { deliverySlug, deliveryHash } = await ensureDeliveryBound(page, MERCHANT);
            await seedCourier(ANVIL_KEYS[29], 'Race Courier (cheap)', '2', deliveryHash);
            await seedCourier(ANVIL_KEYS[30], 'Race Courier (agent)', '1.5', deliveryHash, {
                services: { rest: AGENT_ENDPOINT },
                handoffSealingKey: await signedSealingKey({
                    member: AGENT_COURIER, chainId: LOCAL_ANVIL.id, publicKeyHex: AGENT_SEALING.publicKeyHex,
                    sign: (typedData) => AGENT_ACCOUNT.signTypedData(typedData),
                }),
            });
            await mintTestTokens([BUYER, HUMAN_COURIER, AGENT_COURIER], parseUnits('1000', 18));

            // ── SEALING KEYS: the merchant and the human courier publish
            //    theirs from their own Agents page, in this browser context,
            //    which keeps the private halves their tabs open orders with. ──
            await publishSealingKeys(page, [MERCHANT, HUMAN_COURIER]);

            const queryCommitted = () => committedOrders(BUYER);
            const committedBefore = (await queryCommitted()).length;
            const balances = await processBalances(BUYER, {
                'the merchant': MERCHANT, 'the winning agent': AGENT_COURIER, 'the losing human courier': HUMAN_COURIER,
            });

            // ── CHECKOUT + RACE: the agent's reply arrives over HTTP with no
            //    tab anywhere; the human counter-signs on /sign. ──
            const [agentRow, humanRow] = await openRace(page, {
                buyer: BUYER, merchant: MERCHANT, slug: deliverySlug, candidates: [AGENT_COURIER, HUMAN_COURIER],
                // Each courier publishes a sealing key: every draft goes sealed,
                // and the panel offers no other way.
                onOffered: () => expect(page.getByTestId('race-panel').getByRole('checkbox')).toHaveCount(0),
            });

            // THE mixed-pairing assert: the agent replied over HTTP — no
            // browser, no tab, no channel — before any human acted.
            await expectReplied(agentRow, "the AGENT's countersignature arrives over its HTTP endpoint", 30000);

            // The human courier counter-signs on their own tab — the OTHER
            // transport, same race.
            await answerDraftInTab(page, HUMAN_COURIER, 'btn-counter-sign-return', {
                // The buyer signed a reply key into its sealed draft: the answer
                // goes sealed to it.
                beforeAct: (humanTab) => expect(humanTab.getByTestId('answer-destination')).toHaveAttribute('data-destination', 'reply-key', { timeout: 30000 }),
            });
            await expectReplied(humanRow, "the human courier's countersignature lands too");

            // Cheapest AVAILABLE wins: the agent at 1.5 beats the human at 2.
            await closeRace(page, AGENT_COURIER, 'the AGENT wins the mixed race');

            // ── PLACE; the commit-ready payload is delivered to the agent's
            //    endpoint (dual delivery — the channel relay also goes out). ──
            await placeOrder(page);
            await confirmAgreementPreviews(page, 2);
            // The merchant publishes a sealing key: the root order goes sealed over XMTP.
            await page.getByTestId('commitment-sealing-sealed').waitFor({ state: 'visible', timeout: 30000 });
            await sendSealed(page);
            await expect.poll(() => commitReady !== null, {
                timeout: 60000, message: "the agent's endpoint receives the commit-ready payload (both signatures)",
            }).toBe(true);
            expect(commitReady!.buyerSig, 'the delivered payload carries the buyer signature').toBeTruthy();
            expect(commitReady!.sellerSig, "…and the agent's own countersignature").toBeTruthy();

            // ── ROOT accept (merchant, human UI). ──
            const rootEvent = await acceptCommitted(page, BUYER, MERCHANT, committedBefore, 'the root committed against the merchant', { landed: 'the root commits' });
            const processId = rootEvent.args.processId!;
            await balances.expectBonded(rootEvent.args);

            // ── THE AGENT WALLET'S KEY COMMITS: approve the bond, submit the
            //    commit — headless, the agent wallet's key and gas, sent by
            //    this spec from the commit-ready payload the endpoint received. ──
            const c = commitReady!.commitment;
            // calculateBonds(runningTotal, payment): seller bonds 2× the
            // CUMULATIVE value at this depth, not 2× its own payment.
            const agentBond = calculateBonds(c.runningTotal, c.payment).sellerBond;
            await sendAs(AGENT_ACCOUNT, { address: token, abi: TEST_TOKEN_ABI, functionName: 'approve', args: [core, agentBond] });
            await sendAs(AGENT_ACCOUNT, {
                address: core, abi: CORE_ABI, functionName: 'commit',
                args: [c, commitReady!.buyerSig!, commitReady!.sellerSig!],
            });

            const courierEvent = (await queryCommitted())[committedBefore + 1];
            expect(courierEvent.args.processId, 'the raced order extends the same process').toBe(processId);
            expect(courierEvent.args.seller?.toLowerCase(), 'the committed seller IS the agent wallet')
                .toBe(AGENT_COURIER.toLowerCase());
            expect(courierEvent.args.payment, "committed at the agent's posted 1.5").toBe(parseUnits('1.5', 18));
            // The agent bonded twice the running total from its own wallet.
            await balances.expectBonded(courierEvent.args);

            // ── RESOLVE + resolution: the agent nets its price; the human
            //    who counter-signed and lost nets exactly zero. ──
            await resolveProcess(page, BUYER, processId);
            await balances.expectSettled();
        } finally {
            await new Promise<void>((resolve) => agentServer.close(() => resolve()));
        }
    });
});
