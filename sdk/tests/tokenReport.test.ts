/**
 * The token report's reads, against a stub node: every branch of each
 * property, a node error as "not determined", and a plain token with no
 * property. The same reader against real token contracts on a chain is
 * `token-report-e2e.test.ts`.
 */
import { describe, expect, it } from "vitest";
import {
    createPublicClient, custom, getAddress, keccak256, numberToHex, stringToHex,
    toFunctionSelector, type Address, type Hex,
} from "viem";
import {
    BLOCKLIST_SIGNATURES, ERC1820_REGISTRY, HOLDER_CALL_PROBE_CODE, HOLDER_CALL_PROBE_TOPIC, UPGRADE_STORAGE_KEYS,
    codePushes, readStorageWord, readTokenReport, type TokenFinding,
} from "../src/index.js";
import { SIMULATE_UNSERVED, simulatedCall } from "./ethCallNode.js";
import { word, addressWord } from "./hex.js";
import { ZERO_ADDRESS } from "./parties.js";

const TOKEN: Address = "0x1111111111111111111111111111111111111111";
const IMPL: Address = "0x2222222222222222222222222222222222222222";
const BEACON: Address = "0x3333333333333333333333333333333333333333";
const HOLDER: Address = "0x4444444444444444444444444444444444444444";
const BLOCK = 77n;
const RECIPIENT = getAddress(`0x${keccak256(stringToHex("figaro:token-report:recipient")).slice(26)}`);

/** Runtime code that pushes each selector as a PUSH4 constant, then stops. */
const codeWith = (...selectors: Hex[]): Hex => `0x${selectors.map((s) => `63${s.slice(2)}50`).join("")}00` as Hex;
const PLAIN_CODE = codeWith(toFunctionSelector("function transfer(address,uint256)"));

const PAUSED = toFunctionSelector("function paused()");
const IMPLEMENTATION = toFunctionSelector("function implementation()");

type RpcError = { code: number; message: string };
const fail = (e: RpcError) => Object.assign(new Error(e.message), e);

/** What the stub chain holds and how it fails. */
interface Stub {
    blockNumber?: Hex | RpcError;
    code?: Record<string, Hex | RpcError>;
    storage?: Record<string, Hex | RpcError>;
    /** eth_call answers by `to` and calldata selector; absent reverts. */
    calls?: Record<string, Hex | RpcError>;
    /** eth_simulateV1: per leg, the recipient's balances before and after,
     *  a step that reverts, or an error for the whole method. */
    simulate?: RpcError | { transferFrom: [bigint, bigint] | "reverts"; transfer: [bigint, bigint] | "reverts" };
    /** eth_simulateV1 with a state override (the holder-call probe), where
     *  `simulate` is served: the transfer step of a leg, given the code the
     *  override sets. Absent: the step goes through and logs nothing. */
    probed?: (leg: "transferFrom" | "transfer", code: Hex) => ProbedStep;
    /** Answers a request with any value, well formed or not; undefined leaves
     *  the request to the rest of the stub. */
    raw?: (method: string, params: unknown[]) => { result: unknown } | undefined;
}

/** A probed transfer step: it goes through with the logs of the accounts
 *  named, it reverts, or the node fails the request. */
type ProbedStep = { logsFrom: Address[] } | "reverts" | RpcError;

function stubClient(stub: Stub) {
    const asked: string[] = [];
    const answer = (v: Hex | RpcError | undefined, fallback: Hex): Hex => {
        if (v === undefined) return fallback;
        if (typeof v === "object") throw fail(v);
        return v;
    };
    const request = async ({ method, params }: { method: string; params?: unknown[] }): Promise<unknown> => {
        asked.push(method);
        const p = params ?? [];
        const scripted = stub.raw?.(method, p);
        if (scripted !== undefined) return scripted.result;
        switch (method) {
            case "eth_blockNumber": return answer(stub.blockNumber, numberToHex(BLOCK));
            case "eth_getCode": {
                expect(p[1]).toBe(numberToHex(BLOCK));
                return answer(stub.code?.[(p[0] as string).toLowerCase()], "0x");
            }
            case "eth_getStorageAt": {
                expect(p[2]).toBe(numberToHex(BLOCK));
                return answer(stub.storage?.[(p[1] as string).toLowerCase()], word(0n));
            }
            case "eth_call": {
                const { to, data } = p[0] as { to: string; data: string };
                const key = `${to.toLowerCase()}:${data.slice(0, 10)}`;
                const v = stub.calls?.[key];
                if (v === undefined) throw fail({ code: 3, message: "execution reverted" });
                return answer(v, "0x");
            }
            case "eth_simulateV1": {
                const sim = stub.simulate;
                if (sim === undefined) throw fail(SIMULATE_UNSERVED);
                if ("code" in sim) throw fail(sim);
                const asked = (p[0] as { blockStateCalls: { stateOverrides?: Record<string, { code: Hex }>; calls: { data: string }[] }[] }).blockStateCalls;
                const overridden = asked[asked.length - 1]!.stateOverrides;
                if (overridden !== undefined) {
                    // The holder-call probe: one call a block, the override in the last.
                    const probedLeg = asked.length === 2 ? "transferFrom" : "transfer";
                    const step = stub.probed?.(probedLeg, Object.values(overridden)[0]!.code) ?? { logsFrom: [] };
                    if (step !== "reverts" && "code" in step) throw fail(step);
                    const last = step === "reverts"
                        ? { status: "0x0", returnData: "0x", gasUsed: "0x1", logs: [], error: { code: 3, message: "Refused" } }
                        : { ...simulatedCall(word(1n)), logs: step.logsFrom.map((address) => ({ address: address.toLowerCase(), topics: [HOLDER_CALL_PROBE_TOPIC], data: "0x" })) };
                    return [...asked.slice(0, -1).map(() => ({ calls: [simulatedCall(word(1n))] })), { calls: [last] }];
                }
                const calls = asked[0]!.calls;
                const leg = calls.length === 4 ? sim.transferFrom : sim.transfer;
                if (leg === "reverts") {
                    const steps = calls.slice(1, -1).map((_, i, all) => i === all.length - 1
                        ? { status: "0x0", returnData: "0x", gasUsed: "0x1", logs: [], error: { code: 3, message: "Blocked" } }
                        : simulatedCall(word(1n)));
                    return [{ calls: [simulatedCall(word(0n)), ...steps, simulatedCall(word(0n))] }];
                }
                return [{ calls: [simulatedCall(word(leg[0])), ...calls.slice(1, -1).map(() => simulatedCall(word(1n))), simulatedCall(word(leg[1]))] }];
            }
            default: throw fail({ code: -32000, message: `unexpected ${method}` });
        }
    };
    const client = createPublicClient({ transport: custom({ request } as never, { retryCount: 0 }) });
    return { client, asked };
}

const probe = { holder: HOLDER, amount: 1_000n };
const EXACT = { transferFrom: [0n, 1_000n] as [bigint, bigint], transfer: [0n, 1_000n] as [bigint, bigint] };
const tokenCode = (code: Hex) => ({ [TOKEN.toLowerCase()]: code });
/** The nine functions the report calls, written out: a table read from the
 *  list itself would shrink with it. */
const VIEW_SIGNATURES = [
    "isBlacklisted(address)", "isBlackListed(address)", "getBlackListStatus(address)", "isBlocklisted(address)",
    "isBlocked(address)", "blocked(address)", "blacklisted(address)", "isFrozen(address)", "frozen(address)",
];
/** The probe code set on a simulated transfer's accounts, or none: every run of
 *  the holder-call probe carries an override, the fee's never does. */
