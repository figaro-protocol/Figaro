/**
 * recordProcessUsage — the headless usage recording after a resolve. Each
 * seller of a resolved process is one count of the process design its first
 * order names: that order's call carries the provenance leaf and its proof, and
 * attributes the process; every other seller is counted with a zero process
 * design and no proof. A seller whose member stake, or a process design whose
 * registration, has not yet stood the counter's seasoning time is reported as
 * deferred, never as failed: its count is refused today and accepted later.
 */
import { describe, it, expect } from "vitest";
import { decodeFunctionData, encodeFunctionData, encodePacked, getAddress, keccak256, type Abi, type AbiFunction, type Address, type Hex, type PublicClient, type WalletClient } from "viem";
import { recordProcessUsage } from "../src/agent/index.js";
import { USAGE_COUNTER_ABI } from "../src/abis.js";
import { PROVENANCE_LEAF_KEY, buildProvenanceInclusionProof, computeCheckoutHash, computeProvenanceLeaf, verifyInclusionProof, type Agreement } from "../src/agreement.js";
import { computeCommitmentProcessId } from "../src/commitments.js";
import type { Commitment } from "../src/types.js";
import { keyOf } from "./specFixtures.js";

const COUNTER = "0x00000000000000000000000000000000000c0de5" as Address;
const CORE = "0x0000000000000000000000000000000000c0ffee" as Address;
const MEMBERS = "0x000000000000000000000000000000000000face" as Address;
const DESIGNS = "0x000000000000000000000000000000000000d5d5" as Address;
const ZERO: Hex = `0x${"00".repeat(32)}`;
const AGREEMENT_HASH = keccak256(encodePacked(["string"], ["an-agreement"]));
const DESIGN = keccak256(encodePacked(["string"], ["a-process-design"]));
const CHAIN_ID = 31337;
const NOW = 100_000_000n;
const SEASONING = 90n * 86_400n;

const BUYER = getAddress("0x0000000000000000000000000000000000000b0b");
const SELLER = getAddress("0x0000000000000000000000000000000000005e11");
const OTHER_SELLER = getAddress("0x0000000000000000000000000000000000005e12");
const NEW_SELLER = getAddress("0x0000000000000000000000000000000000005e13");

function agreement(seller: Address, provenance?: Agreement["provenance"]): Agreement {
    return {
        version: "a1", buyer: BUYER, seller,
        clauses: [{ clause: keyOf("figaro-modalities"), data: { modality: "pickup" } }],
        ...(provenance ? { provenance } : {}),
    };
}

function order(salt: bigint, seller: Address, processId: Hex, checkoutHash: Hex): Commitment {
    return {
        processId, buyer: BUYER, seller,
        token: getAddress("0x00000000000000000000000000000000000007ed"),
        payment: 100n, runningTotal: 100n * salt, checkoutHash, salt, commitDeadline: 2n,
    };
}

const ROOT_AGREEMENT = agreement(SELLER, { agreementHash: AGREEMENT_HASH, processDesignHash: DESIGN });
const ROOT = order(1n, SELLER, ZERO, computeCheckoutHash(ROOT_AGREEMENT));
const PROCESS_ID = computeCommitmentProcessId(ROOT, CHAIN_ID, CORE);
const SECOND_AGREEMENT = agreement(OTHER_SELLER);
const SECOND = order(2n, OTHER_SELLER, PROCESS_ID, computeCheckoutHash(SECOND_AGREEMENT));

/** One write as the counter would receive it: decoded from the calldata the
 *  production ABI encodes, each argument under its ABI name. */
interface Sent { functionName: string; args: Record<string, unknown> }

/** Stub clients: the counter, the members registry and the process registry
 *  answer what the recorder reads; any other read throws. */
