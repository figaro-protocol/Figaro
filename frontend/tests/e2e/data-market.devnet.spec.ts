/**
 * data-market.devnet.spec.ts — the DATA-MARKET value-legs e2e: the two
 * anchored data reference assemblies run as bonded processes, DUAL POSTURE.
 *
 * The scenario (two processes, the postures mirrored):
 *   1. Member A (seller) FLIES for member B (buyer) under the ADOPTED
 *      aerial-survey assembly — the flight window, route localities,
 *      operator credential, and the data-terms disclosure regime
 *      (design fill `each-own`, the buyer's `buyerDisclosure` filled at
 *      checkout) are committed merkle leaves; sign → both bonds → commit
 *      → resolve. The credential is A's own declaration on its profile
 *      (the issuing institution's register, the credential's name, its
 *      identifier there): no agreement names the institution, and the
 *      buyer fills none of the three.
 *   2. Member B (seller) LICENSES their stream to member A (buyer) under
 *      the ADOPTED data-stream-subscription assembly — the data-license
 *      terms filled at checkout, `sourceProcesses` anchored to process 1's
 *      resolved processId (the clause's provenance field); the access
 *      credential delivers via figaro-content-handoff (encrypted-transfer:
 *      the stage-1 attestation anchors a blinded fingerprint of keccak256
 *      of the credential bytes, the content-delivery ceremony's chain
 *      shape); commit → resolve.
 *
 * Asserted, ALL from fresh chain reads (never the writing test's state):
 *   - VALUE LEGS per process: bond lock at commit (buyer 2×payment, seller
 *     2×cumulative, escrow both), net at resolve (buyer −payment, seller
 *     +payment, core net 0).
 *   - DUAL POSTURE from OrderCommitted events: wallet A is seller of
 *     process 1 AND buyer of process 2; wallet B the mirror — the
 *     MembersRegistry migration's point (members, not "sellers").
 *   - LEAF DISCLOSURE (the thing this market sells): the data-terms
 *     clause of process 1 and the data-license clause of process 2 are
 *     SELF-AUTHENTICATING — their inclusion proofs verify against the
 *     on-chain committed checkoutHash, and a tampered clause does NOT.
 *   - Both members hold LIVE MembersRegistry stakes (registered if absent,
 *     idempotent).
 *   - The open-record sibling (disclosure `open`) is anchored under a
 *     DISTINCT processDesignHash — regime variants are sibling assemblies.
 *
 * Everything consumed is DISCOVERED from chain + IPFS (Registered
 * events → pinned assembly docs, selected by SHAPE; integrity re-hashed via
 * processDesignHashOf) and realized through the SDK's ONE assembly walk
 * (reconstructOrdersFromProcessDesign) — never a hand-coded composition.
 *
 * Wallets: DEDICATED anvil indices 36 (member A) and 37 (member B), inside
 * the anvil account count (the length of
 * ANVIL_ACCOUNTS in frontend/tests/anvilAccounts.ts). A RUNNING chain may have been
 * launched with fewer accounts funded, so the spec self-funds their ETH (a
 * plain transfer from anvil[0]) and self-mints their MOCK bonds. Fresh
 * salts per run keep re-runs idempotent; nothing is snapshotted or
 * reverted, no time warp.
 *
 * Requires Anvil + ./scripts/deploy-local.sh + populate-test-data + Kubo.
 */
