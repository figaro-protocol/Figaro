/**
 * heldValues — the values of an enum field a chain holds, read through the
 * reader a spec's `block.checkout.heldValues` hint names. The chain is a
 * stand-in TRANSPORT under a real viem client: each `eth_call` is decoded with
 * viem's own decoder and answered with viem's own encoder, from the court list
 * `test/fixtures/kleros-courts.json` holds, and a court past the end reverts
 * as a node answers. The spec is the clause file as it stands in `clauses/`,
 * read only through its hint; a second spec under another id shows the reader
 * reads no clause id.
 */
import { describe, expect, it } from "vitest";
import {
    createPublicClient,
    custom,
    decodeFunctionData,
    encodeFunctionResult,
    parseAbi,
    type Hex,
} from "viem";
import {
    readHeldValues,
    readHeldValuesOutcome,
    registerHeldValuesReader,
    specHeldValues,
    type HeldValuesContractRead,
    type HeldValuesHint,
} from "../src/heldValues.js";
import klerosSpecRaw from "../../clauses/figaro-arbitration-kleros.json" with { type: "json" };
import courtList from "../../test/fixtures/kleros-courts.json" with { type: "json" };

interface Court { id: number; parent: number; name: string; policy: string }
interface Chain { chainId: number; arbitrator: string; policyRegistry: string; courts: Court[] }

/** KlerosLiquid's and the PolicyRegistry's two getters, as the stand-in
 *  chain decodes the calls and encodes the answers. */
const CHAIN_ABI = parseAbi([
    "function courts(uint256) view returns (uint96 parent, bool hiddenVotes, uint256 minStake, uint256 alpha, uint256 feeForJuror, uint256 jurorsForCourtJump)",
    "function policies(uint256) view returns (string)",
]);

const chains = courtList.chains as Chain[];
const SEPOLIA = chains.find((c) => c.chainId === 11155111)!;
const MAINNET = chains.find((c) => c.chainId === 1)!;

/** A real viem client over a transport that serves `chain`'s court list:
 *  `courts(i)` past the end reverts, `policies(i)` past it is empty. */
function clientHolding(chain: Chain, courts: readonly Court[] = chain.courts, down = false) {
    const calls: string[] = [];
    const transport = custom({
        async request({ method, params }: { method: string; params?: unknown }) {
            if (method === "eth_chainId") return `0x${chain.chainId.toString(16)}`;
            if (method !== "eth_call") throw new Error(`unexpected ${method}`);
            if (down) throw new Error("the node is down");
            const [{ to, data }] = params as [{ to: string; data: Hex }];
            calls.push(to.toLowerCase());
            const { functionName, args } = decodeFunctionData({ abi: CHAIN_ABI, data });
            const id = Number(args[0]);
            const court = courts.find((c) => c.id === id);
            if (functionName === "courts") {
                if (to.toLowerCase() !== chain.arbitrator.toLowerCase()) throw new Error("courts() read off the arbitrator");
                if (!court) throw Object.assign(new Error("execution reverted"), { code: 3, data: "0x" });
                return encodeFunctionResult({ abi: CHAIN_ABI, functionName: "courts", result: [BigInt(court.parent), false, 0n, 0n, 0n, 0n] });
            }
            if (to.toLowerCase() !== chain.policyRegistry.toLowerCase()) throw new Error("policies() read off the policy registry");
            return encodeFunctionResult({ abi: CHAIN_ABI, functionName: "policies", result: court ? court.policy : "" });
        },
    }, { retryCount: 0 });
    const client = createPublicClient({ transport });
    const readContract: HeldValuesContractRead = (args) =>
        client.readContract(args as Parameters<typeof client.readContract>[0]);
    const fetchJson = async (uri: string) => ({ name: courts.find((c) => c.policy === uri)?.name });
    return { readContract, fetchJson, calls };
}

const { hints, malformed } = specHeldValues(klerosSpecRaw);
const [field, hint] = Object.entries(hints)[0] as [string, HeldValuesHint];
const allValues = Object.keys(hint.values);