function clients(opts: {
    liveSince?: Record<string, bigint>;
    registeredAt?: bigint;
    attributedTo?: Hex;
    failSeller?: Address;
} = {}) {
    const sent: Sent[] = [];
    const reads: string[] = [];
    const liveSince = opts.liveSince ?? {};
    const publicClient = {
        getChainId: async () => CHAIN_ID,
        getBlock: async () => ({ timestamp: NOW }),
        readContract: async ({ address, functionName, args }: { address: Address; functionName: string; args?: readonly unknown[] }) => {
            reads.push(functionName);
            if (address === COUNTER) {
                if (functionName === "core") return CORE;
                if (functionName === "provenanceLeaf") return PROVENANCE_LEAF_KEY;
                if (functionName === "seasoning") return SEASONING;
                if (functionName === "members") return MEMBERS;
                if (functionName === "processDesigns") return DESIGNS;
                if (functionName === "processUse") return [opts.attributedTo ?? ZERO, false, 0];
            }
            if (address === MEMBERS && functionName === "liveSince") return liveSince[(args![0] as string).toLowerCase()] ?? 1n;
            if (address === DESIGNS && functionName === "standing") return [BUYER, opts.registeredAt ?? 1n, false];
            throw new Error(`unexpected read ${address}.${functionName}(${(args ?? []).join(",")})`);
        },
        waitForTransactionReceipt: async () => ({ status: "success" }),
    } as unknown as PublicClient;
    const walletClient = {
        account: { address: BUYER },
        chain: null,
        writeContract: async (req: { address: Address; abi: typeof USAGE_COUNTER_ABI; functionName: string; args: readonly unknown[] }) => {
            if (req.address !== COUNTER) throw new Error(`write to ${req.address}, not the counter`);
            // Encode with the counter's ABI as a node would: an argument the
            // function's ABI refuses throws here.
            const data = encodeFunctionData({ abi: req.abi, functionName: req.functionName, args: req.args } as never);
            const decoded = decodeFunctionData({ abi: USAGE_COUNTER_ABI, data });
            const fn = (USAGE_COUNTER_ABI as Abi).find((i): i is AbiFunction => i.type === "function" && i.name === decoded.functionName)!;
            const args = Object.fromEntries(fn.inputs.map((input, i) => [input.name!, (decoded.args ?? [])[i]]));
            if (opts.failSeller && (args.order as Commitment).seller === opts.failSeller) throw new Error("AlreadyCounted");
            sent.push({ functionName: decoded.functionName, args });
            return `0x${"1".repeat(64)}` as Hex;
        },
    } as unknown as WalletClient;
    return { publicClient, walletClient, sent, reads };
}

