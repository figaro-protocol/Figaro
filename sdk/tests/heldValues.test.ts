/**
 * heldValues — the values of an enum field a chain holds, read through the
 * reader a spec's `block.checkout.heldValues` hint names. The chain is a
 * stand-in TRANSPORT under a real viem client: each `eth_call` is decoded with
 * viem's own decoder and answered with viem's own encoder, from the court list
 * `test/fixtures/kleros-courts.json` (KlerosLiquid) or
 * `sdk/tests/fixtures/kleros-core-courts.json` (KlerosCore) holds, and a
 * court past the end is refused in the words of a real node (`PAST_THE_END`). The spec is the clause file as it stands in `clauses/`,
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
import klerosCoreSpecRaw from "../../clauses/figaro-arbitration-kleros-core.json" with { type: "json" };
import courtList from "../../test/fixtures/kleros-courts.json" with { type: "json" };
import coreCourtList from "./fixtures/kleros-core-courts.json" with { type: "json" };
import { CHAIN_ID } from "./parties.js";

interface Court { id: number; parent: number; name: string; policy: string }
interface Chain { chainId: number; arbitrator: string; policyRegistry: string; courts: Court[] }

/** An arbitrator's and the PolicyRegistry's two getters, as the stand-in
 *  chain decodes the calls and encodes the answers: KlerosLiquid's
 *  `courts(uint256)`, and KlerosCore's, which returns a seventh output. */
const LIQUID_ABI = parseAbi([
    "function courts(uint256) view returns (uint96 parent, bool hiddenVotes, uint256 minStake, uint256 alpha, uint256 feeForJuror, uint256 jurorsForCourtJump)",
    "function policies(uint256) view returns (string)",
]);
const CORE_ABI = parseAbi([
    "function courts(uint256) view returns (uint96 parent, bool hiddenVotes, uint256 minStake, uint256 alpha, uint256 feeForJuror, uint256 jurorsForCourtJump, bool disabled)",
    "function policies(uint256) view returns (string)",
]);

const chains = courtList.chains as Chain[];
const SEPOLIA = chains.find((c) => c.chainId === 11155111)!;
const MAINNET = chains.find((c) => c.chainId === 1)!;

/** What a node answers a court number past the end of the list with. KlerosCore
 *  reverts. KlerosLiquid, compiled before Solidity 0.8, ends on the INVALID
 *  instruction, which each node program words its own way: the two wordings
 *  were read from public nodes on Sepolia and on Ethereum. */
const PAST_THE_END = {
    revert: { code: 3, message: "execution reverted", data: "0x" },
    geth: { code: -32000, message: "invalid opcode: INVALID" },
    reth: { code: -32003, message: "EVM error: InvalidFEOpcode" },
};

/** A real viem client over a transport that serves `chain`'s court list
 *  through `abi`: `courts(i)` past the end is refused as `pastTheEnd` says,
 *  `policies(i)` past it is empty. */