const probedRun = (answer: (blocks: number) => unknown): NonNullable<Stub["raw"]> => (method, p) => {
    const sent = p[0] as { blockStateCalls: { stateOverrides?: unknown }[] };
    return method === "eth_simulateV1" && sent.blockStateCalls.some((b) => b.stateOverrides !== undefined)
        ? { result: answer(sent.blockStateCalls.length) }
        : undefined;
};
const by = (findings: TokenFinding[], property: string) => findings.filter((f) => f.property === property);

describe("readTokenReport — a plain token", () => {
    it("names no property: no upgrade storage key, no paused(), an exact transfer on both legs, no blocklist function", async () => {
        const { client, asked } = stubClient({ code: tokenCode(PLAIN_CODE), simulate: EXACT });
        const report = await readTokenReport(client, TOKEN, probe);
        expect(report).toEqual({ token: TOKEN, block: BLOCK, findings: [], truthBoundary: "composition-derived" });
        expect(asked).toEqual(expect.arrayContaining(["eth_blockNumber", "eth_getCode", "eth_getStorageAt", "eth_call", "eth_simulateV1"]));
    });
});

describe("readTokenReport — upgrade storage keys", () => {
    it("derives each key as its standard defines it", () => {
        const minusOne = (label: string) => numberToHex(BigInt(keccak256(stringToHex(label))) - 1n, { size: 32 });
        expect(UPGRADE_STORAGE_KEYS["eip1967-implementation"]).toBe("0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc");
        expect(UPGRADE_STORAGE_KEYS["eip1967-admin"]).toBe("0xb53127684a568b3173ae13b9f8a6016e243e63b6e8ee1178d6a717850b5d6103");
        expect(UPGRADE_STORAGE_KEYS["eip1967-beacon"]).toBe("0xa3f0ad74e5423aebfd80d3ef4346578335a9a72aeaee59ff6cb3582b35133d50");
        expect(UPGRADE_STORAGE_KEYS["eip1822-proxiable"]).toBe("0xc5f16f0fcc639fa48a6947836d9850f504798523bf8c9a3a87d5876cf622bcf7");
        expect(UPGRADE_STORAGE_KEYS["eip1967-admin"]).toBe(minusOne("eip1967.proxy.admin"));
    });

    it("names each non-zero key as a fact, and searches the implementation it names", async () => {
        const blockSel = toFunctionSelector("function blacklist(address)");
        const { client } = stubClient({
            code: { ...tokenCode(PLAIN_CODE), [IMPL.toLowerCase()]: codeWith(blockSel) },
            storage: {
                [UPGRADE_STORAGE_KEYS["eip1967-implementation"]]: addressWord(IMPL),
                [UPGRADE_STORAGE_KEYS["eip1967-admin"]]: addressWord(HOLDER),
                [UPGRADE_STORAGE_KEYS["eip1822-proxiable"]]: addressWord(IMPL),
            },
            simulate: EXACT,
        });
        const report = await readTokenReport(client, TOKEN, probe);
        expect(by(report.findings, "upgrade").map((f) => f.property === "upgrade" && f.certainty === "fact" && f.standard)).toEqual([
            "eip1967-implementation", "eip1967-admin", "eip1822-proxiable",
        ]);
        expect(by(report.findings, "upgrade")[0]).toMatchObject({ value: addressWord(IMPL), backedBy: expect.stringContaining("eth_getStorageAt") });
        expect(by(report.findings, "blocklist")).toEqual([
            expect.objectContaining({ certainty: "guess", signature: "blacklist(address)", selector: blockSel, foundIn: IMPL }),
        ]);
    });

    it("reads a beacon's implementation through implementation(), and says when the beacon names none", async () => {
        const freezeSel = toFunctionSelector("function freeze(address)");
        const beaconKey = UPGRADE_STORAGE_KEYS["eip1967-beacon"];
        const named = stubClient({
            code: { ...tokenCode(PLAIN_CODE), [IMPL.toLowerCase()]: codeWith(freezeSel) },
            storage: { [beaconKey]: addressWord(BEACON) },
            calls: { [`${BEACON.toLowerCase()}:${IMPLEMENTATION}`]: addressWord(IMPL) },
            simulate: EXACT,
        });
        const report = await readTokenReport(named.client, TOKEN, probe);
        expect(by(report.findings, "upgrade")).toEqual([expect.objectContaining({ certainty: "fact", standard: "eip1967-beacon" })]);
        expect(by(report.findings, "blocklist")).toEqual([expect.objectContaining({ signature: "freeze(address)", foundIn: IMPL })]);

        const silent = stubClient({ code: tokenCode(PLAIN_CODE), storage: { [beaconKey]: addressWord(BEACON) }, simulate: EXACT });
        const unread = await readTokenReport(silent.client, TOKEN, probe);
        expect(by(unread.findings, "blocklist")).toEqual([
            expect.objectContaining({ certainty: "not-determined", readFailed: false, reason: expect.stringContaining(`the beacon ${BEACON}`) }),
        ]);

        const failed = stubClient({
            code: tokenCode(PLAIN_CODE), storage: { [beaconKey]: addressWord(BEACON) }, simulate: EXACT,
            calls: { [`${BEACON.toLowerCase()}:${IMPLEMENTATION}`]: { code: -32603, message: "upstream timeout" } },
        });
        expect(by((await readTokenReport(failed.client, TOKEN, probe)).findings, "blocklist")).toEqual([
            expect.objectContaining({ certainty: "not-determined", readFailed: true, reason: expect.stringMatching(/implementation\(\) on the beacon .*upstream timeout/) }),
        ]);
    });

    it("is not determined, with the key named, when eth_getStorageAt fails", async () => {
        const { client } = stubClient({
            code: tokenCode(PLAIN_CODE),
            storage: { [UPGRADE_STORAGE_KEYS["eip1967-admin"]]: { code: -32603, message: "header not found" } },
            simulate: EXACT,
        });
        const report = await readTokenReport(client, TOKEN, probe);
        expect(by(report.findings, "upgrade")).toEqual([
            expect.objectContaining({ certainty: "not-determined", readFailed: true, reason: expect.stringMatching(/eip1967-admin .*header not found/) }),
        ]);
    });

    it("readStorageWord gives the whole word at the block named, and throws on any answer that is no word", async () => {
        const at = numberToHex(BLOCK);
        const key = UPGRADE_STORAGE_KEYS["eip1967-admin"];
        const reading = (result: unknown) => readStorageWord(stubClient({ raw: (method) => (method === "eth_getStorageAt" ? { result } : undefined) }).client, TOKEN, key, at);
        // The stub refuses a read at any other block than the one named.
        expect(await readStorageWord(stubClient({ storage: { [key]: addressWord(HOLDER) } }).client, TOKEN, key, at)).toBe(addressWord(HOLDER));
        expect(await reading("0x0")).toBe(word(0n));
        expect(await reading("0x1")).toBe(word(1n));
        await expect(reading("0x")).rejects.toThrow("eth_getStorageAt answered 0x");
        await expect(reading(null)).rejects.toThrow("eth_getStorageAt answered null");
    });

    it("is not determined when the implementation's code cannot be read", async () => {
        const { client } = stubClient({
            code: { ...tokenCode(PLAIN_CODE), [IMPL.toLowerCase()]: { code: -32603, message: "missing trie node" } },
            storage: { [UPGRADE_STORAGE_KEYS["eip1967-implementation"]]: addressWord(IMPL) },
            simulate: EXACT,
        });
        const report = await readTokenReport(client, TOKEN, probe);
        expect(by(report.findings, "blocklist")).toEqual([
            expect.objectContaining({ certainty: "not-determined", readFailed: true, reason: expect.stringMatching(/implementation .*missing trie node/) }),
        ]);
    });

    it("searches the implementation the EIP-1822 slot names, with no other slot set", async () => {
        const sel = toFunctionSelector("function freeze(address)");
        const { client } = stubClient({
            code: { ...tokenCode(PLAIN_CODE), [IMPL.toLowerCase()]: codeWith(sel) },
            storage: { [UPGRADE_STORAGE_KEYS["eip1822-proxiable"]]: addressWord(IMPL) },
            simulate: EXACT,
        });
        expect(by((await readTokenReport(client, TOKEN, probe)).findings, "blocklist")).toEqual([
            expect.objectContaining({ signature: "freeze(address)", foundIn: IMPL }),
        ]);
    });

    const implementationKey = UPGRADE_STORAGE_KEYS["eip1967-implementation"];
    it.each<[string, Partial<Stub>]>([
        ["fails", { raw: (method, p) => { if (method === "eth_getStorageAt" && p[1] === implementationKey) throw fail({ code: -32603, message: "header not found" }); return undefined; } }],
        ["is answered null", { raw: (method, p) => (method === "eth_getStorageAt" && p[1] === implementationKey ? { result: null } : undefined) }],
    ])("reads the later slots when the first one %s", async (_name, broken) => {
        const { client } = stubClient({
            code: { ...tokenCode(PLAIN_CODE), [IMPL.toLowerCase()]: codeWith(toFunctionSelector("function freeze(address)")) },
            storage: {
                [UPGRADE_STORAGE_KEYS["eip1967-admin"]]: addressWord(HOLDER),
                [UPGRADE_STORAGE_KEYS["eip1822-proxiable"]]: addressWord(IMPL),
            },
            simulate: EXACT,
            ...broken,
        });
        const { findings } = await readTokenReport(client, TOKEN, probe);
        expect(by(findings, "upgrade")).toEqual([
            expect.objectContaining({ certainty: "not-determined" }),
            expect.objectContaining({ certainty: "fact", standard: "eip1967-admin" }),
            expect.objectContaining({ certainty: "fact", standard: "eip1822-proxiable" }),
        ]);
        expect(by(findings, "blocklist")).toEqual([expect.objectContaining({ signature: "freeze(address)", foundIn: IMPL })]);
    });

    it.each<[string, unknown]>([
        ["an empty string", ""], ["no digits", "0x"], ["null", null], ["33 bytes", `0x${"00".repeat(32)}01`], ["a list", [word(1n)]],
    ])("is not determined for a slot answered with %s", async (_name, result) => {
        const { client } = stubClient({
            code: tokenCode(PLAIN_CODE), simulate: EXACT,
            raw: (method) => (method === "eth_getStorageAt" ? { result } : undefined),
        });
        expect(by((await readTokenReport(client, TOKEN, probe)).findings, "upgrade")).toEqual(Object.keys(UPGRADE_STORAGE_KEYS).map(() =>
            expect.objectContaining({ certainty: "not-determined", reason: expect.stringContaining("eth_getStorageAt answered") })));
    });

    it.each<[string, Hex]>([["no data", "0x"], ["33 bytes", `0x${"00".repeat(32)}01`]])(
        "is not determined when the beacon answers implementation() with %s", async (_name, answered) => {
            const { client } = stubClient({
                code: tokenCode(PLAIN_CODE), simulate: EXACT,
                storage: { [UPGRADE_STORAGE_KEYS["eip1967-beacon"]]: addressWord(BEACON) },
                calls: { [`${BEACON.toLowerCase()}:${IMPLEMENTATION}`]: answered },
            });
            expect(by((await readTokenReport(client, TOKEN, probe)).findings, "blocklist")).toEqual([
                expect.objectContaining({ certainty: "not-determined", reason: expect.stringContaining(`the beacon ${BEACON}`) }),
            ]);
        });
});