describe("recordProcessUsage", () => {
    it("sends recordUse for the first order with its provenance, then each other seller with a zero hash and no proof", async () => {
        const { publicClient, walletClient, sent } = clients();
        const report = await recordProcessUsage(walletClient, publicClient, COUNTER, [
            { commitment: SECOND, agreement: SECOND_AGREEMENT },
            { commitment: ROOT, agreement: ROOT_AGREEMENT },
        ]);

        expect(sent.map((s) => s.functionName)).toEqual(["recordUse", "recordUse"]);
        const proof = buildProvenanceInclusionProof(ROOT_AGREEMENT).proof;
        expect(sent[0].args).toEqual({ order: ROOT, agreementHash: AGREEMENT_HASH, processDesignHash: DESIGN, proof });
        expect(verifyInclusionProof(ROOT.checkoutHash, computeProvenanceLeaf(AGREEMENT_HASH, DESIGN), proof)).toBe(true);
        expect(sent[1].args).toEqual({ order: SECOND, agreementHash: ZERO, processDesignHash: ZERO, proof: [] });
        expect(report).toEqual({ attributed: DESIGN, recorded: [SELLER, OTHER_SELLER], deferred: [], failures: [] });
    });

    it("sends a seller's first order only: a second order of the same seller adds no use", async () => {
        const { publicClient, walletClient, sent } = clients();
        const again = order(3n, OTHER_SELLER, PROCESS_ID, SECOND.checkoutHash);
        await recordProcessUsage(walletClient, publicClient, COUNTER, [
            { commitment: ROOT, agreement: ROOT_AGREEMENT },
            { commitment: SECOND, agreement: SECOND_AGREEMENT },
            { commitment: again, agreement: SECOND_AGREEMENT },
        ]);
        expect(sent.map((s) => (s.args.order as Commitment).salt)).toEqual([1n, 2n]);
    });

    it("reports a seller whose stake has not stood the seasoning time as deferred, and sends nothing for it", async () => {
        const since = NOW - 10n;
        const { publicClient, walletClient, sent } = clients({ liveSince: { [OTHER_SELLER.toLowerCase()]: since, [NEW_SELLER.toLowerCase()]: 0n } });
        const thirdAgreement = agreement(NEW_SELLER);
        const third = order(4n, NEW_SELLER, PROCESS_ID, computeCheckoutHash(thirdAgreement));
        const report = await recordProcessUsage(walletClient, publicClient, COUNTER, [
            { commitment: ROOT, agreement: ROOT_AGREEMENT },
            { commitment: SECOND, agreement: SECOND_AGREEMENT },
            { commitment: third, agreement: thirdAgreement },
        ]);
        expect(sent).toHaveLength(1);
        expect(report.recorded).toEqual([SELLER]);
        expect(report.failures).toEqual([]);
        expect(report.deferred).toEqual([
            { seller: OTHER_SELLER, reason: "seller-not-seasoned", countableAt: since + SEASONING },
            { seller: NEW_SELLER, reason: "seller-not-staked" },
        ]);
    });

    it("still sends the first order's call when its seller is not seasoned: the attribution stands, and the seller is deferred", async () => {
        const since = NOW - 1n;
        const { publicClient, walletClient, sent } = clients({ liveSince: { [SELLER.toLowerCase()]: since } });
        const report = await recordProcessUsage(walletClient, publicClient, COUNTER, [
            { commitment: ROOT, agreement: ROOT_AGREEMENT },
            { commitment: SECOND, agreement: SECOND_AGREEMENT },
        ]);
        expect(sent.map((s) => (s.args.order as Commitment).seller)).toEqual([SELLER, OTHER_SELLER]);
        expect(report.attributed).toBe(DESIGN);
        expect(report.recorded).toEqual([OTHER_SELLER]);
        expect(report.deferred).toEqual([{ seller: SELLER, reason: "seller-not-seasoned", countableAt: since + SEASONING }]);
    });

    it("a process design registered less than the seasoning time ago defers every seller, and the first order still attributes", async () => {
        const registeredAt = NOW - 100n;
        const { publicClient, walletClient, sent } = clients({ registeredAt });
        const report = await recordProcessUsage(walletClient, publicClient, COUNTER, [
            { commitment: ROOT, agreement: ROOT_AGREEMENT },
            { commitment: SECOND, agreement: SECOND_AGREEMENT },
        ]);
        expect(sent).toHaveLength(1);
        expect(report.attributed).toBe(DESIGN);
        expect(report.recorded).toEqual([]);
        expect(report.deferred.map((d) => [d.seller, d.reason, d.countableAt])).toEqual([
            [SELLER, "process-design-not-seasoned", registeredAt + SEASONING],
            [OTHER_SELLER, "process-design-not-seasoned", registeredAt + SEASONING],
        ]);
    });

    it("without the first order, reads the process's stored attribution to season its process design", async () => {
        const registeredAt = NOW - 100n;
        const { publicClient, walletClient, sent, reads } = clients({ registeredAt, attributedTo: DESIGN });
        const report = await recordProcessUsage(walletClient, publicClient, COUNTER, [{ commitment: SECOND, agreement: SECOND_AGREEMENT }]);
        expect(reads).toContain("processUse");
        expect(sent).toHaveLength(0);
        expect(report.deferred).toEqual([{ seller: OTHER_SELLER, reason: "process-design-not-seasoned", countableAt: registeredAt + SEASONING }]);
    });

    it("a call that fails lands in the failures and the others still go", async () => {
        const { publicClient, walletClient, sent } = clients({ failSeller: OTHER_SELLER });
        const report = await recordProcessUsage(walletClient, publicClient, COUNTER, [
            { commitment: ROOT, agreement: ROOT_AGREEMENT },
            { commitment: SECOND, agreement: SECOND_AGREEMENT },
        ]);
        expect(sent).toHaveLength(1);
        expect(report.recorded).toEqual([SELLER]);
        expect(report.failures).toEqual([`seller ${OTHER_SELLER}: AlreadyCounted`]);
    });

    it("a first order whose provenance is malformed has no provable call: the report says so, and the other sellers go on", async () => {
        const { publicClient, walletClient, sent } = clients({ attributedTo: DESIGN });
        const broken = agreement(SELLER, { agreementHash: AGREEMENT_HASH, processDesignHash: "0x12" as Hex });
        const report = await recordProcessUsage(walletClient, publicClient, COUNTER, [
            { commitment: ROOT, agreement: broken },
            { commitment: SECOND, agreement: SECOND_AGREEMENT },
        ]);
        expect(sent.map((s) => (s.args.order as Commitment).seller)).toEqual([OTHER_SELLER]);
        expect(report.attributed).toBeUndefined();
        expect(report.failures).toHaveLength(1);
        expect(report.failures[0]).toMatch(/^agreement: .*0x12/);
    });
});

