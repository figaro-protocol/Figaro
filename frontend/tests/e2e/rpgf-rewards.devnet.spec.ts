/**
 * rpgf-rewards.devnet.spec.ts
 *
 * The designer-rewards distribution's runtime surface at /rewards, against the
 * count-it-when-it-happens design: `UsageCounter` counts each seller of each
 * resolved process as ONE count of the process design its first order names,
 * once the seller's member stake has stood the counter's seasoning time;
 * counts fall into periods; and `RpgfMinter.claim` mints a closed period's
 * allocation to the designer of record, `allocation · tally / total`. There is no root to
 * post, no bond, no challenge and no forum, so this spec drives none of that.
 *
 * TIME IS ADVANCED, NOT COMPRESSED. The counter's seasoning time and its
 * periods are the deployment's (`script/DeployBase.s.sol`), measured in months.
 * This spec moves the chain's clock (`evm_increaseTime`) past the seasoning
 * time and later past the open period's end, a jump that expires nothing,
 * since every deadline a spec signs is derived from chain time at signing and
 * the specs run one at a time. Devnet is a mainnet REHEARSAL, not a sandbox.
 *
 * SEASONING IS DRIVEN, NOT DODGED. The spec registers a process design of its
 * own and records its first process at once: the counter attributes the
 * process (`ProcessAttributed`) and counts nothing, because the process design
 * has not stood the seasoning time. Once the clock has moved past it, the same
 * seller is counted with no proof, under the stored attribution.
 *
 * THE TALLY IS THE PAIRS. The scenario runs three processes through three
 * sellers and asserts one count for each.
 *
 * The scenario mints real protocol history (staked sellers, a registered
 * process design, signed and committed orders whose agreements name it, the
 * resolves), records the uses on `UsageCounter` — permissionless, with no UI of
 * its own by design (the rewards hook READS accrual, it never records) — then
 * drives the UI through accruing → claimable → claimed, asserting the florins
 * actually arrive.
 *
 * Depends on populate-test-data (the registered clauses) and the
 * devnet-authoring gate.
 */