describe("specHeldValues", () => {
    it("reads the hint a spec declares, and reports none malformed", () => {
        expect(malformed).toEqual([]);
        expect(Object.keys(hints)).toEqual([field]);
        expect(hint.contracts[String(SEPOLIA.chainId)]).toBeDefined();
    });

    it("passes over a spec that declares none, and names a malformed entry", () => {
        expect(specHeldValues({ fields: [] })).toEqual({ hints: {}, malformed: [] });
        const broken = { block: { checkout: { heldValues: { a: { reader: "", contracts: {}, values: {} }, b: hint } } } };
        const read = specHeldValues(broken);
        expect(read.malformed).toEqual(["a"]);
        expect(Object.keys(read.hints)).toEqual(["b"]);
    });
});

describe("readHeldValuesOutcome — kleros-liquid-policy-courts over a real client", () => {
    it("on a chain holding only the General Court of the values, holds that one alone, read off the hint's contracts", async () => {
        const io = clientHolding(SEPOLIA);
        const outcome = await readHeldValuesOutcome(hint, SEPOLIA.chainId, io);
        expect(outcome.kind).toBe("held");
        const held = outcome.kind === "held" ? outcome.values : [];
        expect(held.length).toBe(1);
        expect(hint.values[held[0]!]).toEqual([SEPOLIA.courts.find((c) => c.id === 0)!.name]);
        expect(new Set(io.calls)).toEqual(new Set([SEPOLIA.arbitrator.toLowerCase(), SEPOLIA.policyRegistry.toLowerCase()]));
    });

    it("on a chain holding every court the values name, holds them all", async () => {
        const outcome = await readHeldValuesOutcome(hint, MAINNET.chainId, clientHolding(MAINNET));
        expect(outcome).toEqual({ kind: "held", values: allValues });
    });

    it("the same hint under another clause id reads the same: no clause is named", async () => {
        const other = specHeldValues({ ...klerosSpecRaw, clauseId: "another-court-clause", title: "Another" });
        const otherHint = Object.values(other.hints)[0]!;
        expect(await readHeldValuesOutcome(otherHint, MAINNET.chainId, clientHolding(MAINNET))).toEqual({ kind: "held", values: allValues });
    });

    it("a court whose policy cannot be read has no name, so no value finds it", async () => {
        const io = clientHolding(MAINNET);
        expect(await readHeldValuesOutcome(hint, MAINNET.chainId, { ...io, fetchJson: async () => null })).toEqual({ kind: "held", values: [] });
    });

    it("a failed read, or a standard nobody registered, is not read — never held", async () => {
        const failing: HeldValuesContractRead = async () => { throw new Error("rpc down"); };
        const down = await readHeldValuesOutcome(hint, SEPOLIA.chainId, { readContract: failing, fetchJson: async () => null });
        expect(down.kind).toBe("unread");
        // A node that fails is not a revert: the court list is not read to its end.
        expect((await readHeldValuesOutcome(hint, SEPOLIA.chainId, clientHolding(SEPOLIA, SEPOLIA.courts, true))).kind).toBe("unread");
        const unknown = await readHeldValuesOutcome({ ...hint, reader: "no-such-standard" }, SEPOLIA.chainId, clientHolding(SEPOLIA));
        expect(unknown.kind).toBe("unread");
        expect(await readHeldValues({ ...hint, reader: "no-such-standard" }, SEPOLIA.chainId, clientHolding(SEPOLIA))).toEqual([]);
    });

    it("a chain the hint gives no contracts for is unhinted, and a checkout offers every value there", async () => {
        expect(await readHeldValuesOutcome(hint, 31337, clientHolding(SEPOLIA))).toEqual({ kind: "unhinted" });
        expect(await readHeldValues(hint, 31337, clientHolding(SEPOLIA))).toBe("all");
    });

    it("a standard a stranger registers is read through the same call", async () => {
        registerHeldValuesReader("stranger-standard", async (ctx) => Object.keys(ctx.values).slice(0, 1));
        const stranger: HeldValuesHint = { reader: "stranger-standard", contracts: { "5": {} }, values: { x: ["X"], y: ["Y"] } };
        expect(await readHeldValues(stranger, 5, clientHolding(SEPOLIA))).toEqual(["x"]);
    });
});