import { test, expect } from './devnet-multi-test';
import { concat, createWalletClient, http, keccak256, parseEther, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import {
    MEMBERS_REGISTRY_ABI, buildSignedClauseInclusionProof, fillProfileClauses, hashClauseData, processDesignHashOf, verifyInclusionProof,
} from '@figaro-protocol/sdk';
import { prepareAttestationContent } from '@figaro-protocol/sdk/agent';
import { getClauseSpec, specSource } from '@/lib/shared/clauseSpecSource';
import { LOCAL_ANVIL, RPC_URL, chainProfileReader, discoverAnchoredAssemblies, localPublicClient, pinJSONToIPFS, readLocalDeploymentConfig, keyOf, primeRegisteredClauseSpecs, type DiscoveredAssembly } from './devnet-helpers';
import { ANVIL_KEYS } from '../anvilAccounts';
import { CORE_ABI } from '@/lib/core/contracts';
import { TEST_TOKEN_ABI, tokenBalance, sendAs, attestDirect, commitDesignOrder, attestations } from './devnet-steps';


// ── This spec's DEDICATED wallets (indices 36/37 — see the wallet-allocation
//    rule; never populate-owned 5-12). A sells the flight and buys the stream;
//    B mirrors. Their identities are this test's INPUT DATA (an authoring act).
const MEMBER_A_KEY = ANVIL_KEYS[36] as Hex;
const MEMBER_B_KEY = ANVIL_KEYS[37] as Hex;

// The clauses this scenario proves (shape selectors over discovered assemblies,
// mirrored from the reference assemblies — never a composition authored here).
let DATA_TERMS: Hex;
let DATA_LICENSE: Hex;
let CONTENT_HANDOFF: Hex;
let CREDENTIAL: Hex;
test.beforeAll(async () => {
    // Clause KEYS, located by the names their specs carry over the specs the
    // chain registered — never a hardcoded key.
    await primeRegisteredClauseSpecs();
    DATA_TERMS = keyOf('figaro-data-terms');
    DATA_LICENSE = keyOf('figaro-data-license');
    CONTENT_HANDOFF = keyOf('figaro-content-handoff');
    CREDENTIAL = keyOf('figaro-credential');
});

// The access credential the stream seller delivers — TEST INPUT (what a
// data seller would hand off): a small token document whose BYTES the
// stage-1 completion evidence hashes. The chain never learns them.
const CREDENTIAL_BYTES = Buffer.from(JSON.stringify({
    kind: 'stream-access-credential',
    endpoint: 'wss://streams.example/flight-telemetry',
    token: 'demo-bearer-token-for-e2e',
}));
const CREDENTIAL_HASH = keccak256(new Uint8Array(CREDENTIAL_BYTES));

/** One anchored assembly, hydrated: the assembly (processClauses included,
 *  which `reconstructOrdersFromProcessDesign` needs) and every agreement's
 *  registered agreement, each verified. */
type AnchoredAssembly = DiscoveredAssembly;

test.describe('DATA MARKET — dual-posture value legs over the anchored data assemblies (devnet)', () => {
    test.setTimeout(300_000);

    test('A flies for B, B streams to A: adopt → commit → resolve twice, every leaf provable against the chain', async () => {
        const config = readLocalDeploymentConfig();
        const core = config.figaroCore as Hex;
        const token = config.tokenAddress as Hex;
        const coordinator = config.attestationCoordinator as Hex;
        const keyRegistry = config.keyRegistry as Hex;
        const membersRegistry = config.membersRegistry as Hex;
                expect(core && token && coordinator && keyRegistry && membersRegistry,
            'full deployment record (run ./scripts/deploy-local.sh)').toBeTruthy();

        const publicClient = localPublicClient();
        const receipt = (hash: Hex) => publicClient.waitForTransactionReceipt({ hash });
        const memberA = privateKeyToAccount(MEMBER_A_KEY);
        const memberB = privateKeyToAccount(MEMBER_B_KEY);

        // ── SEED (idempotent, before any baseline): the running anvil may
        //    have been launched with fewer accounts than
        //    ANVIL_ACCOUNTS holds, so 36/37 can be
        //    UNFUNDED — a plain ETH transfer from anvil[0] is how any new
        //    wallet arrives; the open mock mint covers their bonds. ──
        const funder = createWalletClient({
            account: privateKeyToAccount(ANVIL_KEYS[0] as Hex), chain: LOCAL_ANVIL, transport: http(RPC_URL),
        });
        for (const member of [memberA, memberB]) {
            if ((await publicClient.getBalance({ address: member.address })) < parseEther('1')) {
                await receipt(await funder.sendTransaction({ to: member.address, value: parseEther('50') }));
            }
        }
        for (const member of [memberA, memberB]) {
            if ((await tokenBalance(token, member.address)) < parseEther('50')) {
                await sendAs(member, { address: token, abi: TEST_TOKEN_ABI, functionName: 'mint', args: [member.address, parseEther('100')] });
            }
        }

        // ── LIVE STAKES: both members hold an un-withdrawn MembersRegistry
        //    deposit (registered if absent, idempotent), asserted from the
        //    chain's own registered() view. ──
        const deposit = await publicClient.readContract({
            address: membersRegistry, abi: MEMBERS_REGISTRY_ABI, functionName: 'registrationDeposit',
        });
        const ensureRegistered = async (member: typeof memberA, profile: { name: string; specialty: string }) => {
            if (await publicClient.readContract({
                address: membersRegistry, abi: MEMBERS_REGISTRY_ABI, functionName: 'registered', args: [member.address],
            })) return;
            const { uri } = await pinJSONToIPFS({ subjectAddress: member.address, ...profile });
            await sendAs(member, { address: membersRegistry, abi: MEMBERS_REGISTRY_ABI, functionName: 'register', args: [uri] }, deposit);
        };
        const profileA = { name: 'Skyline Survey Works', specialty: 'aerial survey flights' };
        await ensureRegistered(memberA, profileA);
        await ensureRegistered(memberB, { name: 'Confluence Data Desk', specialty: 'licensed data streams' });

        // ── THE SELLER'S DECLARATION: A declares its own credential on its
        //    profile — the register of the institution that issued it, the
        //    credential's name and its identifier there. No agreement names
        //    an institution; each seller names the issuer of its own. ──
        const declaredCredential = {
            credentialRegisterUri: 'https://uav-register.example/registrations?entry={id}',
            credentialTitle: 'Remote pilot certificate',
            credentialId: 'RPC-107-0042',
        };
        const { uri: declaredProfileUri } = await pinJSONToIPFS({
            subjectAddress: memberA.address, ...profileA,
            profileClauseValues: { [CREDENTIAL]: declaredCredential },
        });
        await sendAs(memberA, { address: membersRegistry, abi: MEMBERS_REGISTRY_ABI, functionName: 'updateProfile', args: [declaredProfileUri] });
        // Read back out of band: MembersRegistry's latest profile URI → IPFS.
        const sellerProfile = await chainProfileReader()(memberA.address);
        expect(sellerProfile?.profileClauseValues?.[CREDENTIAL], "A's anchored profile carries its credential declaration")
            .toEqual(declaredCredential);
        for (const [member, label] of [[memberA, 'A'], [memberB, 'B']] as const) {
            expect(
                await publicClient.readContract({
                    address: membersRegistry, abi: MEMBERS_REGISTRY_ABI, functionName: 'registered', args: [member.address],
                }),
                `member ${label} holds a LIVE MembersRegistry stake`,
            ).toBe(true);
        }

        // ── ADOPT from chain + IPFS: every anchored assembly resolved in
        //    full — each agreement's agreement read by key from
        //    the list of keys (agreement kind) and verified — then selected by SHAPE — never
        //    a hardcoded slug, never a composition authored in the spec. ──
        const anchored: AnchoredAssembly[] = await discoverAnchoredAssemblies();
        const singleOrderWith = (a: AnchoredAssembly, clauseKey: Hex) =>
            a.agreements.length === 1 && clauseKey in a.agreements[0].clauses;
        const aerialSurvey = anchored.find((a) =>
            singleOrderWith(a, CREDENTIAL)
            && (a.agreements[0].clauses[DATA_TERMS] as { disclosure?: string } | undefined)?.disclosure === 'each-own');
        const aerialOpen = anchored.find((a) =>
            singleOrderWith(a, CREDENTIAL)
            && (a.agreements[0].clauses[DATA_TERMS] as { disclosure?: string } | undefined)?.disclosure === 'open');
        const dataStream = anchored.find((a) =>
            singleOrderWith(a, DATA_LICENSE) && CONTENT_HANDOFF in a.agreements[0].clauses);
        expect(aerialSurvey, 'the aerial-survey reference (disclosure each-own) is anchored').toBeTruthy();
        expect(aerialOpen, 'the open-record sibling (disclosure open) is anchored').toBeTruthy();
        expect(dataStream, 'the data-stream-subscription reference is anchored').toBeTruthy();
        // Reader-side integrity (OUTSIDE the fetch loop's tolerance, so a
        // mismatch FAILS instead of being skipped as unresolvable): the
        // adopted documents re-hash to their anchored identities.
        for (const adopted of [aerialSurvey!, aerialOpen!, dataStream!]) {
            expect(processDesignHashOf(adopted.hydrated.assembly), 'the pinned assembly re-hashes to its anchored identity')
                .toBe(adopted.processDesignHash);
        }
        expect(
            aerialOpen!.processDesignHash,
            'one changed design fill = a DIFFERENT assembly: regime variants are siblings, not versions',
        ).not.toBe(aerialSurvey!.processDesignHash);

        // ── One bonded single-order process, chain-driven end to end
        //    (`commitDesignOrder`): reconstruct through the SDK's ONE assembly
        //    walk, both parties sign, bond, commit — value legs asserted from
        //    the token contract at every step. Resolve is separate (process 2
        //    attests its hand-off while the order is live). ──
        type CommittedProcess = Awaited<ReturnType<typeof commitDesignOrder>>;

        /** The self-authenticating leaf — what this market SELLS: the
         *  disclosed clause + its inclusion proof verify against the
         *  process's ON-CHAIN committed checkoutHash; a tampered clause
         *  does not. Root read fresh from the OrderCommitted event. */
        const assertSelfAuthenticatingLeaf = async (
            committed: CommittedProcess, clauseKey: Hex, label: string,
        ) => {
            const [eventBack] = await publicClient.getContractEvents({
                address: core, abi: CORE_ABI, eventName: 'OrderCommitted',
                args: { buyer: committed.event.args.buyer }, fromBlock: committed.event.blockNumber,
            });
            const chainRoot = eventBack.args.checkoutHash as Hex;
            const clauseEntry = committed.order.agreement.clauses.find((s) => s.clause.toLowerCase() === clauseKey)!;
            expect(clauseEntry, `${label}: the agreement carries the ${clauseKey} clauseEntry`).toBeTruthy();
            const { leaf, proof } = buildSignedClauseInclusionProof(committed.order.agreement, clauseEntry.clause);
            expect(
                leaf,
                `${label}: the leaf is derived from the clause's own dataHash — recomputable by any holder`,
            ).toBe(keccak256(keccak256(concat([clauseEntry.clause as Hex, hashClauseData(clauseEntry)]))));
            expect(
                verifyInclusionProof(chainRoot, leaf, proof),
                `${label}: the ${clauseKey} clause verifies against the ON-CHAIN checkoutHash — self-authenticating`,
            ).toBe(true);
            const tampered = keccak256(keccak256(concat([
                clauseEntry.clause as Hex,
                hashClauseData({ ...clauseEntry, data: { ...clauseEntry.data, tampered: true } }),
            ])));
            expect(
                verifyInclusionProof(chainRoot, tampered, proof),
                `${label}: a tampered ${clauseKey} clause does NOT verify — the check is not vacuous`,
            ).toBe(false);
            return clauseEntry;
        };

        // ── PROCESS 1 — the flight: A (seller) flies for B (buyer) under the
        //    adopted aerial-survey assembly. The window, route and
        //    disclosure terms are the buyer's checkout fills; the regime
        //    itself (`each-own`) rides in from the assembly's design fill;
        //    the credential is folded from A's anchored profile, as the
        //    checkout folds it (`fillProfileClauses`), and the buyer fills
        //    none of its fields. ──
        const credentialLeaf = fillProfileClauses(
            { [CREDENTIAL]: aerialSurvey!.agreements[0].clauses[CREDENTIAL] ?? {} },
            sellerProfile?.profileClauseValues,
            specSource(),
        )[CREDENTIAL];
        expect(credentialLeaf, "the credential leaf is A's declaration, folded from its profile").toEqual(declaredCredential);
        const flight = await commitDesignOrder(aerialSurvey!, memberB, memberA, parseEther('1'), {
            [keyOf('figaro-commerce')]: {
                lineItems: [{ itemId: 'survey-flight', name: 'Aerial survey flight', quantity: 1, unitPrice: parseEther('1').toString() }],
            },
            [keyOf('figaro-schedule')]: { windowStart: '2026-08-15T09:00:00Z', windowEnd: '2026-08-15T13:00:00Z' },
            [keyOf('figaro-geolocation')]: { geocodeStandard: 'geohash', origin: '9q8yyk', destination: '9q8yys' },
            [CREDENTIAL]: credentialLeaf,
            [DATA_TERMS]: { buyerDisclosure: 'permit' },
        }, 'flight');
        // The committed credential leaf proves against the chain's root and
        // carries the seller's declaration, nothing the buyer entered.
        const committedCredential = await assertSelfAuthenticatingLeaf(flight, CREDENTIAL, 'flight');
        expect(committedCredential.data, "the committed credential is the seller's profile declaration")
            .toEqual(declaredCredential);
        // The assembly's design fill survived reconstruction into the signed
        // clause (the regime is the DESIGNER's term, not this spec's input).
        const dataTermsClause = await assertSelfAuthenticatingLeaf(flight, DATA_TERMS, 'flight');
        const committedTerms = (dataTermsClause.data ?? {}) as { disclosure?: string; buyerDisclosure?: string };
        expect(committedTerms.disclosure, 'the each-own regime rode in from the assembly design fill')
            .toBe('each-own');
        expect(committedTerms.buyerDisclosure, "the buyer's per-order consent is committed, never inferred")
            .toBe('permit');
        await flight.resolve();
        const flightProcessId = flight.event.args.processId as Hex;

        // ── PROCESS 2 — the stream: B (seller) licenses to A (buyer) under
        //    the adopted data-stream-subscription assembly; sourceProcesses
        //    anchors the license to process 1's RESOLVED processId — exactly
        //    what the clause's provenance field exists for. ──
        const stream = await commitDesignOrder(dataStream!, memberA, memberB, parseEther('2'), {
            [keyOf('figaro-commerce')]: {
                lineItems: [{ itemId: 'telemetry-stream', name: 'Flight telemetry stream — 30 days', quantity: 1, unitPrice: parseEther('2').toString() }],
            },
            [keyOf('figaro-schedule')]: { windowStart: '2026-09-01T00:00:00Z', windowEnd: '2026-10-01T00:00:00Z' },
            [DATA_LICENSE]: {
                licenseScope: 'Flight telemetry records of the surveyed route',
                purpose: 'internal analytics only',
                access: 'stream',
                redistribution: 'prohibited',
                sourceProcesses: [flightProcessId],
            },
            [CONTENT_HANDOFF]: { contentHandoff: ['encrypted-transfer'] },
        }, 'stream');

        // The hand-off ceremony, chain shape (the content-delivery exemplar's
        // out-of-band leg): while the order is LIVE, the seller's stage-1
        // attestation anchors keccak of the stage content — prepared per the
        // REGISTERED spec (Registered → IPFS, the same read every
        // consumer does) over the credential bytes' hash, with the blinding
        // value its private set carries drawn fresh. The chain never learns
        // the bytes; the buyer verifies by rehashing what it received, with
        // the value the sealed envelope carries.
        const handoffSpec = getClauseSpec(CONTENT_HANDOFF);
        expect(handoffSpec, 'the content-handoff clause is anchored on the list of keys under the clause kind and its pinned spec loads').toBeTruthy();
        const handoffEvidence = prepareAttestationContent(handoffSpec!, { contentHash: CREDENTIAL_HASH }, { stage: 1 });
        const expectedContentRef = keccak256(handoffEvidence.content);
        expect(
            keccak256(prepareAttestationContent(handoffSpec!, { contentHash: CREDENTIAL_HASH }, { stage: 1 }).content),
            'the same credential under another attestation gives another public fingerprint',
        ).not.toBe(expectedContentRef);
        await attestDirect(memberB, 'seller', stream.order, CONTENT_HANDOFF, 1, expectedContentRef);
        const handoffEvents = await attestations({ processId: stream.event.args.processId });
        expect(
            handoffEvents.some((log) =>
                Number(log.args.stage) === 1
                && (log.args.contentRef as string).toLowerCase() === expectedContentRef.toLowerCase()
                && (log.args.attester as string).toLowerCase() === memberB.address.toLowerCase()),
            "the seller's stage-1 hand-off evidence — keccak over the ENCODED credential hash — lands on-chain",
        ).toBe(true);

        // The license leaf is self-authenticating, and its committed data
        // carries the provenance anchor to process 1's resolved processId.
        const licenseClause = await assertSelfAuthenticatingLeaf(stream, DATA_LICENSE, 'stream');
        expect(
            (((licenseClause.data ?? {}) as { sourceProcesses?: string[] }).sourceProcesses ?? [])[0],
            "the committed license anchors process 1's resolved processId — chain-verifiable provenance",
        ).toBe(flightProcessId);
        await stream.resolve();

        // ── DUAL POSTURE, from the chain's own OrderCommitted records: one
        //    member holds BOTH postures — the MembersRegistry migration's
        //    point (members, not "sellers"; any wallet, either side). ──
        expect(flight.event.args.seller!.toLowerCase(), 'dual posture: wallet A is SELLER of process 1')
            .toBe(memberA.address.toLowerCase());
        expect(flight.event.args.buyer!.toLowerCase(), 'dual posture: wallet B is BUYER of process 1')
            .toBe(memberB.address.toLowerCase());
        expect(stream.event.args.buyer!.toLowerCase(), 'dual posture: the SAME wallet A is BUYER of process 2')
            .toBe(memberA.address.toLowerCase());
        expect(stream.event.args.seller!.toLowerCase(), 'dual posture: the SAME wallet B is SELLER of process 2')
            .toBe(memberB.address.toLowerCase());

        test.info().annotations.push({
            type: 'DataMarket',
            description: `flight process=${flightProcessId} stream process=${stream.event.args.processId} license anchored to flight`,
        });
    });
});
