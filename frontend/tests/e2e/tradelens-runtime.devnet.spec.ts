/**
 * tradelens-runtime.devnet.spec.ts
 *
 * TRADELENS RUNTIME — the consuming leg of the scenario pair. Reads the
 * process design scenario-tradelens anchored (registry → IPFS, the mainnet way;
 * never re-pins), then runs the six-order chain end to end, every
 * participant through its OWN interface, with every value movement asserted
 * from chain:
 *
 *   checkout  the importer-of-record (buyer) orders the container chain from
 *             the shipper's page, fills the transaction particulars, signs
 *             all six orders, relays.
 *   accepts   each of the six sellers accepts on ITS /orders — root first,
 *             then commit order; after every accept the exact 2P/2G bond
 *             deltas are asserted from token balances (the value legs).
 *   witnesses the story of the container, filed by the party that lived it:
 *             the shipper seals (chain-of-custody "applied"), the inspector
 *             passes the goods (acceptance-criteria "conforming"), the
 *             forwarder and customs agent walk their merchant-process
 *             ladders, the carrier records the reefer period (cold-chain),
 *             takes custody (chain-of-custody "transferred") and discloses
 *             voyage emissions (gramsCO2e), the inland carrier witnesses the
 *             hand-off (proximity band). Every witness is verified
 *             out-of-band: the AttestationCoordinator's Attestation event
 *             count for the process advances.
 *   resolve   buyer dominance — ONE signature resolves all six orders; net
 *             positions asserted per wallet (buyer −8.45, each seller +its
 *             price, the core escrow back to baseline).
 *   audit     the new clauses' evidence surfaces in the audit bundle.
 */
import { test, expect } from './devnet-multi-test';
import { calculateBonds } from '@figaro-protocol/sdk';
import { parseUnits, type Hex } from 'viem';
import {
    ladderLabelsOf, primeRegisteredClauseSpecs, readLocalDeploymentConfig, standAtDeliveryDevice,
} from './devnet-helpers';
import {
    C, CARRIER, COMMIT_ORDER, CUSTOMS, DEVICE, FORWARDER, INLAND, INSPECTOR, PRICES, SHIPPER, TRADELENS_BUYER as BUYER, findTradelensProcessDesign, signTradelensChain,
} from './tradelensScenario';
import { acceptOrderAs, committedOrders, tokenBalance, walkLadderStages, resolveProcess, witnessInput, mintTestTokens, attestations, openOrderPage, witnessCapability, witnessExecute, openAuditEvidence, expectEvidenceLeaves } from './devnet-steps';

// Clause keys (`C`) are located by the names their specs carry, over the
// specs the chain registered — primed once per file.
test.beforeAll(async () => {
    await primeRegisteredClauseSpecs();
});