describe("readTokenReport — pause", () => {
    const pausedKey = `${TOKEN.toLowerCase()}:${PAUSED}`;

    it("names paused() and its value as a fact when it answers a boolean", async () => {
        for (const [answered, paused] of [[word(1n), true], [word(0n), false]] as const) {
            const { client } = stubClient({ code: tokenCode(PLAIN_CODE), calls: { [pausedKey]: answered }, simulate: EXACT });
            const report = await readTokenReport(client, TOKEN, probe);
            expect(by(report.findings, "pause")).toEqual([
                expect.objectContaining({ certainty: "fact", paused, backedBy: expect.stringContaining("paused()") }),
            ]);
        }
    });

    it("names nothing when paused() reverts or answers other than 0 or 1", async () => {
        for (const answered of [undefined, word(2n), "0x01" as Hex, "0x" as Hex]) {
            const calls = answered === undefined ? {} : { [pausedKey]: answered };
            const { client } = stubClient({ code: tokenCode(PLAIN_CODE), calls, simulate: EXACT });
            expect(by((await readTokenReport(client, TOKEN, probe)).findings, "pause")).toEqual([]);
        }
    });

    it("is not determined when the node fails the call", async () => {
        const { client } = stubClient({ code: tokenCode(PLAIN_CODE), calls: { [pausedKey]: { code: -32603, message: "upstream timeout" } }, simulate: EXACT });
        expect(by((await readTokenReport(client, TOKEN, probe)).findings, "pause")).toEqual([
            expect.objectContaining({ certainty: "not-determined", readFailed: true, reason: expect.stringContaining("upstream timeout") }),
        ]);
    });

    it("is not determined when paused() ends on the INVALID instruction: only a revert says the token has none", async () => {
        for (const said of [{ code: -32000, message: "invalid opcode: INVALID" }, { code: -32003, message: "EVM error: InvalidFEOpcode" }]) {
            const { client } = stubClient({ code: tokenCode(PLAIN_CODE), calls: { [pausedKey]: said }, simulate: EXACT });
            expect(by((await readTokenReport(client, TOKEN, probe)).findings, "pause")).toEqual([
                expect.objectContaining({ certainty: "not-determined", readFailed: false, reason: expect.stringContaining(said.message) }),
            ]);
        }
    });

    it("names nothing when paused() reverts in a node's words under another code than 3, or through a client that is not this package's viem", async () => {
        const worded = stubClient({ code: tokenCode(PLAIN_CODE), calls: { [pausedKey]: { code: -32000, message: "execution reverted" } }, simulate: EXACT });
        expect(by((await readTokenReport(worded.client, TOKEN, probe)).findings, "pause")).toEqual([]);
        // A client whose errors carry no class of viem's: the revert is read by its code.
        const { client } = stubClient({ code: tokenCode(PLAIN_CODE), simulate: EXACT });
        const foreign = {
            request: (args: { method: string; params?: unknown[] }) => args.method === "eth_call"
                ? Promise.reject({ code: 3, message: "execution reverted" })
                : client.request(args as never),
        };
        expect(by((await readTokenReport(foreign as never, TOKEN, probe)).findings, "pause")).toEqual([]);
    });
});

