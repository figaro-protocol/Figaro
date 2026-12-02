/**
 * The direct path's real producers into the SDK's real readers, on a chain.
 *
 * Every reader of the SDK is also tested on hand-encoded logs; this file
 * carries the logs the deployed contracts emit into the same readers, so a
 * reader that decodes a shape no contract emits fails here. One process of
 * two orders runs through `FigaroCore`, `AttestationCoordinator`, the list of
 * keys, the members registry, `UsageCounter` and `RpgfMinter`, all deployed
 * from out/, and each step's events are read back through the SDK:
 *
 * - the signer gate's bond figure against what `FigaroCore.commit` pulls, on
 *   the second order of a process, where the payment and the running total
 *   differ;
 * - `OrderCommitted`, `OrderResolved`, `ProcessResolved` and `Attestation`
 *   into `fetchCoreEvents`, `fetchRunningTotal`, `fetchProcessesResolved`
 *   and `fetchAttestationRecords`;
 * - `Registered` (three kinds) and `MemberRegistered` into
 *   `fetchDiscoveryEvents`;
 * - `UsageRecorded` and `ProcessAttributed` into `fetchUsageRecords`,
 *   `fetchProcessAttributions` and `computeUsageAccruals`;
 * - `PeriodFinalized` and `Claimed` into `fetchPeriodFinalizations`, and the
 *   minter's allocation and claim against the SDK's mirror of its rule.
 *
 * It needs a live Anvil at `ANVIL_URL` and the contracts built into out/
 * (`forge build`), and fails at collection when either is missing. It is one
 * of the SDK's chain files (vitest.chain.config.ts), which `npm test` leaves
 * out and `npm run test:chain` runs. The batch path's events reach the same
 * readers in `batch-e2e.test.ts`.
 */