test.describe('TRADELENS RUNTIME — six sellers bond, the container story attests, one resolve pays the chain (devnet)', () => {
    test.setTimeout(900_000);

    test('accept → witness → resolve, every value leg from chain', async ({ page }) => {
        await standAtDeliveryDevice(page, DEVICE);

        // ── CONSUME the scenario leg's process design — never re-create it. ──
        const slug = await findTradelensProcessDesign();
        expect(slug, 'the Tradelens process design is anchored — run scenario-tradelens first').toBeTruthy();

        const config = readLocalDeploymentConfig();
        const token = config.tokenAddress as Hex;
        const core = config.figaroCore as Hex;
        const balanceOf = (who: Hex) => tokenBalance(token, who);

        // ── FUND every party (permissionless devnet mint): the buyer's
        //    payment+bond legs and each seller's 2G bond — the last seller
        //    bonds against the full chain value. ──
        await mintTestTokens([BUYER, ...COMMIT_ORDER.map((c) => c.who.address)], parseUnits('1000', 18));

        // ── BASELINES for every wallet, before any bond moves. ──
        const base = new Map<string, bigint>();
        for (const who of [BUYER, core, ...COMMIT_ORDER.map((c) => c.who.address)]) {
            base.set(who.toLowerCase(), await balanceOf(who));
        }

        page.on('pageerror', (err) => console.log(`[tradelens-rt][pageerror] ${err.message}`));
        page.on('console', (msg) => {
            if (msg.type() === 'error') console.log(`[tradelens-rt][console.error] ${msg.text()}`);
        });

        // ── CHECKOUT: sign the six orders, relay to the shipper. ──
        await signTradelensChain(page);

        // ── ACCEPTS in commit order; exact bond deltas after each. ──
        const queryCommitted = () => committedOrders(BUYER);
        const committedBefore = (await queryCommitted()).length;
        // The full accept (`acceptOrderAs`): the commit transaction succeeded and the
        // order was committed against that seller, both read out of band.
        const acceptAs = (seller: Hex, label: string) => acceptOrderAs(page, seller, label, queryCommitted);

        let expectedCumulative = 0n;
        let buyerBondSoFar = 0n;
        let escrowSoFar = 0n;
        let processId: `0x${string}` | undefined;
        for (const { who, label } of COMMIT_ORDER) {
            const event = await acceptAs(who.address, label);
            processId ??= event.args.processId as `0x${string}`;
            expect(event.args.processId, `${label}'s order extends the SAME process`).toBe(processId);
            const payment = parseUnits(PRICES[label], 18);
            expectedCumulative += payment;
            expect(event.args.payment, `${label}'s payment = its catalog price`).toBe(payment);
            expect(event.args.runningTotal, `cumulative after ${label} = the running chain value`)
                .toBe(expectedCumulative);
            const bonds = calculateBonds(event.args.runningTotal!, event.args.payment!);
            buyerBondSoFar += bonds.buyerBond;
            escrowSoFar += bonds.buyerBond + bonds.sellerBond;
            const [b, s, c] = await Promise.all([balanceOf(BUYER), balanceOf(who.address), balanceOf(core)]);
            expect(base.get(BUYER.toLowerCase())! - b, `after ${label}: buyer down by its buyer bonds so far`)
                .toBe(buyerBondSoFar);
            expect(base.get(who.address.toLowerCase())! - s, `${label} bonds 2× CUMULATIVE value through its link`)
                .toBe(bonds.sellerBond);
            expect(c - base.get(core.toLowerCase())!, 'escrow holds every bond so far').toBe(escrowSoFar);
        }
        expect((await queryCommitted()).length, 'exactly six orders committed').toBe(committedBefore + 6);

        // ── WITNESSES: the container's story, each filed by the party that
        //    lived it, each verified out-of-band via the coordinator event. ──
        const attestationCount = async () => (await attestations({ processId })).length;

        const witnessCap = (clauseKey: Hex) => witnessCapability(page, clauseKey).first();
        const executeWitness = async (clauseKey: Hex, label: string) => {
            const before = await attestationCount();
            await witnessExecute(witnessCap(clauseKey)).click();
            await expect.poll(attestationCount, {
                timeout: 60000, message: `${label} lands on the AttestationCoordinator`,
            }).toBe(before + 1);
        };

        // The shipper seals the container — custody "applied" on the root.
        await openOrderPage(page, SHIPPER.address as Hex, processId!);
        await expect(witnessCap(C.custody), 'the custody witness derives for the shipper').toBeVisible({ timeout: 30000 });
        await witnessInput(page, C.custody, 'event-applied').check();
        await witnessInput(page, C.custody, 'unitIdentifier').fill('MSKU1234565');
        await witnessInput(page, C.custody, 'sealIdentifier').fill('SL-778899');
        await witnessInput(page, C.custody, 'occurredAt').fill('2026-07-23T08:00');
        await executeWitness(C.custody, "the shipper's seal-applied custody event");

        // The inspector passes the goods — acceptance "conforming".
        await openOrderPage(page, INSPECTOR.address as Hex, processId!);
        await expect(witnessCap(C.acceptance), 'the acceptance witness derives for the inspector').toBeVisible({ timeout: 30000 });
        await witnessInput(page, C.acceptance, 'outcome-conforming').check();
        await witnessInput(page, C.acceptance, 'occurredAt').fill('2026-07-23T09:00');
        await executeWitness(C.acceptance, "the inspector's conforming outcome");

        // The forwarder and the customs agent walk their process ladders.
        const merchantStages = ladderLabelsOf(C.merchant);
        const walkLadder = async (seller: Hex, clauseKey: Hex, stages: string[], label: string) => {
            await openOrderPage(page, seller, processId!);
            await walkLadderStages(page, clauseKey, stages, label);
        };
        await walkLadder(FORWARDER.address as Hex, C.merchant, merchantStages, 'the forwarder');
        await walkLadder(CUSTOMS.address as Hex, C.merchant, merchantStages, 'the customs agent');

        // The carrier: reefer period record, custody transfer, voyage emissions.
        await openOrderPage(page, CARRIER.address as Hex, processId!);
        await expect(witnessCap(C.coldChain), 'the cold-chain witness derives for the carrier').toBeVisible({ timeout: 30000 });
        await witnessInput(page, C.coldChain, 'periodStart').fill('2026-07-23T10:00');
        await witnessInput(page, C.coldChain, 'periodEnd').fill('2026-07-23T22:00');
        await witnessInput(page, C.coldChain, 'observedMinC').fill('3');
        await witnessInput(page, C.coldChain, 'observedMaxC').fill('6');
        // The record's evidence is DEVICE-CAPTURED: the spec declares
        // `format: "evidence-capture"` on `evidenceUri`, so the same capture
        // affordance the proximity witness carries mounts here with zero
        // clause-specific code. Browsers read no thermometer — the observed
        // range above is typed/logger-derived; the capture witnesses WHERE the
        // record was filed (the reefer's cell at mechanism grain).
        await witnessInput(page, C.coldChain, 'evidenceUri-capture-geolocation-cross-check').click();
        await expect.poll(async () => witnessInput(page, C.coldChain, 'evidenceUri').inputValue(), {
            timeout: 30000, message: "the captured evidence pins and its URI fills the reefer record's field",
        }).toMatch(/^ipfs:\/\/.+/);
        const reeferEvidenceUri = await witnessInput(page, C.coldChain, 'evidenceUri').inputValue();
        // Pre-type the custody transfer BEFORE the reefer record lands: the
        // post-action reload re-derives the model, and a second form typed
        // mid-flight must SURVIVE it (the bumpProcessReload remount bug —
        // orders now persist across a same-process refresh, so the rail never
        // unmounts and no form is wiped).
        await witnessInput(page, C.custody, 'event-transferred').check();
        await witnessInput(page, C.custody, 'unitIdentifier').fill('MSKU1234565');
        await witnessInput(page, C.custody, 'occurredAt').fill('2026-07-23T10:30');
        await executeWitness(C.coldChain, "the carrier's reefer period record");
        await expect(
            witnessInput(page, C.custody, 'unitIdentifier'),
            'a second form typed mid-flight survives the post-action reload',
        ).toHaveValue('MSKU1234565', { timeout: 30000 });
        await executeWitness(C.custody, "the carrier's custody-transferred event");
        await witnessInput(page, C.emissions, 'gramsCO2e').fill('480000');
        await executeWitness(C.emissions, "the carrier's voyage emissions disclosure");

        // The inland carrier witnesses the final hand-off (proximity band).
        await openOrderPage(page, INLAND.address as Hex, processId!);
        await expect(witnessCap(C.proximity), 'the hand-off witness derives for the inland carrier').toBeVisible({ timeout: 30000 });
        await witnessInput(page, C.proximity, 'band-zone-wifi').check();
        await executeWitness(C.proximity, "the inland carrier's hand-off witness");

        // ── RESOLVE: buyer dominance — one signature resolves six orders. ──
        // The step also reads that exactly one ProcessResolved names the process.
        await resolveProcess(page, BUYER, processId!);

        // ── RESOLUTION: the chain total left the buyer; each value-adder
        //    earned exactly its price; the escrow returned to baseline. ──
        for (const { who, label } of COMMIT_ORDER) {
            const s = await balanceOf(who.address);
            expect(s - base.get(who.address.toLowerCase())!, `${label} net earned exactly its price`)
                .toBe(parseUnits(PRICES[label], 18));
        }
        expect(base.get(BUYER.toLowerCase())! - (await balanceOf(BUYER)), 'buyer net paid the chain total')
            .toBe(expectedCumulative);
        expect(await balanceOf(core), 'FigaroCore escrow returned to its baseline')
            .toBe(base.get(core.toLowerCase())!);

        // ── AUDIT: the new clauses' evidence surfaces in the bundle. ──
        const evidence = await openAuditEvidence(page, processId!);
        await expectEvidenceLeaves(evidence, ['Chain of custody', 'Acceptance criteria', 'Cold chain', 'Incoterms']);
        // The reefer record DECODES: the published witness content resolves at
        // the keccak-CID its on-chain fingerprint derives, and renders with the
        // spec's own labels — observed range and the device-captured evidence
        // URI, read back from the network.
        const reeferRecord = evidence.locator(`[data-testid="audit-witness-${C.coldChain}-1"]`);
        await expect(reeferRecord, "the carrier's temperature record decodes in the audit").toHaveCount(1, { timeout: 60000 });
        await expect(reeferRecord.first().getByText('Observed min (°C)')).toBeVisible();
        await expect(reeferRecord.first().getByText('Observed max (°C)')).toBeVisible();
        await expect(
            evidence.getByText(reeferEvidenceUri).first(),
            "the reefer record's captured evidence URI surfaces in the audit",
        ).toBeVisible({ timeout: 30000 });
    });
});