describe("readTokenReport — fee on transfer", () => {
    it("names the leg whose recipient received less than the amount, as a fact", async () => {
        const { client } = stubClient({ code: tokenCode(PLAIN_CODE), simulate: { transferFrom: [0n, 999n], transfer: [5n, 1_005n] } });
        expect(by((await readTokenReport(client, TOKEN, probe)).findings, "fee-on-transfer")).toEqual([
            expect.objectContaining({ certainty: "fact", leg: "transferFrom", amount: 1_000n, received: 999n }),
        ]);
    });

    it("names the transfer leg too when it differs", async () => {
        const { client } = stubClient({ code: tokenCode(PLAIN_CODE), simulate: { transferFrom: [0n, 1_000n], transfer: [0n, 990n] } });
        expect(by((await readTokenReport(client, TOKEN, probe)).findings, "fee-on-transfer")).toEqual([
            expect.objectContaining({ certainty: "fact", leg: "transfer", received: 990n }),
        ]);
    });

    it("names each leg whose recipient received more than the amount", async () => {
        const { client } = stubClient({ code: tokenCode(PLAIN_CODE), simulate: { transferFrom: [0n, 1_001n], transfer: [0n, 1_002n] } });
        expect((await readTokenReport(client, TOKEN, probe)).findings).toEqual([
            expect.objectContaining({ property: "fee-on-transfer", certainty: "fact", leg: "transferFrom", amount: 1_000n, received: 1_001n }),
            expect.objectContaining({ property: "fee-on-transfer", certainty: "fact", leg: "transfer", amount: 1_000n, received: 1_002n }),
        ]);
    });

    it("is not determined, never absent, on a node that does not serve eth_simulateV1", async () => {
        const { client } = stubClient({ code: tokenCode(PLAIN_CODE) });
        expect(by((await readTokenReport(client, TOKEN, probe)).findings, "fee-on-transfer")).toEqual([
            expect.objectContaining({ certainty: "not-determined", reason: expect.stringMatching(/transferFrom leg .*does not serve eth_simulateV1/) }),
            expect.objectContaining({ certainty: "not-determined", reason: expect.stringMatching(/transfer leg .*does not serve eth_simulateV1/) }),
        ]);
    });

    it("is not determined when the node fails the simulation or a step reverts", async () => {
        const erred = stubClient({ code: tokenCode(PLAIN_CODE), simulate: { code: -32603, message: "state unavailable" } });
        expect(by((await readTokenReport(erred.client, TOKEN, probe)).findings, "fee-on-transfer"))
            .toEqual(["transferFrom", "transfer"].map(() => expect.objectContaining({ certainty: "not-determined", readFailed: true })));
        const reverted = stubClient({ code: tokenCode(PLAIN_CODE), simulate: { transferFrom: "reverts", transfer: [0n, 1_000n] } });
        expect(by((await readTokenReport(reverted.client, TOKEN, probe)).findings, "fee-on-transfer")).toEqual([
            expect.objectContaining({ certainty: "not-determined", readFailed: false, reason: expect.stringMatching(/spender's transferFrom reverted in eth_simulateV1: Blocked/) }),
        ]);
    });

    it("is not determined with no probe, or an amount not above zero, and sends no simulation", async () => {
        for (const p of [undefined, { holder: HOLDER, amount: 0n }, { holder: HOLDER, amount: -1n }]) {
            const { client, asked } = stubClient({ code: tokenCode(PLAIN_CODE), simulate: EXACT });
            expect(by((await readTokenReport(client, TOKEN, p)).findings, "fee-on-transfer")).toEqual([
                expect.objectContaining({ certainty: "not-determined" }),
            ]);
            expect(asked).not.toContain("eth_simulateV1");
        }
    });

    it("simulates the Core's pull and its payment: approve then transferFrom, and transfer, at the report's block", async () => {
        const sent: unknown[] = [];
        const { client } = stubClient({ code: tokenCode(PLAIN_CODE), simulate: EXACT });
        const spy = { request: async (args: { method: string; params?: unknown[] }) => {
            const overridden = args.method === "eth_simulateV1"
                && (args.params![0] as { blockStateCalls: { stateOverrides?: unknown }[] }).blockStateCalls.some((b) => b.stateOverrides !== undefined);
            if (args.method === "eth_simulateV1" && !overridden) sent.push(args.params);
            return client.request(args as never);
        } };
        await readTokenReport(spy as never, TOKEN, probe);
        const blocks = sent as [{ blockStateCalls: { calls: { from: string; to: string; data: string }[] }[] }, string][];
        expect(blocks.map(([, b]) => b)).toEqual([numberToHex(BLOCK), numberToHex(BLOCK)]);
        const selectorsOf = (i: number) => blocks[i]![0].blockStateCalls[0]!.calls.map((c) => c.data.slice(0, 10));
        const balanceOf = toFunctionSelector("function balanceOf(address)");
        expect(selectorsOf(0)).toEqual([balanceOf, toFunctionSelector("function approve(address,uint256)"), toFunctionSelector("function transferFrom(address,address,uint256)"), balanceOf]);
        expect(selectorsOf(1)).toEqual([balanceOf, toFunctionSelector("function transfer(address,uint256)"), balanceOf]);
        expect(blocks[0]![0].blockStateCalls[0]!.calls[1]!.from.toLowerCase()).toBe(HOLDER.toLowerCase());
        // The balance compared is the recipient's, asked of the token.
        for (const [{ blockStateCalls }] of blocks) {
            const { calls } = blockStateCalls[0]!;
            for (const read of [calls[0]!, calls[calls.length - 1]!]) {
                expect([read.to, read.data]).toEqual([TOKEN, `${balanceOf}${addressWord(RECIPIENT).slice(2)}`]);
            }
        }
    });
});

describe("readTokenReport — blocklist", () => {
    it("guesses from a selector pushed in the code, labeled as a guess with the selector", async () => {
        const sel = toFunctionSelector("function isBlacklisted(address)");
        const { client } = stubClient({ code: tokenCode(codeWith(sel)), simulate: EXACT });
        expect(by((await readTokenReport(client, TOKEN, probe)).findings, "blocklist")).toEqual([
            { property: "blocklist", certainty: "guess", signature: "isBlacklisted(address)", selector: sel, foundIn: TOKEN, backedBy: expect.stringContaining("not what it does") },
        ]);
    });

    const isBlocked = toFunctionSelector("function isBlocked(address)");
    const pushed = `the selector ${isBlocked} is pushed in the code of ${TOKEN}`;
    const said = (answer: boolean) => `eth_call isBlocked(address) for ${HOLDER} answered ${answer}`;
    // What the code pushes, what the view answers, and what backs the guess.
    it.each<[string, Hex, Hex | undefined, object, string]>([
        ["the code alone", codeWith(isBlocked), undefined, { foundIn: TOKEN }, pushed],
        ["the view alone", PLAIN_CODE, word(0n), { answer: false, answeredFor: HOLDER }, said(false)],
        ["the code and the view", codeWith(isBlocked), word(1n), { foundIn: TOKEN, answer: true, answeredFor: HOLDER }, `${pushed}; ${said(true)}`],
    ])("says what backs a guess from %s, and nothing else", async (_name, code, answered, found, backing) => {
        const calls = answered === undefined ? {} : { [`${TOKEN.toLowerCase()}:${isBlocked}`]: answered };
        const { client } = stubClient({ code: tokenCode(code), calls, simulate: EXACT });
        expect(by((await readTokenReport(client, TOKEN, probe)).findings, "blocklist")).toStrictEqual([{
            property: "blocklist", certainty: "guess", signature: "isBlocked(address)", selector: isBlocked, ...found,
            backedBy: `${backing}, at block ${BLOCK}: a function's name, not what it does`,
        }]);
    });

    it("guesses from a view that answers, for the probe's holder or the zero address", async () => {
        const sel = toFunctionSelector("function isBlocked(address)");
        for (const [p, asked] of [[probe, HOLDER], [undefined, ZERO_ADDRESS]] as const) {
            const { client } = stubClient({ code: tokenCode(PLAIN_CODE), calls: { [`${TOKEN.toLowerCase()}:${sel}`]: word(1n) }, simulate: EXACT });
            expect(by((await readTokenReport(client, TOKEN, p)).findings, "blocklist")).toEqual([
                expect.objectContaining({ certainty: "guess", signature: "isBlocked(address)", answer: true, answeredFor: asked }),
            ]);
        }
    });

    it("is not determined for a view the node fails to call", async () => {
        const sel = toFunctionSelector("function isFrozen(address)");
        const { client } = stubClient({ code: tokenCode(PLAIN_CODE), calls: { [`${TOKEN.toLowerCase()}:${sel}`]: { code: -32005, message: "rate limited" } }, simulate: EXACT });
        expect(by((await readTokenReport(client, TOKEN, probe)).findings, "blocklist")).toEqual([
            expect.objectContaining({ certainty: "not-determined", readFailed: true, reason: expect.stringMatching(/isFrozen\(address\).*rate limited/) }),
        ]);
    });

    it("reads a selector only where it is pushed, never inside another push's data", () => {
        const sel = toFunctionSelector("function blacklist(address)");
        // PUSH5 whose data carries 0x63 then the selector: no PUSH4 of it.
        expect(codePushes(`0x6463${sel.slice(2)}00` as Hex, sel)).toBe(false);
        expect(codePushes(codeWith(sel), sel)).toBe(true);
        // A selector with a leading zero byte is pushed in three bytes.
        expect(codePushes("0x62000af2a100" as Hex, "0x000af2a1")).toBe(false);
        expect(codePushes("0x620af2a100" as Hex, "0x000af2a1")).toBe(true);
        expect(BLOCKLIST_SIGNATURES.filter((s) => s.view).every((s) => /^\w+\(address\)$/.test(s.signature))).toBe(true);
    });

    it("reads a constant of any length, pushed by any PUSH wide enough to hold it", () => {
        const sel = toFunctionSelector("function blacklist(address)");
        const topic = keccak256(stringToHex("Registered(bytes32,bytes32)"));
        // A 32-byte topic is pushed by PUSH32.
        expect(codePushes(`0x60807f${topic.slice(2)}00` as Hex, topic)).toBe(true);
        expect(codePushes(`0x60807f${topic.slice(2, 64)}ff00` as Hex, topic)).toBe(false);
        // A wider push than the constant needs still pushes it: PUSH4 of a
        // three-byte value, PUSH5 and PUSH32 of a selector.
        expect(codePushes("0x63000af2a100" as Hex, "0x000af2a1")).toBe(true);
        expect(codePushes(`0x6400${sel.slice(2)}00` as Hex, sel)).toBe(true);
        expect(codePushes(`0x7f${"00".repeat(28)}${sel.slice(2)}00` as Hex, sel)).toBe(true);
        // The opcode and the bytes inside another push's data, or starting at
        // an odd nibble, are no push of it.
        expect(codePushes(`0x7f7f${topic.slice(2, 62)}6000` as Hex, topic)).toBe(false);
        expect(codePushes(`0x7f${"00".repeat(27)}63${sel.slice(2)}00` as Hex, sel)).toBe(false);
        expect(codePushes(`0x063${sel.slice(2)}0` as Hex, sel)).toBe(false);
        // A push cut short by the end of the code pushes nothing.
        expect(codePushes(`0x63${sel.slice(2, 8)}` as Hex, sel)).toBe(false);
        expect(codePushes("0x" as Hex, sel)).toBe(false);
    });

    it.each(VIEW_SIGNATURES)("guesses from %s answering false alone, asked of the holder as one word", async (signature) => {
        const sel = toFunctionSelector(`function ${signature}`);
        const sent: string[] = [];
        const { client } = stubClient({
            code: tokenCode(PLAIN_CODE), simulate: EXACT,
            calls: { [`${TOKEN.toLowerCase()}:${sel}`]: word(0n) },
            raw: (method, p) => {
                if (method === "eth_call") sent.push((p[0] as { data: string }).data);
                return undefined;
            },
        });
        expect(by((await readTokenReport(client, TOKEN, probe)).findings, "blocklist")).toEqual([
            expect.objectContaining({ certainty: "guess", signature, answer: false, answeredFor: HOLDER }),
        ]);
        expect(sent.filter((data) => data.startsWith(sel))).toEqual([`${sel}${addressWord(HOLDER).slice(2)}`]);
    });

    it("calls the nine views, paused() and the registry, and no function that writes", async () => {
        const sent: string[] = [];
        const { client } = stubClient({
            code: tokenCode(PLAIN_CODE), simulate: EXACT,
            raw: (method, p) => {
                if (method === "eth_call") sent.push((p[0] as { data: string }).data.slice(0, 10));
                return undefined;
            },
        });
        await readTokenReport(client, TOKEN, probe);
        const read = [...VIEW_SIGNATURES, "paused()", "getInterfaceImplementer(address,bytes32)"];
        expect(sent.sort()).toEqual(read.map((signature) => toFunctionSelector(`function ${signature}`)).sort());
    });

    const sel = toFunctionSelector("function blacklist(address)");
    it.each<[string, Hex, Hex, boolean]>([
        // DUP1, PUSH4: how a compiler writes a selector's comparison.
        ["finds a selector pushed after an opcode that pushes nothing", `0x8063${sel.slice(2)}1400`, sel, true],
        ["reads PUSH1's byte as data, not as an opcode", `0x607f63${sel.slice(2)}1400`, sel, true],
        ["finds nothing in a push with no byte left", "0x0063", sel, false],
        ["finds nothing in a push cut short, whatever its bytes spell", "0x630af2a1", "0x000af2a1", false],
    ])("%s", (_name, code, constant, pushed) => {
        expect(codePushes(code, constant)).toBe(pushed);
    });
});

describe("readTokenReport — a call to an account's code", () => {
    const registryKey = `${ERC1820_REGISTRY.toLowerCase()}:${toFunctionSelector("function getInterfaceImplementer(address,bytes32)")}`;
    const holderCall = async (stub: Stub) =>
        by((await readTokenReport(stubClient({ code: tokenCode(PLAIN_CODE), simulate: EXACT, ...stub }).client, TOKEN, probe)).findings, "holder-call");

    it("the probe code logs the marker and stops, and the marker is the label's hash", () => {
        expect(HOLDER_CALL_PROBE_TOPIC).toBe(keccak256(stringToHex("figaro:token-report:holder-call")));
        expect(HOLDER_CALL_PROBE_CODE).toBe(`0x7f${HOLDER_CALL_PROBE_TOPIC.slice(2)}60006000a100`);
        expect(ERC1820_REGISTRY).toBe("0x1820a4B7618BdE71Dce8cdc73aAB6C95905faD24");
    });

    it("names an ERC777Token implementer the ERC-1820 registry holds for the token, as a fact", async () => {
        expect(await holderCall({ calls: { [registryKey]: addressWord(TOKEN) } })).toEqual([
            { property: "holder-call", certainty: "fact", how: "erc777", implementer: TOKEN, backedBy: expect.stringContaining("ERC-1820 registry") },
        ]);
    });

    it("names nothing when the registry holds none, has no code, or reverts", async () => {
        for (const answered of [addressWord(ZERO_ADDRESS), "0x" as Hex, undefined]) {
            expect(await holderCall({ calls: answered === undefined ? {} : { [registryKey]: answered } })).toEqual([]);
        }
    });

    it("is not determined when the node fails the registry call", async () => {
        expect(await holderCall({ calls: { [registryKey]: { code: -32603, message: "upstream timeout" } } })).toEqual([
            expect.objectContaining({ certainty: "not-determined", reason: expect.stringMatching(/ERC-1820 registry could not be called: .*upstream timeout/) }),
        ]);
    });

    it("names the account whose probe code ran in a simulated transfer, as a fact, by leg", async () => {
        const found = await holderCall({ probed: (leg) => ({ logsFrom: leg === "transferFrom" ? [HOLDER, RECIPIENT] : [RECIPIENT] }) });
        expect(found).toEqual([
            expect.objectContaining({ certainty: "fact", how: "code-ran", leg: "transferFrom", party: "sender" }),
            expect.objectContaining({ certainty: "fact", how: "code-ran", leg: "transferFrom", party: "recipient" }),
            expect.objectContaining({ certainty: "fact", how: "code-ran", leg: "transfer", party: "recipient", backedBy: expect.stringContaining("ran the probe code set at the recipient") }),
        ]);
    });

    it("reads a log of another account, or of another topic, as nothing", async () => {
        expect(await holderCall({ probed: () => ({ logsFrom: [TOKEN] }) })).toEqual([]);
    });

    it("names a transfer that reverts with the probe code and goes through with none, as a fact", async () => {
        const found = await holderCall({ probed: (leg, code) => (leg === "transfer" && code !== "0x" ? "reverts" : { logsFrom: [] }) });
        expect(found).toEqual([
            expect.objectContaining({ certainty: "fact", how: "depends-on-code", leg: "transfer", backedBy: expect.stringContaining("went through with no code") }),
        ]);
    });

    it("is not determined when the transfer reverts with and without the probe code", async () => {
        expect(await holderCall({ probed: (leg) => (leg === "transferFrom" ? "reverts" : { logsFrom: [] }) })).toEqual([
            expect.objectContaining({ certainty: "not-determined", reason: expect.stringMatching(/transferFrom leg could not be simulated: the transferFrom reverted in eth_simulateV1: Refused/) }),
        ]);
    });

    it("is not determined, never absent, when the node does not serve the simulation or fails it", async () => {
        expect(await holderCall({ simulate: undefined })).toEqual([
            expect.objectContaining({ certainty: "not-determined", reason: expect.stringMatching(/transferFrom leg .*does not serve eth_simulateV1/) }),
            expect.objectContaining({ certainty: "not-determined", reason: expect.stringMatching(/transfer leg .*does not serve eth_simulateV1/) }),
        ]);
        expect((await holderCall({ probed: () => ({ code: -32602, message: "state overrides not supported" }) })).map((f) => f.certainty))
            .toEqual(["not-determined", "not-determined"]);
    });

    it("is not determined with no probe, or an amount not above zero, and still reads the registry", async () => {
        for (const p of [undefined, { holder: HOLDER, amount: 0n }, { holder: HOLDER, amount: -1n }]) {
            const { client } = stubClient({ code: tokenCode(PLAIN_CODE), simulate: EXACT, calls: { [registryKey]: addressWord(TOKEN) } });
            expect(by((await readTokenReport(client, TOKEN, p)).findings, "holder-call")).toEqual([
                expect.objectContaining({ certainty: "fact", how: "erc777" }),
                expect.objectContaining({ certainty: "not-determined" }),
            ]);
        }
    });

    it("sets the probe code at the holder and the recipient for the pull, at the recipient for the payment, and sends from neither while it stands", async () => {
        const sent: { blockStateCalls: { stateOverrides?: Record<string, { code: Hex }>; calls: { from: string; data: string }[] }[] }[] = [];
        const { client } = stubClient({ code: tokenCode(PLAIN_CODE), simulate: EXACT });
        const spy = { request: async (args: { method: string; params?: unknown[] }) => {
            const asked = args.params?.[0] as (typeof sent)[number];
            if (args.method === "eth_simulateV1" && asked.blockStateCalls.some((b) => b.stateOverrides !== undefined)) sent.push(asked);
            return client.request(args as never);
        } };
        await readTokenReport(spy as never, TOKEN, probe);
        const pull = sent.find((s) => s.blockStateCalls.length === 2)!.blockStateCalls;
        const pay = sent.find((s) => s.blockStateCalls.length === 1)!.blockStateCalls;
        expect(pull[0]!.stateOverrides).toBeUndefined();
        expect(pull[0]!.calls.map((c) => [c.from.toLowerCase(), c.data.slice(0, 10)])).toEqual([[HOLDER.toLowerCase(), toFunctionSelector("function approve(address,uint256)")]]);
        expect(pull[1]!.stateOverrides).toEqual({ [HOLDER]: { code: HOLDER_CALL_PROBE_CODE }, [RECIPIENT]: { code: HOLDER_CALL_PROBE_CODE } });
        expect(pull[1]!.calls[0]!.data.slice(0, 10)).toBe(toFunctionSelector("function transferFrom(address,address,uint256)"));
        expect(Object.keys(pull[1]!.stateOverrides!).map((a) => a.toLowerCase())).not.toContain(pull[1]!.calls[0]!.from.toLowerCase());
        expect(pay[0]!.stateOverrides).toEqual({ [RECIPIENT]: { code: HOLDER_CALL_PROBE_CODE } });
        expect(pay[0]!.calls.map((c) => [c.from.toLowerCase(), c.data.slice(0, 10)])).toEqual([[HOLDER.toLowerCase(), toFunctionSelector("function transfer(address,uint256)")]]);
    });

    const step = (status: unknown, logs?: unknown[]) => ({ status, returnData: word(1n), logs });
    const marker = { address: RECIPIENT, topics: [HOLDER_CALL_PROBE_TOPIC] };
    /** Both legs, each not determined for a reason holding `said`. */
    const bothUndetermined = (said: string) => ["transferFrom", "transfer"].map((leg) => expect.objectContaining({
        certainty: "not-determined", reason: expect.stringMatching(new RegExp(`the ${leg} leg could not be simulated: .*${said}`)),
    }));
    const blocksOf = (n: number, block: unknown) => Array.from({ length: n }, () => block);
    const passed = { calls: [step("0x1", [marker])] };

    it.each<[string, (blocks: number) => unknown]>([
        ["null", () => null],
        ["no block", () => []],
        ["one block more than asked", (n) => blocksOf(n + 1, passed)],
        ["a block with no list of calls", (n) => blocksOf(n, {})],
        ["a block of two calls", (n) => blocksOf(n, { calls: [step("0x1"), step("0x1", [marker])] })],
    ])("is not determined when the probe is answered with %s", async (_name, answer) => {
        expect(await holderCall({ raw: probedRun(answer) })).toEqual(bothUndetermined("shape other than"));
    });

    it.each<[string, unknown]>([["0x0", "0x0"], ["1", 1], ["0x2", "0x2"]])(
        "takes an approve of status %s for reverted, whatever the pull then does", async (_name, status) => {
            const answer = (n: number) => (n === 2 ? [{ calls: [step(status)] }, passed] : [passed]);
            expect((await holderCall({ raw: probedRun(answer) }))[0]).toMatchObject({
                certainty: "not-determined", reason: expect.stringContaining("the holder's approve reverted"),
            });
        });

    it.each<[string, unknown]>([["1", 1], ["true", true], ["0x2", "0x2"]])(
        "takes a transfer of status %s for one that did not go through, with the probe code and without", async (_name, status) => {
            const answer = (n: number) => [...blocksOf(n - 1, { calls: [step("0x1")] }), { calls: [step(status, [])] }];
            expect(await holderCall({ raw: probedRun(answer) })).toEqual(bothUndetermined("reverted in eth_simulateV1"));
        });

    it.each<[string, object, string]>([
        ["the token's words", { error: { code: 3, message: "Blocked" } }, ": Blocked"],
        ["no words when the node gives no error", {}, ""],
        ["no words when the error's message is null", { error: { code: 3, message: null } }, ""],
    ])("gives a step that reverted with %s", async (_name, failed, words) => {
        /** The reasons when the call of block `at` reverts, of a run of `n`. */
        const reasonsWhen = async (at: (n: number) => number) => (await holderCall({
            raw: probedRun((n) => Array.from({ length: n }, (_, i) => ({ calls: [i === at(n) ? { ...step("0x0"), ...failed } : step("0x1")] }))),
        })).map((f) => f.certainty === "not-determined" && f.reason);
        const reverted = (leg: string, what: string) => `the ${leg} leg could not be simulated: ${what} reverted in eth_simulateV1${words}`;
        expect(await reasonsWhen((n) => n - 2)).toEqual([reverted("transferFrom", "the holder's approve")]);
        expect(await reasonsWhen((n) => n - 1)).toEqual(["transferFrom", "transfer"].map((leg) => reverted(leg, `the ${leg}`)));
    });

    it.each<[string, RpcError, string]>([
        ["is not served", { code: -32601, message: "no such method" }, "does not serve eth_simulateV1"],
        ["fails", { code: -32603, message: "state unavailable" }, "eth_simulateV1 failed: .*state unavailable"],
    ])("is not determined when the run with no code %s after a revert", async (_name, error, said) => {
        expect(await holderCall({ probed: (_leg, code) => (code === "0x" ? error : "reverts") })).toEqual(bothUndetermined(said));
    });

    it.each<[string, unknown]>([
        ["null", null],
        ["with no address", { topics: [HOLDER_CALL_PROBE_TOPIC] }],
        ["with a number for an address", { address: 5, topics: [HOLDER_CALL_PROBE_TOPIC] }],
        ["with no list of topics", { address: RECIPIENT }],
        ["of an anonymous event, with no topic", { address: TOKEN, topics: [] }],
        ["with a number for a topic", { address: RECIPIENT, topics: [5] }],
        ["with a null topic", { address: RECIPIENT, topics: [null] }],
        ["of a lower topic at the recipient", { address: RECIPIENT, topics: [word(0n)] }],
        ["of a higher topic at the recipient", { address: RECIPIENT, topics: [`0x${"ff".repeat(32)}`] }],
    ])("reads a log %s as nothing, and reads the marker after it", async (_name, odd) => {
        const found = (logs: unknown[]) => holderCall({
            raw: probedRun((n) => [...blocksOf(n - 1, { calls: [step("0x1")] }), { calls: [step("0x1", logs)] }]),
        });
        expect(await found([odd])).toEqual([]);
        expect(await found([odd, marker])).toEqual(["transferFrom", "transfer"].map((leg) =>
            expect.objectContaining({ how: "code-ran", leg, party: "recipient" })));
    });

    it("reads a step with no logs as one where no account's code ran", async () => {
        expect(await holderCall({ raw: probedRun((n) => blocksOf(n, { calls: [step("0x1")] })) })).toEqual([]);
    });
});

describe("readTokenReport — reads that fail before any property", () => {
    /** Every property once, each not determined for the reason given. */
    const allUndetermined = (reason: RegExp, readFailed = true) => ["upgrade", "pause", "fee-on-transfer", "blocklist", "holder-call"].map((property) =>
        expect.objectContaining({ property, certainty: "not-determined", readFailed, reason: expect.stringMatching(reason) }));

    it("leaves every property not determined when the block number cannot be read", async () => {
        const { client } = stubClient({ blockNumber: { code: -32603, message: "node down" } });
        const report = await readTokenReport(client, TOKEN, probe);
        expect(report.block).toBeNull();
        expect(report.findings).toEqual(allUndetermined(/eth_blockNumber failed: .*node down/));
    });

    it("leaves every property not determined when the code cannot be read, or there is none", async () => {
        const failed = stubClient({ code: tokenCode({ code: -32603, message: "missing trie node" } as never) });
        expect((await readTokenReport(failed.client, TOKEN, probe)).findings).toEqual(allUndetermined(/eth_getCode failed/));
        const empty = stubClient({});
        expect((await readTokenReport(empty.client, TOKEN, probe)).findings).toEqual(allUndetermined(/no code at/, false));
    });

    it.each<[string, unknown]>([["an empty string", ""], ["no digits", "0x"], ["a number", 5], ["a list", ["0x4d"]]])(
        "leaves every property not determined when eth_blockNumber answers %s", async (_name, result) => {
            const { client } = stubClient({
                code: tokenCode(PLAIN_CODE), simulate: EXACT,
                raw: (method) => (method === "eth_blockNumber" ? { result } : undefined),
            });
            const report = await readTokenReport(client, TOKEN, probe);
            expect(report.block).toBeNull();
            expect(report.findings).toEqual(allUndetermined(/eth_blockNumber answered/));
        });

    describe.each<[string, unknown]>([["an empty string", ""], ["half a byte", "0x0"], ["no hex", "zz"], ["null", null], ["a list", ["0x00"]]])(
        "an eth_getCode answered with %s", (_name, result) => {
            const answering = (address: Address): Stub["raw"] => (method, p) =>
                (method === "eth_getCode" && (p[0] as string).toLowerCase() === address.toLowerCase() ? { result } : undefined);

            it("leaves every property not determined, for the token", async () => {
                const { client } = stubClient({ simulate: EXACT, raw: answering(TOKEN) });
                expect((await readTokenReport(client, TOKEN, probe)).findings).toEqual(allUndetermined(/eth_getCode answered/));
            });

            it("leaves the blocklist not determined, for an implementation", async () => {
                const { client } = stubClient({
                    code: tokenCode(PLAIN_CODE), simulate: EXACT, raw: answering(IMPL),
                    storage: { [UPGRADE_STORAGE_KEYS["eip1967-implementation"]]: addressWord(IMPL) },
                });
                expect(by((await readTokenReport(client, TOKEN, probe)).findings, "blocklist")).toEqual([
                    expect.objectContaining({ certainty: "not-determined", reason: expect.stringMatching(/implementation .*eth_getCode answered/) }),
                ]);
            });
        });
});

describe("readTokenReport — a node's malformed answer is not determined, never absent", () => {
    it.each([
        ["null", null], ["an empty string", ""], ["half a byte", "0x0"], ["no hex", "zz"], ["a number", 5],
    ])("to eth_call: %s", async (_name, result) => {
        const { client } = stubClient({
            code: tokenCode(PLAIN_CODE), simulate: EXACT,
            raw: (method) => (method === "eth_call" ? { result } : undefined),
        });
        const { findings } = await readTokenReport(client, TOKEN, probe);
        const notDetermined = (property: string, reason: string) =>
            expect.objectContaining({ property, certainty: "not-determined", reason: expect.stringContaining(reason) });
        const answered = `eth_call answered ${String(result)}`;
        expect(by(findings, "pause")).toEqual([notDetermined("pause", `paused() could not be called: ${answered}`)]);
        expect(by(findings, "blocklist")).toEqual(BLOCKLIST_SIGNATURES.filter((s) => s.view)
            .map((s) => notDetermined("blocklist", `${s.signature} could not be called: ${answered}`)));
        expect(by(findings, "holder-call")).toEqual([notDetermined("holder-call", `ERC-1820 registry could not be called: ${answered}`)]);
    });

    const ran = { calls: [{ status: "0x1", returnData: word(1n), logs: [] }] };
    it.each<[string, (blocks: number) => unknown]>([
        ["a null block", (n) => Array.from({ length: n }, () => null)],
        ["a null call", (n) => Array.from({ length: n }, () => ({ calls: [null] }))],
        ["a null call after the approve", (n) => (n === 2 ? [ran, { calls: [null] }] : [{ calls: [null] }])],
    ])("to eth_simulateV1: %s", async (_name, answer) => {
        const { client } = stubClient({
            code: tokenCode(PLAIN_CODE),
            raw: (method, p) => (method === "eth_simulateV1"
                ? { result: answer((p[0] as { blockStateCalls: unknown[] }).blockStateCalls.length) }
                : undefined),
        });
        const { findings } = await readTokenReport(client, TOKEN, probe);
        for (const property of ["fee-on-transfer", "holder-call"]) {
            expect(by(findings, property)).toEqual(["transferFrom", "transfer"].map((leg) => expect.objectContaining({
                certainty: "not-determined", reason: expect.stringMatching(new RegExp(`the ${leg} leg could not be simulated: .*shape other than`)),
            })));
        }
    });
    // With the probe code the entry is no result; the same step with no code
    // goes through, so reading the entry as a revert would name a fact.
    it.each([["a number", 5], ["a string", "0x1"], ["a list", []]])("to eth_simulateV1 with the probe code: %s for a call is no revert", async (_name, entry) => {
        const { client } = stubClient({
            code: tokenCode(PLAIN_CODE), simulate: EXACT,
            raw: (method, p) => (JSON.stringify(p[0] ?? null).includes(HOLDER_CALL_PROBE_CODE)
                ? probedRun((n) => Array.from({ length: n }, () => ({ calls: [entry] })))(method, p)
                : undefined),
        });
        expect(by((await readTokenReport(client, TOKEN, probe)).findings, "holder-call")).toEqual(["transferFrom", "transfer"].map((leg) =>
            expect.objectContaining({ certainty: "not-determined", reason: expect.stringContaining(`the ${leg} leg could not be simulated: eth_simulateV1 answered with a shape`) })));
    });
});

describe("readTokenReport — a transfer that returns false is a refused one, as it is for the Core's SafeERC20", () => {
    const succeeded = (returnData: unknown, logs: unknown[] = []) => ({ status: "0x1", returnData, logs });
    /** Every balance read rises by the exact amount and every transfer step
     *  returns `returned(code)`, where `code` is the override's, if there is one. */
    const answering = (returned: (code: Hex | undefined) => unknown, logs: unknown[] = []) => stubClient({
        code: tokenCode(PLAIN_CODE),
        raw: (method, p) => {
            if (method !== "eth_simulateV1") return undefined;
            const { blockStateCalls } = p[0] as { blockStateCalls: { stateOverrides?: Record<string, { code: Hex }>; calls: { data: Hex }[] }[] };
            let balance = 0n;
            return { result: blockStateCalls.map(({ stateOverrides, calls }) => ({
                calls: calls.map(({ data }) => {
                    if (data.startsWith(toFunctionSelector("function balanceOf(address)"))) {
                        const read = succeeded(word(balance));
                        balance += probe.amount;
                        return read;
                    }
                    if (data.startsWith(toFunctionSelector("function approve(address,uint256)"))) return succeeded(word(1n));
                    return succeeded(returned(stateOverrides && Object.values(stateOverrides)[0]!.code), logs);
                }),
            })) };
        },
    }).client;
    const read = async (client: ReturnType<typeof answering>) => (await readTokenReport(client, TOKEN, probe)).findings;
    const onBothLegs = (finding: (leg: string) => object) => ["transferFrom", "transfer"].map((leg) => expect.objectContaining(finding(leg)));

    it.each<[string, Hex, RegExp]>([
        ["false", word(0n), /returned false in eth_simulateV1/],
        ["false, then more bytes", `${word(0n)}${"01".repeat(32)}`, /returned false in eth_simulateV1/],
        ["a word that is no boolean", word(2n), /no boolean/],
        ["less than a word", "0x01", /no boolean/],
    ])("leaves both transfer properties not determined when every transfer returns %s", async (_name, returned, said) => {
        const findings = await read(answering(() => returned));
        for (const property of ["fee-on-transfer", "holder-call"]) {
            expect(by(findings, property)).toEqual(onBothLegs((leg) => ({
                certainty: "not-determined", reason: expect.stringMatching(new RegExp(`the ${leg} leg could not be simulated: .*${said.source}`)),
            })));
        }
    });

    it("names a transfer that returns false only with code at the accounts, as a fact", async () => {
        const findings = await read(answering((code) => word(code === HOLDER_CALL_PROBE_CODE ? 0n : 1n)));
        expect(findings).toEqual(onBothLegs((leg) => ({
            property: "holder-call", certainty: "fact", how: "depends-on-code", leg,
            backedBy: expect.stringMatching(/went through with no code .*, and returned false in eth_simulateV1/),
        })));
    });

    it("keeps the fact that an account's code ran when the transfer then returns false", async () => {
        const marker = { address: RECIPIENT, topics: [HOLDER_CALL_PROBE_TOPIC] };
        const findings = await read(answering((code) => word(code === HOLDER_CALL_PROBE_CODE ? 0n : 1n), [marker]));
        expect(findings.map((f) => f.property === "holder-call" && f.certainty === "fact" && f.how))
            .toEqual(["code-ran", "depends-on-code", "code-ran", "depends-on-code"]);
    });

    it.each<[string, Hex]>([["nothing at all", "0x"], ["true", word(1n)], ["true, then more bytes", `${word(1n)}${word(0n).slice(2)}`]])(
        "finds nothing when every transfer returns %s", async (_name, returned) => {
            expect(await read(answering(() => returned))).toEqual([]);
        });

    it("is not determined, never a fact, when the node gives no return data with the probe code", async () => {
        expect(await read(answering((code) => (code === HOLDER_CALL_PROBE_CODE ? undefined : word(1n))))).toEqual(onBothLegs(() => ({
            property: "holder-call", certainty: "not-determined", reason: expect.stringContaining("no return data"),
        })));
    });
});

describe("readTokenReport — an implementation with no code to search", () => {
    it.each<[string, Partial<Stub>]>([
        ["the implementation slot", { storage: { [UPGRADE_STORAGE_KEYS["eip1967-implementation"]]: addressWord(IMPL) } }],
        ["a beacon", {
            storage: { [UPGRADE_STORAGE_KEYS["eip1967-beacon"]]: addressWord(BEACON) },
            calls: { [`${BEACON.toLowerCase()}:${IMPLEMENTATION}`]: addressWord(IMPL) },
        }],
    ])("leaves the blocklist not determined when %s names it", async (_name, named) => {
        const { client } = stubClient({ code: tokenCode(PLAIN_CODE), simulate: EXACT, ...named });
        expect(by((await readTokenReport(client, TOKEN, probe)).findings, "blocklist")).toEqual([
            expect.objectContaining({ certainty: "not-determined", reason: expect.stringContaining(`${IMPL}, which has no code`) }),
        ]);
    });
});