import { beforeAll, describe, expect, it } from "vitest";
import {
    createPublicClient, createTestClient, createWalletClient, http, keccak256, parseAbi, stringToHex,
    type Account, type Address, type Chain, type Transport, type WalletClient,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { foundry } from "viem/chains";
import {
    AGREEMENT_KIND, ATTESTATION_COORDINATOR_ABI, CLAUSE_KIND, CORE_ABI, FLORIN_TOKEN_ABI, KEY_REGISTRY_ABI,
    MEMBERS_REGISTRY_ABI, PROCESS_DESIGN_KIND, RPGF_MINTER_ABI, USAGE_COUNTER_ABI,
    buildCommitment, buildDomain, buildSignedClauseInclusionProof, computeCheckoutHash, computeCommitmentProcessId,
    computeDeadline, computeOrderHash, fetchAttestationRecords, fetchCoreEvents, fetchDiscoveryEvents,
    fetchProcessesResolved, fetchRunningTotal, hashClauseData, readChainTimestamp,
    buildUsageClaim, computeUsageAccruals, fetchPeriodFinalizations, fetchProcessAttributions, fetchUsageClaimContext,
    fetchUsageRecords, finalizeRpgfPeriods, recordUseArgs,
    type Agreement,
} from "../src/index.js";
import { commit } from "../src/agent/autonomous.js";
import { APPROVE_SELECTOR, evaluateTypedData, validatePolicy } from "../src/signer/index.js";
import { ANVIL_URL, MOCK_ERC20_ABI, loadBytecode, requireAnvil } from "./batchHarness.js";

const CHAIN_ID = 31337;
// Anvil's accounts 5 to 8: no other chain file sends from them.
const deployer = privateKeyToAccount("0x8b3a350cf5c34c9194ca85829a2df0ec3153be0318b5e2d3348e872092edffba");
const buyer = privateKeyToAccount("0x92db14e403b83dfe3df233f83dfa3a0d7096f21ca9b0d6d6b8d88b2b4ec1564e");
const sellerOne = privateKeyToAccount("0x4bbbf85ce3377467afe5d46f804f221813b2bb87f24d81f60f1fcdbf7cbf4356");
const sellerTwo = privateKeyToAccount("0xdbda1821b80551c9d65939329250298aa3472ba22feea921c0cf5d620ea67b97");

/** The first order pays 300 and the second 200, so the second order's
 *  running total is 500: the figures every assertion below is worked from. */
const PAY_ONE = 300n;
const PAY_TWO = 200n;
const RT_TWO = PAY_ONE + PAY_TWO;
const RESERVE = 600_000_000n * 10n ** 18n;
const DIVISOR = 32n;
const PERIOD_LENGTH = 3600n;

const CLAUSE_KEY = keccak256(stringToHex("direct-readers clause"));
const AGREEMENT_KEY = keccak256(stringToHex("direct-readers agreement"));
const DESIGN = keccak256(stringToHex("direct-readers process design"));

type Wallet = WalletClient<Transport, Chain, Account>;

describe("the direct path's events, read by the SDK's readers", () => {
    const transport = http(ANVIL_URL);
    const publicClient = createPublicClient({ chain: foundry, transport, cacheTime: 0 });
    const testClient = createTestClient({ chain: foundry, transport, mode: "anvil" });
    const wallet = (account: Account): Wallet => createWalletClient({ chain: foundry, transport, account });

    let fromBlock: bigint;
    let token: Address;
    let core: Address;
    let coordinator: Address;
    let keys: Address;
    let members: Address;
    let counter: Address;
    let minter: Address;

    async function send(account: Account, address: Address, abi: readonly unknown[], functionName: string, args: readonly unknown[], value?: bigint) {
        const hash = await wallet(account).writeContract({
            address, abi: abi as never, functionName: functionName as never, args: args as never, ...(value === undefined ? {} : { value }),
        } as never);
        const receipt = await publicClient.waitForTransactionReceipt({ hash });
        expect(receipt.status, `${functionName} reverted`).toBe("success");
        return receipt;
    }

    async function deploy(path: string, abi: readonly unknown[], args: readonly unknown[] = []): Promise<Address> {
        const hash = await wallet(deployer).deployContract({ abi: abi as never, bytecode: loadBytecode(path), args: args as never });
        return (await publicClient.waitForTransactionReceipt({ hash })).contractAddress!;
    }

    beforeAll(async () => {
        await requireAnvil();
        fromBlock = await publicClient.getBlockNumber();
        token = await deploy("MockERC20.sol/MockERC20.json", MOCK_ERC20_ABI, ["TestToken", "TT"]);
        core = await deploy("FigaroCore.sol/FigaroCore.json", parseAbi(["constructor()"]));
        coordinator = await deploy("AttestationCoordinator.sol/AttestationCoordinator.json", parseAbi(["constructor(address core)"]), [core]);
        members = await deploy("MembersRegistry.sol/MembersRegistry.json",
            parseAbi(["constructor(uint256 _registrationDeposit, uint256 _withdrawalCooldown)"]), [0n, 0n]);
        keys = await deploy("KeyRegistry.sol/KeyRegistry.json", parseAbi(["constructor(uint256 _registrationDeposit)"]), [0n]);
        // The counter trusts one batch verifier; this file lands no batch, so
        // it names an account that never calls it.
        counter = await deploy("UsageCounter.sol/UsageCounter.json", parseAbi([
            "constructor(address _core, address _members, address _processDesigns, address _batchVerifier, uint64 _seasoning, uint64 _genesis, uint64 _periodLength)",
        ]), [core, members, keys, sellerTwo.address, 0n, await readChainTimestamp(publicClient), PERIOD_LENGTH]);
        const florin = await deploy("FlorinToken.sol/FlorinToken.json", parseAbi(["constructor()"]));
        minter = await deploy("RpgfMinter.sol/RpgfMinter.json", parseAbi([
            "constructor(address _florin, address _counter, address _members, address _processDesigns, uint256 _reserve, uint256 _divisor)",
        ]), [florin, counter, members, keys, RESERVE, DIVISOR]);
        await send(deployer, florin, FLORIN_TOKEN_ABI, "registerMinter", [minter, RESERVE]);

        // The designer registers a clause, an agreement and the process
        // design; every party is a member.
        await send(deployer, keys, KEY_REGISTRY_ABI, "register", [CLAUSE_KIND, CLAUSE_KEY, "ipfs://clause"]);
        await send(deployer, keys, KEY_REGISTRY_ABI, "register", [AGREEMENT_KIND, AGREEMENT_KEY, "ipfs://agreement"]);
        await send(deployer, keys, KEY_REGISTRY_ABI, "register", [PROCESS_DESIGN_KIND, DESIGN, "ipfs://design"]);
        for (const [account, uri] of [[deployer, "ipfs://designer"], [sellerOne, "ipfs://seller-one"], [sellerTwo, "ipfs://seller-two"]] as const) {
            await send(account, members, MEMBERS_REGISTRY_ABI, "register", [uri], 0n);
        }

        for (const account of [buyer, sellerOne, sellerTwo]) {
            await send(deployer, token, MOCK_ERC20_ABI, "mint", [account.address, 10_000n]);
            await send(account, token, MOCK_ERC20_ABI, "approve", [core, 10_000n]);
        }
    }, 120_000);

    it("carries one process through every contract and reads each event back through the SDK", async () => {
        const domain = buildDomain(CHAIN_ID, core);
        const deadline = computeDeadline(await readChainTimestamp(publicClient));
        const first: Agreement = {
            version: "a1", buyer: buyer.address, seller: sellerOne.address,
            clauses: [{ clause: CLAUSE_KEY, data: { note: "first order" } }],
            provenance: { agreementHash: AGREEMENT_KEY, processDesignHash: DESIGN },
        };
        const second: Agreement = {
            version: "a1", buyer: buyer.address, seller: sellerTwo.address,
            clauses: [{ clause: CLAUSE_KEY, data: { note: "second order" } }],
        };
        const c1 = buildCommitment({
            processId: `0x${"00".repeat(32)}`, buyer: buyer.address, seller: sellerOne.address, token,
            payment: PAY_ONE, runningTotal: PAY_ONE, checkoutHash: computeCheckoutHash(first), salt: 11n, commitDeadline: deadline,
        }, domain);
        const processId = computeCommitmentProcessId(c1.commitment, CHAIN_ID, core);
        const c2 = buildCommitment({
            processId, buyer: buyer.address, seller: sellerTwo.address, token,
            payment: PAY_TWO, runningTotal: RT_TWO, checkoutHash: computeCheckoutHash(second), salt: 12n, commitDeadline: deadline,
        }, domain);

        const sign = async (c: typeof c1, seller: typeof sellerOne) =>
            [await buyer.signTypedData(c.typedData), await seller.signTypedData(c.typedData)] as const;
        const [b1, s1] = await sign(c1, sellerOne);
        await commit(wallet(buyer), publicClient, core, c1.commitment, b1, s1).then(({ hash }) => publicClient.waitForTransactionReceipt({ hash }));

        // ── The signer gate's bond against the Core's pull, second order ──
        // The gate reads the message as the signer daemon receives it, every
        // number a decimal string.
        const policy = validatePolicy({
            chainId: CHAIN_ID,
            verifyingContracts: [core],
            contracts: { [core]: ["0x00000000"], [token]: [APPROVE_SELECTOR] },
            token,
            ceilings: { perAction: "1000000", perPeriod: "1000000", periodSecs: 86400 },
            egress: [ANVIL_URL],
            rpcUrl: ANVIL_URL,
        });
        if (!policy.ok) throw new Error(policy.errors.join("; "));
        const asSent = Object.fromEntries(Object.entries(c2.typedData.message).map(([k, v]) => [k, typeof v === "bigint" ? v.toString() : v]));
        const request = { domain: c2.typedData.domain, primaryType: "Commitment", message: asSent };
        const gateSeller = evaluateTypedData(policy.policy, sellerTwo.address, request, { token: 0n, native: 0n });
        const gateBuyer = evaluateTypedData(policy.policy, buyer.address, request, { token: 0n, native: 0n });
        const balance = (a: Address) => publicClient.readContract({ address: token, abi: MOCK_ERC20_ABI, functionName: "balanceOf", args: [a] });
        const [buyerBefore, sellerBefore] = [await balance(buyer.address), await balance(sellerTwo.address)];
        const [b2, s2] = await sign(c2, sellerTwo);
        await commit(wallet(buyer), publicClient, core, c2.commitment, b2, s2).then(({ hash }) => publicClient.waitForTransactionReceipt({ hash }));
        const pulledFromSeller = sellerBefore - await balance(sellerTwo.address);
        const pulledFromBuyer = buyerBefore - await balance(buyer.address);
        // Worked by hand: the seller bonds 2×500, the buyer 2×200.
        expect([pulledFromSeller, pulledFromBuyer]).toEqual([1000n, 400n]);
        expect([gateSeller.risk.token, gateBuyer.risk.token]).toEqual([pulledFromSeller, pulledFromBuyer]);

        expect(await fetchRunningTotal(publicClient, core, processId)).toBe(RT_TWO);

        // ── An attestation, then the closing ──
        const { proof } = buildSignedClauseInclusionProof(first, CLAUSE_KEY);
        const contentRef = keccak256(stringToHex("first order's report"));
        await send(sellerOne, coordinator, ATTESTATION_COORDINATOR_ABI, "attestAsSeller",
            [c1.commitment, CLAUSE_KEY, 1, hashClauseData(first.clauses[0]), proof, contentRef]);
        await send(buyer, core, CORE_ABI, "resolveProcess", [processId, [c1.commitment, c2.commitment]]);

        const addresses = { core, attestationCoordinator: coordinator, keyRegistry: keys, membersRegistry: members };
        const events = await fetchCoreEvents(publicClient, addresses, fromBlock);
        const order1 = computeOrderHash(c1.commitment, CHAIN_ID, core);
        const order2 = computeOrderHash(c2.commitment, CHAIN_ID, core);
        expect(events.orderCommitted.map((e) => [e.orderHash, e.processId, e.buyer, e.seller, e.payment, e.runningTotal, e.checkoutHash]))
            .toEqual([
                [order1, processId, buyer.address, sellerOne.address, PAY_ONE, PAY_ONE, c1.commitment.checkoutHash],
                [order2, processId, buyer.address, sellerTwo.address, PAY_TWO, RT_TWO, c2.commitment.checkoutHash],
            ]);
        // Each seller is paid twice its running total plus its payment; the
        // buyer gets back its bond less the payment, per order.
        expect(events.orderResolved.map((e) => [e.orderHash, e.sellerPayout, e.buyerPayout]))
            .toEqual([[order1, 900n, 300n], [order2, 1200n, 200n]]);
        expect(events.processResolved.map((e) => [e.processId, e.buyer, e.orderCount])).toEqual([[processId, buyer.address, 2n]]);
        expect(await fetchProcessesResolved(publicClient, addresses, [processId], fromBlock))
            .toEqual([{ processId, resolved: true, resolvedBlock: events.processResolved[0].blockNumber }]);

        const attestations = await fetchAttestationRecords(publicClient, addresses, fromBlock);
        expect(attestations.map((a) => [a.orderHash, a.processId, a.attester, a.clauseId, a.stage, a.contentRef, a.universe]))
            .toEqual([[order1, processId, sellerOne.address, CLAUSE_KEY, 1, contentRef, "direct"]]);

        // ── The registries' logs into the discovery parsers ──
        const discovery = await fetchDiscoveryEvents(publicClient, addresses, fromBlock);
        expect(discovery.clauseRegistered.map((e) => [e.clauseKey, e.registeredBy, e.contentURI])).toEqual([[CLAUSE_KEY, deployer.address, "ipfs://clause"]]);
        expect(discovery.agreementRegistered.map((e) => [e.agreementHash, e.registeredBy, e.contentURI])).toEqual([[AGREEMENT_KEY, deployer.address, "ipfs://agreement"]]);
        expect(discovery.assemblyRegistered.map((e) => [e.processDesignHash, e.registeredBy, e.contentURI])).toEqual([[DESIGN, deployer.address, "ipfs://design"]]);
        expect(discovery.memberRegistered.map((e) => [e.member, e.metadataURI, e.updated])).toEqual([
            [deployer.address, "ipfs://designer", false],
            [sellerOne.address, "ipfs://seller-one", false],
            [sellerTwo.address, "ipfs://seller-two", false],
        ]);

        // ── Each seller counted, and the counter's logs into the reward readers ──
        const context = await fetchUsageClaimContext(publicClient, counter);
        await send(sellerOne, counter, USAGE_COUNTER_ABI, "recordUse", [...recordUseArgs(c1.commitment, buildUsageClaim(c1.commitment, first, context))]);
        await send(sellerOne, counter, USAGE_COUNTER_ABI, "recordUse", [...recordUseArgs(c2.commitment, buildUsageClaim(c2.commitment, second, context))]);
        const tip = await publicClient.getBlockNumber();
        const usage = (await fetchUsageRecords(publicClient, counter, tip)).filter((r) => r.processId === processId);
        expect(usage.map((r) => [r.processDesignHash, r.period, r.seller, r.tally])).toEqual([
            [DESIGN, 0, sellerOne.address, 1n],
            [DESIGN, 0, sellerTwo.address, 2n],
        ]);
        expect((await fetchProcessAttributions(publicClient, counter, tip)).map((a) => [a.processId, a.processDesignHash]))
            .toEqual([[processId, DESIGN]]);
        const accruals = computeUsageAccruals(usage);
        expect(accruals.get(0)!.byProcessDesign.get(DESIGN.toLowerCase())!.tally).toBe(2n);
        expect(accruals.get(0)!.totalTally).toBe(await publicClient.readContract({ address: counter, abi: USAGE_COUNTER_ABI, functionName: "totalTallyIn", args: [0] }));

        // ── The period closes; the minter finalizes it and the designer claims ──
        await testClient.increaseTime({ seconds: Number(PERIOD_LENGTH) + 1 });
        await testClient.mine({ blocks: 1 });
        await send(deployer, minter, RPGF_MINTER_ABI, "finalize", [0]);
        const finalized = await fetchPeriodFinalizations(publicClient, minter, { fromBlock, toBlock: "latest" });
        // The SDK's mirror of the release rule, from the counted tally alone:
        // a thirty-second of the untouched reserve.
        const mirrored = finalizeRpgfPeriods({ finalizedThrough: 0, released: 0n }, { reserve: RESERVE, divisor: DIVISOR }, [{ totalTally: 2n }]);
        expect(finalized).toEqual(mirrored);
        expect(finalized[0].alloc).toBe(RESERVE / 32n);

        const claim = await send(deployer, minter, RPGF_MINTER_ABI, "claim", [0, [DESIGN]]);
        const claimed = await publicClient.getContractEvents({ address: minter, abi: RPGF_MINTER_ABI, eventName: "Claimed", fromBlock: claim.blockNumber, toBlock: claim.blockNumber });
        // The only design counted in the period takes its whole allocation.
        expect(claimed.map((e) => [e.args.periodId, e.args.account, e.args.amount, e.args.tally]))
            .toEqual([[0, deployer.address, RESERVE / 32n, 2n]]);
    }, 120_000);
});