function clientHolding(
    chain: Chain,
    courts: readonly Court[] = chain.courts,
    down = false,
    abi: typeof LIQUID_ABI | typeof CORE_ABI = LIQUID_ABI,
    pastTheEnd: { code: number; message: string; data?: string } | "0x" = abi === LIQUID_ABI ? PAST_THE_END.geth : PAST_THE_END.revert,
) {
    const calls: string[] = [];
    const transport = custom({
        async request({ method, params }: { method: string; params?: unknown }) {
            if (method === "eth_chainId") return `0x${chain.chainId.toString(16)}`;
            if (method !== "eth_call") throw new Error(`unexpected ${method}`);
            if (down) throw new Error("the node is down");
            const [{ to, data }] = params as [{ to: string; data: Hex }];
            calls.push(to.toLowerCase());
            const { functionName, args } = decodeFunctionData({ abi, data });
            const id = Number(args[0]);
            const court = courts.find((c) => c.id === id);
            if (functionName === "courts") {
                if (to.toLowerCase() !== chain.arbitrator.toLowerCase()) throw new Error("courts() read off the arbitrator");
                if (!court) {
                    if (pastTheEnd === "0x") return "0x";
                    throw Object.assign(new Error(pastTheEnd.message), pastTheEnd);
                }
                const result = abi[0].outputs.map((o) => (o.name === "parent" ? BigInt(court.parent) : o.type === "bool" ? false : 0n));
                return encodeFunctionResult({ abi, functionName: "courts", result: result as never });
            }
            if (to.toLowerCase() !== chain.policyRegistry.toLowerCase()) throw new Error("policies() read off the policy registry");
            return encodeFunctionResult({ abi, functionName: "policies", result: court ? court.policy : "" });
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

    it.each(Object.entries(PAST_THE_END))("reads the court list to its end when the node words the refusal as %s does", async (_node, answer) => {
        const io = clientHolding(MAINNET, MAINNET.courts, false, LIQUID_ABI, answer);
        expect(await readHeldValuesOutcome(hint, MAINNET.chainId, io)).toEqual({ kind: "held", values: allValues });
    });

    it("a refusal that is the node's own, such as too many requests, is not the end of the list", async () => {
        const io = clientHolding(MAINNET, MAINNET.courts, false, LIQUID_ABI, { code: -32005, message: "too many requests" });
        expect((await readHeldValuesOutcome(hint, MAINNET.chainId, io)).kind).toBe("unread");
    });

    it("an answer with no data is not the end of the list: an address that is not the arbitrator is unread, never held as empty", async () => {
        // No code at the address: the first court answers no data.
        expect((await readHeldValuesOutcome(hint, MAINNET.chainId, clientHolding(MAINNET, [], false, LIQUID_ABI, "0x"))).kind).toBe("unread");
        // No data past the last court read.
        expect((await readHeldValuesOutcome(hint, MAINNET.chainId, clientHolding(MAINNET, MAINNET.courts, false, LIQUID_ABI, "0x"))).kind).toBe("unread");
    });

    it("a revert a node words under another code than 3 ends the list as code 3 does", async () => {
        const io = clientHolding(MAINNET, MAINNET.courts, false, LIQUID_ABI, { code: -32000, message: "execution reverted" });
        expect(await readHeldValuesOutcome(hint, MAINNET.chainId, io)).toEqual({ kind: "held", values: allValues });
    });

    it("the same hint under another clause id reads the same: no clause is named", async () => {
        const other = specHeldValues({ ...klerosSpecRaw, clauseId: "another-court-clause", title: "Another" });
        const otherHint = Object.values(other.hints)[0]!;
        expect(await readHeldValuesOutcome(otherHint, MAINNET.chainId, clientHolding(MAINNET))).toEqual({ kind: "held", values: allValues });
    });

    it("a court whose policy cannot be read leaves the hint unread, never held as empty", async () => {
        const io = clientHolding(MAINNET);
        expect(await readHeldValuesOutcome(hint, MAINNET.chainId, { ...io, fetchJson: async () => null }))
            .toEqual({ kind: "unread", reason: expect.stringContaining("could not be read") });
    });

    it("a failed read, or a standard nobody registered, is not read — never held", async () => {
        const failing: HeldValuesContractRead = async () => { throw new Error("rpc down"); };
        const down = await readHeldValuesOutcome(hint, SEPOLIA.chainId, { readContract: failing, fetchJson: async () => null });
        expect(down.kind).toBe("unread");
        // A node that fails is not a revert: the court list is not read to its end.
        expect((await readHeldValuesOutcome(hint, SEPOLIA.chainId, clientHolding(SEPOLIA, SEPOLIA.courts, true))).kind).toBe("unread");
        const unknown = await readHeldValuesOutcome({ ...hint, reader: "no-such-standard" }, SEPOLIA.chainId, clientHolding(SEPOLIA));
        expect(unknown).toEqual({ kind: "unread", reason: expect.stringContaining('"no-such-standard"') });
        expect(await readHeldValues({ ...hint, reader: "no-such-standard" }, SEPOLIA.chainId, clientHolding(SEPOLIA))).toEqual([]);
    });

    it("a chain the hint gives no contracts for is unhinted, and a checkout offers every value there", async () => {
        expect(await readHeldValuesOutcome(hint, CHAIN_ID, clientHolding(SEPOLIA))).toEqual({ kind: "unhinted" });
        expect(await readHeldValues(hint, CHAIN_ID, clientHolding(SEPOLIA))).toBe("all");
    });

    it("a standard a stranger registers is read through the same call", async () => {
        registerHeldValuesReader("stranger-standard", async (ctx) => Object.keys(ctx.values).slice(0, 1));
        const stranger: HeldValuesHint = { reader: "stranger-standard", contracts: { "5": {} }, values: { x: ["X"], y: ["Y"] } };
        expect(await readHeldValues(stranger, 5, clientHolding(SEPOLIA))).toEqual(["x"]);
    });
});

describe("readHeldValuesOutcome — kleros-core-policy-courts over a real client", () => {
    const coreChains = coreCourtList.chains as Chain[];
    const ONE = coreChains.find((c) => c.chainId === 42161)!;
    const ARB_SEPOLIA = coreChains.find((c) => c.chainId === 421614)!;
    const core = specHeldValues(klerosCoreSpecRaw);
    const coreHint = Object.values(core.hints)[0]!;
    const coreValues = Object.keys(coreHint.values);
    const coreClient = (chain: Chain, courts: readonly Court[] = chain.courts) => clientHolding(chain, courts, false, CORE_ABI);

    it("on Arbitrum One, holds every court the values name, read off the hint's contracts", async () => {
        const io = coreClient(ONE);
        expect(core.malformed).toEqual([]);
        expect(await readHeldValuesOutcome(coreHint, ONE.chainId, io)).toEqual({ kind: "held", values: coreValues });
        expect(new Set(io.calls)).toEqual(new Set([ONE.arbitrator.toLowerCase(), ONE.policyRegistry.toLowerCase()]));
    });

    it("on Arbitrum Sepolia, holds the four courts that exist there and not the two Blockchain courts", async () => {
        expect(await readHeldValuesOutcome(coreHint, ARB_SEPOLIA.chainId, coreClient(ARB_SEPOLIA)))
            .toEqual({ kind: "held", values: ["general", "commerce", "agentic-commerce", "english-language"] });
    });

    it("the forking court, court 0, is no value's court, even when its policy carries a court's name", async () => {
        // Court 0 is named "General Court" and court 1 has no policy: no court
        // of the tree under court 1 is named "General Court", so `general` is
        // not held, while the courts below court 1 still are.
        const courts: Court[] = [
            { id: 0, parent: 0, name: "General Court", policy: "/forking" },
            { id: 1, parent: 0, name: "", policy: "" },
            ...ARB_SEPOLIA.courts.filter((c) => c.id > 1),
        ];
        const io = coreClient(ARB_SEPOLIA, courts);
        const fetchJson = async (uri: string) => ({ name: courts.find((c) => c.policy === uri)?.name });
        expect(await readHeldValuesOutcome(coreHint, ARB_SEPOLIA.chainId, { ...io, fetchJson }))
            .toEqual({ kind: "held", values: ["commerce", "agentic-commerce", "english-language"] });
    });

    it("a chain the hint gives no contracts for is unhinted, and a checkout offers every value there", async () => {
        expect(await readHeldValues(coreHint, SEPOLIA.chainId, coreClient(ONE))).toBe("all");
    });
});

describe("readHeldValuesOutcome — courts made up to try one rule each", () => {
    /** Courts numbered from 0, each given as its parent and its name. */
    const courtsOf = (...rows: readonly (readonly [number, string])[]): Court[] =>
        rows.map(([parent, name], id) => ({ id, parent, name, policy: `/${id}` }));
    const contracts = hint.contracts[String(SEPOLIA.chainId)]!;
    const read = (hintRead: HeldValuesHint, io: ReturnType<typeof clientHolding>) =>
        readHeldValuesOutcome(hintRead, SEPOLIA.chainId, io);
    const valuesHint = (values: HeldValuesHint["values"], reader = hint.reader): HeldValuesHint =>
        ({ ...hint, reader, values });
    /** `io` with every call of `functionName` for court 0 answered `answer`, as
     *  an agent's own `readContract` may. */
    const answering = (io: ReturnType<typeof clientHolding>, functionName: string, answer: unknown) => ({
        ...io,
        readContract: (async (call) =>
            call.functionName === functionName && call.args[0] === 0n ? answer : io.readContract(call)) as HeldValuesContractRead,
    });

    it("a value whose names two courts carry is not held", async () => {
        const io = clientHolding(SEPOLIA, courtsOf([0, "G"], [0, "A"], [0, "A"]));
        expect(await read(valuesHint({ g: ["G"], a: ["A"] }), io)).toEqual({ kind: "held", values: ["g"] });
    });

    it.each([
        ["no arbitrator", { policyRegistry: contracts.policyRegistry! }],
        ["no policy registry", { arbitrator: contracts.arbitrator! }],
        ["neither", {}],
    ])("a hint that names %s for the chain is unread, never held as empty", async (_what, roles) => {
        const partial = { ...hint, contracts: { [String(SEPOLIA.chainId)]: roles } };
        expect(await read(partial, clientHolding(SEPOLIA)))
            .toEqual({ kind: "unread", reason: expect.stringContaining("no arbitrator or no policy registry") });
    });

    it("asks the arbitrator for no court after the first number it refuses", async () => {
        const io = clientHolding(SEPOLIA, courtsOf([0, "G"], [0, "A"], [0, "B"]));
        await read(hint, io);
        expect(io.calls.filter((to) => to === SEPOLIA.arbitrator.toLowerCase())).toHaveLength(4);
    });

    it("under KlerosCore, a court whose parents end at court 0 and not at the root is no value's court", async () => {
        const io = clientHolding(SEPOLIA, courtsOf([0, "F"], [0, "G"], [0, "A"]), false, CORE_ABI);
        const core = valuesHint({ g: ["G"], a: ["A"] }, "kleros-core-policy-courts");
        expect(await read(core, io)).toEqual({ kind: "held", values: ["g"] });
    });

    it.each([
        ["an object", { parent: 0n }],
        ["nothing", null],
        ["a list whose parent is a boolean", [true]],
    ])("a court answered as %s is unread: no parent was returned", async (_what, answer) => {
        const io = answering(clientHolding(SEPOLIA, courtsOf([0, "G"])), "courts", answer);
        expect(await read(valuesHint({ g: ["G"] }), io))
            .toEqual({ kind: "unread", reason: "a court read returned no parent" });
    });

    it("a parent answered as a number is read as one answered as a bigint", async () => {
        const io = answering(clientHolding(SEPOLIA, courtsOf([0, "G"])), "courts", [0]);
        expect(await read(valuesHint({ g: ["G"] }), io)).toEqual({ kind: "held", values: ["g"] });
    });

    it.each([
        ["an empty text", ""],
        ["nothing", undefined],
        ["null", null],
    ])("no document is asked for when a court's policy is answered as %s", async (_what, answer) => {
        const io = answering(clientHolding(SEPOLIA, courtsOf([0, "G"])), "policies", answer);
        const asked: string[] = [];
        await read(hint, { ...io, fetchJson: async (uri) => { asked.push(uri); return { name: uri }; } });
        expect(asked).toEqual([]);
    });

    it.each(["7", "0", "-5"])("a court named %s is held like any other", async (name) => {
        const io = clientHolding(SEPOLIA, courtsOf([0, "G"], [0, name]));
        expect(await read(valuesHint({ numbered: [name] }), io)).toEqual({ kind: "held", values: ["numbered"] });
    });

    it("a court whose document names it with an empty text has no name, so no value finds it", async () => {
        const io = clientHolding(SEPOLIA, courtsOf([0, ""]));
        expect(await read(valuesHint({ blank: [""] }), io)).toEqual({ kind: "held", values: [] });
    });
});

describe("specHeldValues — what is not a well-formed entry", () => {
    const sound = { reader: "r", contracts: {}, values: {} };
    const address = hint.contracts[String(SEPOLIA.chainId)]!.arbitrator!;
    const ofMap = (heldValues: unknown) => specHeldValues({ block: { checkout: { heldValues } } });
    const onChain = (chainId: string, a: string) => ({ ...sound, contracts: { [chainId]: { arbitrator: a } } });
    const listing = (names: unknown) => ({ ...sound, values: { x: names } });

    it("the entry each case below breaks in one place is well formed", () => {
        expect(ofMap({ a: onChain("1", address) }).malformed).toEqual([]);
        expect(ofMap({ a: listing(["X"]) }).malformed).toEqual([]);
    });

    it.each<[string, unknown]>([
        ["is null", null],
        ["names no reader", { contracts: {}, values: {} }],
        ["names a number as its reader", { ...sound, reader: 5 }],
        ["gives no contracts", { reader: "r", values: {} }],
        ["gives null as its contracts", { ...sound, contracts: null }],
        ["gives a list as its contracts", { ...sound, contracts: [] }],
        ["gives a number as its contracts", { ...sound, contracts: 5 }],
        ["names a chain by a word", onChain("mainnet", address)],
        ["names chain 0", onChain("0", address)],
        ["writes a chain id with a leading zero", onChain("01", address)],
        ["gives a short address", onChain("1", "0x12")],
        ["gives no values", { reader: "r", contracts: {} }],
        ["gives null as its values", { ...sound, values: null }],
        ["gives a list as its values", { ...sound, values: [] }],
        ["gives a number as its values", { ...sound, values: 5 }],
        ["gives a value an empty list", listing([])],
        ["gives a value a text", listing("X")],
        ["gives a value null", listing(null)],
        ["gives a value a number", listing(5)],
        ["lists an empty name", listing([""])],
        ["lists a number", listing([5])],
        ["lists a boolean", listing([true])],
        ["lists an object", listing([{}])],
        ["lists null", listing([null])],
        ["lists undefined", listing([undefined])],
    ])("names an entry that %s", (_what, entry) => {
        expect(ofMap({ a: entry })).toEqual({ hints: {}, malformed: ["a"] });
    });

    it.each<[string, unknown]>([
        ["null", null],
        ["a list", []],
        ["a number", 5],
        ["an empty text", ""],
    ])("names the map itself when it is %s", (_what, map) => {
        expect(ofMap(map)).toEqual({ hints: {}, malformed: ["(the map itself)"] });
    });
});

describe("readHeldValuesOutcome — a list that is not read whole is unread", () => {
    const named = (count: number): Court[] =>
        Array.from({ length: count }, (_, id) => ({ id, parent: 0, name: `C${id}`, policy: `/${id}` }));
    const first: HeldValuesHint = { ...hint, values: { first: ["C0"] } };

    it.each<[string, () => Promise<unknown>]>([
        ["throws", async () => { throw new Error("gateway timeout"); }],
        ["answers null", async () => null],
    ])("when the fetch of one court's policy %s, though another court answers the value", async (_what, failing) => {
        const io = clientHolding(SEPOLIA, named(3));
        const fetchJson = async (uri: string) => (uri === "/2" ? failing() : io.fetchJson(uri));
        expect((await readHeldValuesOutcome(first, SEPOLIA.chainId, { ...io, fetchJson })).kind).toBe("unread");
    });

    it("past 256 courts, and not at 256", async () => {
        expect(await readHeldValuesOutcome(first, SEPOLIA.chainId, clientHolding(SEPOLIA, named(256)))).toEqual({ kind: "held", values: ["first"] });
        expect(await readHeldValuesOutcome(first, SEPOLIA.chainId, clientHolding(SEPOLIA, named(257))))
            .toEqual({ kind: "unread", reason: expect.stringContaining("more than 256 courts") });
    });
});

describe("specHeldValues — an entry named __proto__", () => {
    it("is kept as any other, as a field and as a value", () => {
        const entry = '{"reader":"r","contracts":{},"values":{"__proto__":["X"]}}';
        const read = specHeldValues(JSON.parse(`{"block":{"checkout":{"heldValues":{"__proto__":${entry}}}}}`));
        expect(Object.keys(read.hints)).toEqual(["__proto__"]);
        expect(Object.entries(Object.values(read.hints)[0]!.values)).toEqual([["__proto__", ["X"]]]);
        expect(read.malformed).toEqual([]);
    });
});