describe("recordProcessUsage — the edges of each check", () => {
    it("refuses a wallet with no account before any read", async () => {
        const { publicClient, walletClient, reads } = clients();
        const noAccount = { ...walletClient, account: undefined } as unknown as WalletClient;
        await expect(recordProcessUsage(noAccount, publicClient, COUNTER, [{ commitment: ROOT, agreement: ROOT_AGREEMENT }]))
            .rejects.toThrow("recordProcessUsage: wallet has no account");
        expect(reads).toEqual([]);
    });

    it("gives an empty report for no entry, and sends nothing", async () => {
        const { publicClient, walletClient, sent } = clients();
        expect(await recordProcessUsage(walletClient, publicClient, COUNTER, [])).toEqual({ recorded: [], deferred: [], failures: [] });
        expect(sent).toEqual([]);
    });

    it("counts a call that mined and reverted as a failure: no seller recorded, no design attributed", async () => {
        const { publicClient, walletClient } = clients();
        const reverting = { ...publicClient, waitForTransactionReceipt: async () => ({ status: "reverted" }) } as unknown as PublicClient;
        const report = await recordProcessUsage(walletClient, reverting, COUNTER, [
            { commitment: ROOT, agreement: ROOT_AGREEMENT },
            { commitment: SECOND, agreement: SECOND_AGREEMENT },
        ]);
        const tx = `0x${"1".repeat(64)}`;
        expect(report).toEqual({
            recorded: [], deferred: [],
            failures: [`seller ${SELLER}: recordUse reverted on-chain (tx ${tx})`, `seller ${OTHER_SELLER}: recordUse reverted on-chain (tx ${tx})`],
        });
    });

    it("for a first order with no provenance, asks the counter for the process id FigaroCore derives on this chain", async () => {
        const { publicClient, walletClient } = clients({ attributedTo: DESIGN });
        const bare = agreement(SELLER);
        const root = order(5n, SELLER, ZERO, computeCheckoutHash(bare));
        const asked: unknown[] = [];
        const inner = publicClient.readContract as (request: { functionName: string; args?: readonly unknown[] }) => Promise<unknown>;
        const watching = {
            ...publicClient,
            readContract: async (request: { functionName: string; args?: readonly unknown[] }) => {
                if (request.functionName === "processUse") asked.push(request.args![0]);
                return inner(request);
            },
        } as unknown as PublicClient;
        await recordProcessUsage(walletClient, watching, COUNTER, [{ commitment: root, agreement: bare }]);
        expect(asked).toEqual([computeCommitmentProcessId(root, CHAIN_ID, CORE)]);
    });
});