import { test, expect, gotoAsWallet } from './devnet-multi-test';
import { createWalletClient, formatUnits, http, keccak256, parseAbi, parseEther, parseUnits, stringToHex, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import {
    MEMBERS_REGISTRY_ABI,
    KEY_REGISTRY_ABI, PROCESS_DESIGN_KIND,
    buildCommitment,
    buildDomain,
    buildProvenanceInclusionProof,
    calculateBonds,
    computeCheckoutHash,
    generateSalt,
    type Agreement,
    type Commitment,
} from '@figaro-protocol/sdk';
import { advanceChainClock, localPublicClient, readLocalDeploymentConfig, LOCAL_ANVIL, RPC_URL, keyOf, primeRegisteredClauseSpecs, scanContractEvents, waitForConnected } from './devnet-helpers';
import { ANVIL_ACCOUNTS, ANVIL_KEYS } from '../anvilAccounts';
import { CORE_ABI } from '@/lib/core/contracts';
import { RPGF_MINTER_ABI, USAGE_COUNTER_ABI } from "@figaro-protocol/sdk";

const ERC20_ABI = parseAbi([
    'function balanceOf(address) view returns (uint256)',
    'function approve(address, uint256) returns (bool)',
    'function mint(address, uint256) returns ()',
]);
const ZERO = `0x${'0'.repeat(64)}` as Hex;

// The designer of record: anvil[0] registers this run's process design, so
// it is the registeredBy the minter pays — and the wallet whose /rewards view
// shows the accrual.
const AUTHOR = ANVIL_ACCOUNTS[0] as Hex;
// Scenario-dedicated wallets: buyer anvil[18]; the three floor sellers are
// anvil[19] plus the spec-dedicated 34/35 (the accounts bump past 34 exists for
// them; past index 19 they carry launch ETH but no tokens, so the cycle
// self-mints their MOCK bond).
const TRADE_BUYER_KEY = ANVIL_KEYS[18];
const SELLER_KEYS = [ANVIL_KEYS[19], ANVIL_KEYS[34], ANVIL_KEYS[35]] as const;
test.beforeAll(async () => {
    // Clause KEYS, located by the names their specs carry over the specs the
    // chain registered — never a hardcoded key.
    await primeRegisteredClauseSpecs();
});

test.describe('designer rewards — usage accrues, the UI reads it (devnet)', () => {
    test.setTimeout(300_000);

    test('resolved processes count under their process design, and /rewards shows the designer its accrual', async ({ page }) => {
        const config = readLocalDeploymentConfig();
        const minter = config.rpgfMinter as Hex;
        const counter = config.usageCounter as Hex;
        const core = config.figaroCore as Hex;
        const token = config.tokenAddress as Hex;
        const membersRegistry = config.membersRegistry as Hex;
        const processRegistry = (process.env.NEXT_PUBLIC_KEY_REGISTRY ?? config.keyRegistry) as Hex;
        expect(minter, 'the RPGF minter is deployed (deploy-local.sh writes its address)').toBeTruthy();
        expect(counter, 'the UsageCounter is deployed (deploy-local.sh writes its address)').toBeTruthy();
        expect(core && token && membersRegistry && processRegistry, 'full deployment record').toBeTruthy();

        const COMMERCE_CLAUSE = keyOf('figaro-commerce');
        const publicClient = localPublicClient();
        const chainId = LOCAL_ANVIL.id;
        const buyerAccount = privateKeyToAccount(TRADE_BUYER_KEY);
        const buyerWallet = createWalletClient({ account: buyerAccount, chain: LOCAL_ANVIL, transport: http(RPC_URL) });
        const authorAccount = privateKeyToAccount(ANVIL_KEYS[0] as Hex);
        const authorWallet = createWalletClient({ account: authorAccount, chain: LOCAL_ANVIL, transport: http(RPC_URL) });
        const receipt = (hash: Hex) => publicClient.waitForTransactionReceipt({ hash });
        const payment = parseEther('1');

        // ── This run's process design, registered by the designer of record.
        //    The registry checks no content; the agreements below name it. ──
        const nonce = `${Date.now()}`;
        const DESIGN = keccak256(stringToHex(`rpgf-e2e-process-design-${nonce}`));
        const AGREEMENT_HASH = keccak256(stringToHex(`rpgf-e2e-agreement-${nonce}`));
        const designStake = (await publicClient.readContract({
            address: processRegistry, abi: KEY_REGISTRY_ABI, functionName: 'registrationDeposit',
        })) as bigint;
        await receipt(await authorWallet.writeContract({
            address: processRegistry, abi: KEY_REGISTRY_ABI, functionName: 'register',
            args: [PROCESS_DESIGN_KIND, DESIGN, `ipfs://rpgf-e2e-${nonce}`], value: designStake,
        }));

        // ── One process for one seller (real protocol history, never mocks):
        //    a live stake → a signed agreement naming the process design → both
        //    bonds → commit → resolve. Returns the order as signed. ──
        // A seller's live MembersRegistry stake. Idempotent across runs. Every
        // seller stakes before the clock passes the seasoning time, so each
        // one counts once its process resolves.
        async function stake(sellerKey: Hex): Promise<void> {
            const sellerAccount = privateKeyToAccount(sellerKey);
            const sellerWallet = createWalletClient({ account: sellerAccount, chain: LOCAL_ANVIL, transport: http(RPC_URL) });
            const live = await publicClient.readContract({
                address: membersRegistry, abi: MEMBERS_REGISTRY_ABI, functionName: 'registered', args: [sellerAccount.address],
            });
            if (live) return;
            const deposit = (await publicClient.readContract({
                address: membersRegistry, abi: MEMBERS_REGISTRY_ABI, functionName: 'registrationDeposit',
            })) as bigint;
            await receipt(await sellerWallet.writeContract({
                address: membersRegistry, abi: MEMBERS_REGISTRY_ABI, functionName: 'register',
                args: ['ipfs://rpgf-e2e-trade-seller'], value: deposit,
            }));
        }

        async function resolveOne(sellerKey: Hex): Promise<Commitment> {
            const sellerAccount = privateKeyToAccount(sellerKey);
            const sellerWallet = createWalletClient({ account: sellerAccount, chain: LOCAL_ANVIL, transport: http(RPC_URL) });

            // 1. The seller holds a live MembersRegistry stake.
            await stake(sellerKey);

            // 2. The agreement: commerce, a root's empty topology leaf, and the
            //    provenance leaf naming the process design.
            const agreement: Agreement = {
                version: 'a1',
                buyer: buyerAccount.address,
                seller: sellerAccount.address,
                clauses: [{
                    clause: COMMERCE_CLAUSE,
                    data: { lineItems: [{ itemId: 'rpgf-e2e', name: 'RPGF e2e item', quantity: 1, unitPrice: payment.toString() }] },
                }],
                follows: [],
                provenance: { agreementHash: AGREEMENT_HASH, processDesignHash: DESIGN },
            };
            const checkoutHash = computeCheckoutHash(agreement);

            // 3. Sign + commit (both parties bond; the buyer broadcasts). Root
            //    orders sign processId = 0 — the chain derives the real id.
            const chainNow = (await publicClient.getBlock({ blockTag: 'latest' })).timestamp;
            const { commitment, typedData } = buildCommitment(
                {
                    processId: ZERO, buyer: buyerAccount.address, seller: sellerAccount.address, token, payment,
                    runningTotal: payment, checkoutHash, salt: generateSalt(), commitDeadline: chainNow + 3600n,
                },
                buildDomain(chainId, core),
            );
            // No sign gate: the provenance leaf names a design by a bare key, with
            // no design document behind it, and the gate refuses a design it
            // cannot read. The counter reads no design document either: it
            // opens the leaf against the signed fingerprint.
            const buyerSig = await buyerWallet.signTypedData(typedData);
            const sellerSig = await sellerWallet.signTypedData(typedData);
            const { buyerBond, sellerBond } = calculateBonds(payment, payment);
            const sellerFunds = (await publicClient.readContract({
                address: token, abi: ERC20_ABI, functionName: 'balanceOf', args: [sellerAccount.address],
            })) as bigint;
            if (sellerFunds < sellerBond) {
                await receipt(await sellerWallet.writeContract({
                    address: token, abi: ERC20_ABI, functionName: 'mint', args: [sellerAccount.address, sellerBond * 10n],
                }));
            }
            await receipt(await buyerWallet.writeContract({ address: token, abi: ERC20_ABI, functionName: 'approve', args: [core, buyerBond] }));
            await receipt(await sellerWallet.writeContract({ address: token, abi: ERC20_ABI, functionName: 'approve', args: [core, sellerBond] }));
            const commitReceipt = await receipt(await buyerWallet.writeContract({
                address: core, abi: CORE_ABI, functionName: 'commit', args: [commitment, buyerSig, sellerSig],
            }));
            expect(commitReceipt.status).toBe('success');
            const committed = await publicClient.getContractEvents({
                address: core, abi: CORE_ABI, eventName: 'OrderCommitted',
                args: { buyer: buyerAccount.address }, fromBlock: commitReceipt.blockNumber,
            });
            const processId = committed[committed.length - 1].args.processId as Hex;

            // 4. Resolve — usage is what a RESOLVED process leaves behind.
            await receipt(await buyerWallet.writeContract({
                address: core, abi: CORE_ABI, functionName: 'resolveProcess', args: [processId, [commitment]],
            }));
            // 5. The first order's record names the process design, with the
            //    provenance leaf's proof under the signed fingerprint.
            const { proof } = buildProvenanceInclusionProof(agreement);
            await receipt(await buyerWallet.writeContract({
                address: counter, abi: USAGE_COUNTER_ABI, functionName: 'recordUse', args: [commitment, AGREEMENT_HASH, DESIGN, proof],
            }));
            const attributed = await publicClient.getContractEvents({
                address: counter, abi: USAGE_COUNTER_ABI, eventName: 'ProcessAttributed', args: { processId }, fromBlock: commitReceipt.blockNumber,
            });
            expect(attributed.map((e) => e.args.processDesignHash), 'the first order attributes the process').toEqual([DESIGN]);
            return commitment;
        }

        const accrual = async (period: number) =>
            (await publicClient.readContract({
                address: counter, abi: USAGE_COUNTER_ABI, functionName: 'tallyOf', args: [DESIGN, period],
            })) as bigint;

        // ── Seasoning: the first process attributes and counts nothing ─────
        const seasoning = (await publicClient.readContract({ address: counter, abi: USAGE_COUNTER_ABI, functionName: 'seasoning' })) as bigint;
        expect(seasoning, 'the devnet counter waits a seasoning time').toBeGreaterThan(0n);
        for (const key of SELLER_KEYS) await stake(key);
        const first = await resolveOne(SELLER_KEYS[0]);
        const openBefore = (await publicClient.readContract({ address: counter, abi: USAGE_COUNTER_ABI, functionName: 'currentPeriod' })) as number;
        expect(await accrual(openBefore), 'a process design not yet seasoned counts nothing').toBe(0n);
        await advanceChainClock(seasoning + 5n);
        // Counted now with no proof, under the stored attribution.
        await receipt(await buyerWallet.writeContract({
            address: counter, abi: USAGE_COUNTER_ABI, functionName: 'recordUse', args: [first, ZERO, ZERO, []],
        }));
        const period = (await publicClient.readContract({ address: counter, abi: USAGE_COUNTER_ABI, functionName: 'currentPeriod' })) as number;

        // ── The tally: one count for each seller of each process ───────────
        expect(await accrual(period), 'one process, one seller: one count').toBe(1n);
        await resolveOne(SELLER_KEYS[1]);
        await resolveOne(SELLER_KEYS[2]);
        const tally = await accrual(period);
        expect(tally, 'three processes of one seller each: three counts').toBe(3n);

        // ── The designer-side membership gate ─────────────────────────────
        const authorLive = await publicClient.readContract({
            address: membersRegistry, abi: MEMBERS_REGISTRY_ABI, functionName: 'registered', args: [AUTHOR],
        });
        // The period card names the stake a claim needs exactly when the
        // chain says the author holds none (RewardsView reads the same
        // `registered` the minter reads, in the read that renders the card).
        await gotoAsWallet(page, AUTHOR, '/rewards?e2e=devnet');
        await page.getByTestId('rewards-page').waitFor({ timeout: 30000 });
        await waitForConnected(page);
        await page.getByTestId(`period-card-${period}`).waitFor({ timeout: 60000 });
        await expect(page.getByTestId(`member-stake-note-${period}`), authorLive
            ? 'the author holds a live member stake: no note asks for one'
            : 'the page names the live member stake a claim needs')
            .toHaveCount(authorLive ? 0 : 1, { timeout: 60000 });
        if (!authorLive) {
            const deposit = (await publicClient.readContract({
                address: membersRegistry, abi: MEMBERS_REGISTRY_ABI, functionName: 'registrationDeposit',
            })) as bigint;
            await receipt(await authorWallet.writeContract({
                address: membersRegistry, abi: MEMBERS_REGISTRY_ABI, functionName: 'register',
                args: ['ipfs://rpgf-e2e-author'], value: deposit,
            }));
        }
        expect(await publicClient.readContract({
            address: membersRegistry, abi: MEMBERS_REGISTRY_ABI, functionName: 'registered', args: [AUTHOR],
        }), 'the designer holds a live member stake (chain fact)').toBe(true);

        // ── The UI reads it: the author of record opens /rewards ──────────
        await gotoAsWallet(page, AUTHOR, '/rewards?e2e=devnet');
        await page.getByTestId('rewards-page').waitFor({ timeout: 30000 });
        await waitForConnected(page);

        const card = page.getByTestId(`period-card-${period}`);
        await card.waitFor({ timeout: 60000 });
        await expect(page.getByTestId(`period-accrual-${period}-${DESIGN.toLowerCase()}`), 'the designer sees the process design it registered, with the counts the chain holds')
            .toContainText(`${tally.toString()} counts: one for each seller of each process`, { timeout: 60000 });
        // The period total is the sum over EVERY process design that accrued in
        // this period, on a chain other specs also trade on: the page shows the
        // counter's own figure, read out of band.
        const totalNow = (await publicClient.readContract({
            address: counter, abi: USAGE_COUNTER_ABI, functionName: 'totalTallyIn', args: [period],
        })) as bigint;
        expect(totalNow, 'the period total covers this process design').toBeGreaterThanOrEqual(tally);
        await expect(page.getByTestId(`period-total-tally-${period}`).locator('span.font-mono').first(), 'the page shows the counter\'s period total')
            .toHaveText(totalNow.toString());

        // ── The period is honestly ACCRUING: no claim is offered ─────────
        const periodClosed = (await publicClient.readContract({
            address: counter, abi: USAGE_COUNTER_ABI, functionName: 'periodClosed', args: [period],
        })) as boolean;
        expect(periodClosed, 'the period is still open immediately after recording').toBe(false);
        await expect(page.getByTestId(`period-status-${period}`)).toHaveText('accruing');
        await expect(page.getByTestId(`period-accruing-${period}`)).toBeVisible();
        await expect(page.getByTestId(`claim-${period}`), 'an open period offers no claim').toHaveCount(0);

        // ── Close the period by advancing the chain, not by sleeping ──────
        // Devnet periods are the deployment's (DeployBase.s.sol). Advance just
        // past THIS period's end, which expires nothing: every deadline a spec
        // signs is derived from chain time at signing, and the specs that
        // follow sign after the jump. Nothing is snapshotted or reverted.
        const periodEnd = (await publicClient.readContract({
            address: counter, abi: USAGE_COUNTER_ABI, functionName: 'periodEnd', args: [period],
        })) as bigint;
        const now = (await publicClient.getBlock()).timestamp;
        expect(periodEnd > now, 'the period must still be open at this point').toBe(true);
        await advanceChainClock(periodEnd - now + 5n);
        expect(
            (await publicClient.readContract({
                address: counter, abi: USAGE_COUNTER_ABI, functionName: 'periodClosed', args: [period],
            })) as boolean,
            'the period must be closed once the chain is past its end',
        ).toBe(true);

        // ── The UI follows the chain: accruing → claimable ────────────────
        const quoted = (await publicClient.readContract({
            address: minter, abi: RPGF_MINTER_ABI, functionName: 'claimable',
            args: [period, AUTHOR, [DESIGN]],
        })) as bigint;
        expect(quoted, 'a closed period with counted uses owes its designer something').toBeGreaterThan(0n);

        await gotoAsWallet(page, AUTHOR, '/rewards?e2e=devnet');
        await expect(page.getByTestId(`period-status-${period}`)).toHaveText('claimable');
        const claimButton = page.getByTestId(`claim-${period}`);
        await expect(claimButton, 'a closed period offers the claim').toBeVisible();

        // ── The share the rule gives, computed out of band ────────────────
        // The minter releases, for each period with a counted use, a
        // `divisor`-th of the reserve left, finalizing periods in order; the
        // designer's share is that release times its designs' tally over the
        // period's total, rounded down. The UI claims every process design
        // the wallet registered (live, unclaimed) that accrued in the period.
        const [reserve, divisor, releasedStored, finalizedThrough] = await Promise.all(
            (['reserve', 'divisor', 'released', 'finalizedThrough'] as const).map((fn) =>
                publicClient.readContract({ address: minter, abi: RPGF_MINTER_ABI, functionName: fn }) as Promise<bigint>),
        );
        let release: bigint;
        if (finalizedThrough > BigInt(period)) {
            release = (await publicClient.readContract({ address: minter, abi: RPGF_MINTER_ABI, functionName: 'alloc', args: [period] })) as bigint;
        } else {
            let releasedSoFar = releasedStored;
            release = 0n;
            for (let q = Number(finalizedThrough); q <= period; q++) {
                const totalQ = (await publicClient.readContract({
                    address: counter, abi: USAGE_COUNTER_ABI, functionName: 'totalTallyIn', args: [q],
                })) as bigint;
                release = totalQ === 0n ? 0n : (reserve - releasedSoFar) / divisor;
                releasedSoFar += release;
            }
        }
        const authorDesigns = (await scanContractEvents(publicClient, {
            address: processRegistry, abi: KEY_REGISTRY_ABI, eventName: 'Registered', args: { kind: PROCESS_DESIGN_KIND, registeredBy: AUTHOR },
        })).map((e) => e.args.key as Hex);
        let authorTally = 0n;
        for (const design of new Set(authorDesigns)) {
            const [, , withdrawn] = (await publicClient.readContract({
                address: processRegistry, abi: KEY_REGISTRY_ABI, functionName: 'standing', args: [PROCESS_DESIGN_KIND, design],
            })) as readonly [Hex, bigint, boolean];
            const alreadyClaimed = (await publicClient.readContract({
                address: minter, abi: RPGF_MINTER_ABI, functionName: 'claimed', args: [period, design],
            })) as boolean;
            if (withdrawn || alreadyClaimed) continue;
            authorTally += (await publicClient.readContract({
                address: counter, abi: USAGE_COUNTER_ABI, functionName: 'tallyOf', args: [design, period],
            })) as bigint;
        }
        expect(authorTally, 'the designer\'s live designs hold at least this run\'s counts').toBeGreaterThanOrEqual(tally);
        const share = (release * authorTally) / totalNow;
        expect(share, 'the rule gives the designer a share of the release').toBeGreaterThan(0n);
        await expect(page.getByTestId(`period-allocation-${period}`).locator('span.font-mono').first(), 'the page shows the period\'s release as the rule gives it')
            .toHaveText(formatUnits(release, 18));

        // ── Claim, and assert the florins actually arrive ─────────────────
        const florin = config.florinToken as Hex;
        const before = (await publicClient.readContract({
            address: florin, abi: ERC20_ABI, functionName: 'balanceOf', args: [AUTHOR],
        })) as bigint;

        // The UI claims EVERY process design this wallet registered that accrued
        // in the period, not the single one quoted above. Assert against what the UI actually PROMISED
        // the user — the claimable figure it rendered — which is the property that
        // matters: the number on screen is the number that moves. It is read BEFORE
        // the claim: a claimed period no longer shows a claimable figure.
        const promised = parseUnits(
            (await page.getByTestId(`period-claimable-${period}`).innerText())
                .replace(/[^0-9.]/g, ''),
            18,
        );

        await claimButton.click();
        await expect
            .poll(async () => (await publicClient.readContract({
                address: florin, abi: ERC20_ABI, functionName: 'balanceOf', args: [AUTHOR],
            })) as bigint, { timeout: 60_000, message: 'the claim must move real florins' })
            .toBeGreaterThan(before);

        const after = (await publicClient.readContract({
            address: florin, abi: ERC20_ABI, functionName: 'balanceOf', args: [AUTHOR],
        })) as bigint;
        expect(after - before, 'the payout matches what the UI promised').toBe(promised);
        expect(after - before, 'the payout is the share the release rule gives, computed out of band').toBe(share);
        const claimedEvents = await publicClient.getContractEvents({
            address: minter, abi: RPGF_MINTER_ABI, eventName: 'Claimed', args: { periodId: period, account: AUTHOR }, fromBlock: 0n,
        });
        expect(claimedEvents.map((e) => [e.args.amount, e.args.tally]), 'one claim, of that share, over the designer\'s tally')
            .toEqual([[share, authorTally]]);
        await expect(page.getByTestId(`period-claimable-${period}`), 'a claimed period shows no claimable figure')
            .toHaveCount(0);
        await expect(page.getByTestId(`period-status-${period}`)).toHaveText('claimed');

        test.info().annotations.push({
            type: 'RpgfClaim',
            description: `processDesign=${DESIGN} period=${period} tally=${tally} paid=${after - before}`,
        });
    });
});
