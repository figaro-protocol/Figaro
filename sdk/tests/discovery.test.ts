import { describe, it, expect } from "vitest";
import { keccak256, toBytes, encodeAbiParameters, pad, type Log } from "viem";
import {
    DiscoveryGraph,
    reconstructDiscovery,
    computeClauseKey,
    parseClauseRegistryLogs,
    parseMembersRegistryLogs,
    parseProcessDesignRegistryLogs,
    parseAgreementRegistryLogs,
    fetchDiscoveryEvents,
    type DiscoveryEvents,
} from "../src/discovery.js";
import { CLAUSE_KIND, AGREEMENT_KIND, PROCESS_DESIGN_KIND } from "../src/abis.js";
import type { Address, FigaroAddresses, Hex } from "../src/types.js";
import { canonicalize } from "../src/agreement.js";
import { logClient, noDiscoveryEvents } from "./coreLogs.js";
import { CORE } from "./parties.js";

const MEMBER_A = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" as Address;
const MEMBER_B = "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" as Address;
const PROCESS_DESIGN_REGISTERED_BY = "0xcccccccccccccccccccccccccccccccccccccccc" as Address;
const CLAUSE_REGISTERED_BY = "0xdddddddddddddddddddddddddddddddddddddddd" as Address;
const TX = "0x00000000000000000000000000000000000000000000000000000000000000f1" as Hex;
const COMP_1 = "0x0000000000000000000000000000000000000000000000000000000000000011" as Hex;
const COMP_2 = "0x0000000000000000000000000000000000000000000000000000000000000012" as Hex;
const KEY_1 = "0x00000000000000000000000000000000000000000000000000000000000000a1" as Hex;
const KEY_2 = "0x00000000000000000000000000000000000000000000000000000000000000a2" as Hex;
describe("computeClauseKey", () => {
    it("is keccak256 of the canonical bytes of the spec without block (key order does not matter)", () => {
        const spec = { clauseId: "clause-a", version: 1, fields: { b: 1, a: 2 } };
        expect(computeClauseKey(spec)).toBe(keccak256(toBytes(canonicalize(spec))));
        expect(computeClauseKey({ fields: { a: 2, b: 1 }, version: 1, clauseId: "clause-a" })).toBe(computeClauseKey(spec));
    });

    it("two specs with the same name and version but different bytes are two keys", () => {
        expect(computeClauseKey({ clauseId: "clause-a", version: 1, x: 1 }))
            .not.toBe(computeClauseKey({ clauseId: "clause-a", version: 1, x: 2 }));
    });
});

describe("DiscoveryGraph — clauses", () => {
    it("surfaces a registered clause under its key", () => {
        const g = reconstructDiscovery(noDiscoveryEvents({
            clauseRegistered: [{
                clauseKey: KEY_1, contentURI: "ipfs://spec", registeredBy: CLAUSE_REGISTERED_BY,
                blockNumber: 1, logIndex: 0, transactionHash: null,
            }],
        }));
        const clauses = g.getClauses();
        expect(clauses).toEqual([{ clauseKey: KEY_1, contentURI: "ipfs://spec", registeredBy: CLAUSE_REGISTERED_BY, stakeWithdrawn: false }]);
        expect(g.getClause(KEY_1)?.contentURI).toBe("ipfs://spec");
    });

    it("de-surfaces a clause once its deposit is withdrawn (the withdrawal carries the same key)", () => {
        const g = reconstructDiscovery(noDiscoveryEvents({
            clauseRegistered: [{
                clauseKey: KEY_1, contentURI: "ipfs://ghg", registeredBy: CLAUSE_REGISTERED_BY,
                blockNumber: 1, logIndex: 0, transactionHash: null,
            }],
            clauseWithdrawn: [{ clauseKey: KEY_1, registeredBy: CLAUSE_REGISTERED_BY, blockNumber: 5, logIndex: 0 }],
        }));
        expect(g.getClauses()).toHaveLength(0);
        expect(g.getClause(KEY_1)).toBeUndefined();
    });

    it("two keys are two live clauses", () => {
        const g = reconstructDiscovery(noDiscoveryEvents({
            clauseRegistered: [
                { clauseKey: KEY_1, contentURI: "ipfs://v1", registeredBy: CLAUSE_REGISTERED_BY, blockNumber: 1, logIndex: 0, transactionHash: null },
                { clauseKey: KEY_2, contentURI: "ipfs://v2", registeredBy: CLAUSE_REGISTERED_BY, blockNumber: 2, logIndex: 0, transactionHash: null },
            ],
        }));
        expect(g.getClauses()).toHaveLength(2);
    });
});

describe("DiscoveryGraph — process designs", () => {
    it("surfaces registered process designs and de-surfaces on withdraw", () => {
        const g = reconstructDiscovery(noDiscoveryEvents({
            processDesignRegistered: [
                { processDesignHash: COMP_1, registeredBy: PROCESS_DESIGN_REGISTERED_BY, contentURI: "ipfs://a1", blockNumber: 1, logIndex: 0, transactionHash: TX },
                { processDesignHash: COMP_2, registeredBy: PROCESS_DESIGN_REGISTERED_BY, contentURI: "ipfs://a2", blockNumber: 1, logIndex: 1, transactionHash: TX },
            ],
            processDesignWithdrawn: [{ processDesignHash: COMP_1, registeredBy: PROCESS_DESIGN_REGISTERED_BY, blockNumber: 9, logIndex: 0 }],
        }));
        const live = g.getProcessDesigns();
        expect(live).toHaveLength(1);
        expect(live[0].processDesignHash).toBe(COMP_2);
        expect(g.getProcessDesign(COMP_1)).toBeUndefined();
        expect(g.getProcessDesign(COMP_2)?.contentURI).toBe("ipfs://a2");
    });
});

describe("DiscoveryGraph — registered agreements", () => {
    const AGR_1 = ("0x" + "e1".repeat(32)) as Hex;
    const AGR_2 = ("0x" + "e2".repeat(32)) as Hex;

    it("surfaces live agreements, de-surfaces on withdraw, and keeps the binding readable whatever the stake", () => {
        const g = reconstructDiscovery(noDiscoveryEvents({
            agreementRegistered: [
                { agreementHash: AGR_1, registeredBy: PROCESS_DESIGN_REGISTERED_BY, contentURI: "ipfs://g1", blockNumber: 3, logIndex: 0, transactionHash: null },
                { agreementHash: AGR_2, registeredBy: PROCESS_DESIGN_REGISTERED_BY, contentURI: "ipfs://g2", blockNumber: 4, logIndex: 1, transactionHash: null },
            ],
            agreementWithdrawn: [{ agreementHash: AGR_1, registeredBy: PROCESS_DESIGN_REGISTERED_BY, blockNumber: 9, logIndex: 0 }],
        }));
        expect(g.getAgreements()).toEqual([{
            agreementHash: AGR_2, contentURI: "ipfs://g2", registeredBy: PROCESS_DESIGN_REGISTERED_BY, registeredAt: 4, stakeWithdrawn: false,
        }]);
        expect(g.getAgreement(AGR_1)).toBeUndefined();
        expect(g.getAgreement(AGR_2.toUpperCase().replace("0X", "0x") as Hex)?.contentURI).toBe("ipfs://g2");
        // A withdrawn agreement's binding stays readable for hydration.
        expect(g.getAgreementBinding(AGR_1)).toMatchObject({ contentURI: "ipfs://g1", stakeWithdrawn: true });
        expect(g.getAgreementBinding(("0x" + "e3".repeat(32)) as Hex)).toBeUndefined();
    });

    it("first-seen wins for a key", () => {
        const g = reconstructDiscovery(noDiscoveryEvents({
            agreementRegistered: [
                { agreementHash: AGR_1, registeredBy: PROCESS_DESIGN_REGISTERED_BY, contentURI: "ipfs://first", blockNumber: 1, logIndex: 0, transactionHash: null },
                { agreementHash: AGR_1, registeredBy: MEMBER_A, contentURI: "ipfs://second", blockNumber: 2, logIndex: 0, transactionHash: null },
            ],
        }));
        expect(g.getAgreements().map((a) => a.contentURI)).toEqual(["ipfs://first"]);
    });
});

describe("DiscoveryGraph — members (order-dependent liveness)", () => {
    it("current metadataURI is the most-recent register/update", () => {
        const g = reconstructDiscovery(noDiscoveryEvents({
            memberRegistered: [
                { member: MEMBER_A, metadataURI: "ipfs://old", updated: false, blockNumber: 1, logIndex: 0, transactionHash: TX },
                { member: MEMBER_A, metadataURI: "ipfs://new", updated: true, blockNumber: 3, logIndex: 0, transactionHash: TX },
            ],
        }));
        expect(g.getMember(MEMBER_A)?.metadataURI).toBe("ipfs://new");
    });

    it("requesting withdrawal de-surfaces the member", () => {
        const g = reconstructDiscovery(noDiscoveryEvents({
            memberRegistered: [{ member: MEMBER_A, metadataURI: "ipfs://x", updated: false, blockNumber: 1, logIndex: 0, transactionHash: TX }],
            memberWithdrawn: [{ member: MEMBER_A, blockNumber: 4, logIndex: 0 }],
        }));
        expect(g.getMembers()).toHaveLength(0);
        expect(g.getMember(MEMBER_A)).toBeUndefined();
    });

    it("re-registration after leaving re-surfaces the member (latest event wins, not raw counts)", () => {
        const g = reconstructDiscovery(noDiscoveryEvents({
            memberRegistered: [
                { member: MEMBER_A, metadataURI: "ipfs://first", updated: false, blockNumber: 1, logIndex: 0, transactionHash: TX },
                { member: MEMBER_A, metadataURI: "ipfs://second", updated: false, blockNumber: 7, logIndex: 0, transactionHash: TX },
            ],
            memberWithdrawn: [{ member: MEMBER_A, blockNumber: 4, logIndex: 0 }],
        }));
        const live = g.getMembers();
        expect(live).toHaveLength(1);
        expect(g.getMember(MEMBER_A)?.metadataURI).toBe("ipfs://second");
    });

    it("orders a within-block withdrawal request AFTER a same-block registration by logIndex", () => {
        const g = reconstructDiscovery(noDiscoveryEvents({
            memberRegistered: [{ member: MEMBER_B, metadataURI: "ipfs://y", updated: false, blockNumber: 2, logIndex: 0, transactionHash: TX }],
            memberWithdrawn: [{ member: MEMBER_B, blockNumber: 2, logIndex: 1 }],
        }));
        expect(g.getMember(MEMBER_B)).toBeUndefined();
    });

    it("is idempotent under re-applied overlapping batches", () => {
        const g = new DiscoveryGraph();
        const batch = noDiscoveryEvents({
            memberRegistered: [{ member: MEMBER_A, metadataURI: "ipfs://z", updated: false, blockNumber: 1, logIndex: 0, transactionHash: TX }],
        });
        g.applyEvents(batch);
        g.applyEvents(batch);
        expect(g.getMembers()).toHaveLength(1);
        expect(g.getMember(MEMBER_A)?.metadataURI).toBe("ipfs://z");
    });
});

describe("registry log parsers (decode round-trip — no chain)", () => {
    // Hand-build the exact { data, topics } shape a node returns, then parse it
    // back — proves the ABI decode + field mapping (the silent
    // a.clauseId/a.processDesignHash trap). topic0 = keccak(canonical signature);
    // indexed params are the remaining topics; non-indexed params are the data.
    const addrTopic = (a: Address): Hex => pad(a.toLowerCase() as Hex, { size: 32 });
    function mkLog(
        sig: string,
        indexed: Hex[],
        dataTypes: { type: string }[],
        dataValues: unknown[],
        blockNumber: bigint,
        logIndex: number,
    ): Log {
        const topics = [keccak256(toBytes(sig)), ...indexed] as [Hex, ...Hex[]];
        const data = dataTypes.length ? encodeAbiParameters(dataTypes, dataValues) : ("0x" as Hex);
        return { data, topics, blockNumber, logIndex, address: MEMBER_A, transactionHash: "0x" as Hex,
            transactionIndex: 0, blockHash: "0x" as Hex, removed: false } as unknown as Log;
    }

    /** The list of keys' `Registered` for `key` of `kind`, at `uri`. */
    const registeredLog = (kind: Hex, key: Hex, by: Address, uri: string, blockNumber: bigint, logIndex: number): Log =>
        mkLog("Registered(bytes32,bytes32,address,string)", [kind, key, addrTopic(by)], [{ type: "string" }], [uri], blockNumber, logIndex);
    /** The list of keys' `WithdrawalRequested` for `key` of `kind`. */
    const withdrawnLog = (kind: Hex, key: Hex, by: Address, blockNumber: bigint, logIndex = 0): Log =>
        mkLog("WithdrawalRequested(bytes32,bytes32,address,uint256,uint256)", [kind, key, addrTopic(by)], [{ type: "uint256" }, { type: "uint256" }], [10n, 99n], blockNumber, logIndex);

    it("parses the list of keys' Registered + WithdrawalRequested under the clause key", () => {
        const reg = registeredLog(CLAUSE_KIND, KEY_1, CLAUSE_REGISTERED_BY, "ipfs://c", 1n, 0);
        const wd = withdrawnLog(CLAUSE_KIND, KEY_1, CLAUSE_REGISTERED_BY, 2n);
        const parsed = parseClauseRegistryLogs([reg, wd]);
        expect(parsed.registered[0].clauseKey).toBe(KEY_1);
        expect(parsed.registered[0].contentURI).toBe("ipfs://c");
        expect(parsed.registered[0].registeredBy.toLowerCase()).toBe(CLAUSE_REGISTERED_BY);
        expect(parsed.withdrawn[0].clauseKey).toBe(KEY_1);
    });

    it("takes a key as withdrawn at the request, and reads nothing from the later payment of its stake", () => {
        // `DepositWithdrawn` is the payment and lands a whole wait after the
        // entry left the list. A reader that folded it would list a withdrawn
        // entry as live for that whole wait.
        const paid = mkLog("DepositWithdrawn(bytes32,bytes32,address,address,uint256)", [CLAUSE_KIND, KEY_1, addrTopic(CLAUSE_REGISTERED_BY)],
            [{ type: "address" }, { type: "uint256" }], [CLAUSE_REGISTERED_BY, 10n], 9n, 0);
        expect(parseClauseRegistryLogs([paid]).withdrawn).toHaveLength(0);
        const asked = withdrawnLog(CLAUSE_KIND, KEY_1, CLAUSE_REGISTERED_BY, 2n);
        expect(parseClauseRegistryLogs([asked, paid]).withdrawn.map((w) => w.blockNumber)).toEqual([2]);
    });

    it("parses MemberRegistered, MemberProfileUpdated, and MemberWithdrawalRequested", () => {
        const reg = mkLog("MemberRegistered(address,string)", [addrTopic(MEMBER_A)],
            [{ type: "string" }], ["ipfs://s"], 1n, 0);
        const upd = mkLog("MemberProfileUpdated(address,string)", [addrTopic(MEMBER_A)],
            [{ type: "string" }], ["ipfs://s2"], 2n, 0);
        const req = mkLog("MemberWithdrawalRequested(address,uint256,uint256)", [addrTopic(MEMBER_A)],
            [{ type: "uint256" }, { type: "uint256" }], [10n, 99n], 3n, 0);
        const parsed = parseMembersRegistryLogs([reg, upd, req]);
        expect(parsed.registered.map((r) => r.updated)).toEqual([false, true]);
        expect(parsed.registered[1].metadataURI).toBe("ipfs://s2");
        expect(parsed.withdrawn[0].member.toLowerCase()).toBe(MEMBER_A.toLowerCase());
    });

    it("de-surfaces on the REQUEST, not on the later ETH release", () => {
        // MemberWithdrawn is the custody event and can land a whole cooldown after
        // the member left. Folding it as the de-surfacing signal would keep a
        // departed member in the live set for that entire window.
        const claim = mkLog("MemberWithdrawn(address,address,uint256)", [addrTopic(MEMBER_A)],
            [{ type: "address" }, { type: "uint256" }], [MEMBER_A, 10n], 9n, 0);
        expect(parseMembersRegistryLogs([claim]).withdrawn).toHaveLength(0);
    });

    it("parses the list of keys' Registered + WithdrawalRequested keyed by processDesignHash", () => {
        const reg = registeredLog(PROCESS_DESIGN_KIND, COMP_1, PROCESS_DESIGN_REGISTERED_BY, "ipfs://a", 1n, 0);
        const wd = withdrawnLog(PROCESS_DESIGN_KIND, COMP_1, PROCESS_DESIGN_REGISTERED_BY, 2n);
        const parsed = parseProcessDesignRegistryLogs([reg, wd]);
        expect(parsed.registered[0].processDesignHash).toBe(COMP_1);
        expect(parsed.registered[0].contentURI).toBe("ipfs://a");
        expect(parsed.withdrawn[0].processDesignHash).toBe(COMP_1);
    });

    it("parses the list of keys' Registered + WithdrawalRequested keyed by agreementHash", () => {
        const AGR = ("0x" + "e1".repeat(32)) as Hex;
        const reg = registeredLog(AGREEMENT_KIND, AGR, PROCESS_DESIGN_REGISTERED_BY, "ipfs://g", 5n, 2);
        const wd = withdrawnLog(AGREEMENT_KIND, AGR, PROCESS_DESIGN_REGISTERED_BY, 6n);
        const parsed = parseAgreementRegistryLogs([reg, wd]);
        expect(parsed.registered[0]).toMatchObject({ agreementHash: AGR, contentURI: "ipfs://g", blockNumber: 5, logIndex: 2 });
        expect(parsed.registered[0].registeredBy.toLowerCase()).toBe(PROCESS_DESIGN_REGISTERED_BY);
        expect(parsed.withdrawn[0].agreementHash).toBe(AGR);
        // A member's registration is not a key registration: the members
        // registry is a contract of its own.
        const member = mkLog("MemberRegistered(address,string)", [addrTopic(MEMBER_A)],
            [{ type: "string" }], ["ipfs://s"], 1n, 0);
        expect(parseAgreementRegistryLogs([member]).registered).toHaveLength(0);
        // One stream, split by kind: an agreement's registration is no clause's
        // and no process design's, and a kind no tool names is none of the three.
        expect(parseClauseRegistryLogs([reg]).registered).toHaveLength(0);
        expect(parseProcessDesignRegistryLogs([reg]).registered).toHaveLength(0);
        const strangers = registeredLog(keccak256(toBytes("a stranger's kind")), AGR, PROCESS_DESIGN_REGISTERED_BY, "ipfs://s", 7n, 0);
        expect(parseAgreementRegistryLogs([strangers]).registered).toHaveLength(0);
    });

    it("end-to-end: decoded logs fold to the correct live view", () => {
        const regLog = registeredLog(PROCESS_DESIGN_KIND, COMP_2, PROCESS_DESIGN_REGISTERED_BY, "ipfs://live", 1n, 0);
        const { registered, withdrawn } = parseProcessDesignRegistryLogs([regLog]);
        const g = reconstructDiscovery(noDiscoveryEvents({
            processDesignRegistered: registered, processDesignWithdrawn: withdrawn,
        }));
        expect(g.getProcessDesigns()).toHaveLength(1);
        expect(g.getProcessDesign(COMP_2)?.contentURI).toBe("ipfs://live");
    });

    it("the edges of each check: a registration is no withdrawal and a withdrawal no registration, in either registry", () => {
        const reg = registeredLog(CLAUSE_KIND, KEY_1, CLAUSE_REGISTERED_BY, "ipfs://c", 1n, 0);
        const wd = withdrawnLog(CLAUSE_KIND, KEY_1, CLAUSE_REGISTERED_BY, 2n, 3);
        const keys = parseClauseRegistryLogs([wd, reg]);
        expect(keys.registered.map((r) => [r.blockNumber, r.logIndex, r.contentURI])).toEqual([[1, 0, "ipfs://c"]]);
        expect(keys.withdrawn.map((w) => [w.blockNumber, w.logIndex])).toEqual([[2, 3]]);

        const joined = mkLog("MemberRegistered(address,string)", [addrTopic(MEMBER_A)], [{ type: "string" }], ["ipfs://s"], 1n, 0);
        const updated = mkLog("MemberProfileUpdated(address,string)", [addrTopic(MEMBER_A)], [{ type: "string" }], ["ipfs://s2"], 2n, 0);
        const asked = mkLog("MemberWithdrawalRequested(address,uint256,uint256)", [addrTopic(MEMBER_A)],
            [{ type: "uint256" }, { type: "uint256" }], [10n, 99n], 3n, 4);
        const claimed = mkLog("MemberWithdrawn(address,address,uint256)", [addrTopic(MEMBER_A)], [{ type: "address" }, { type: "uint256" }], [MEMBER_A, 10n], 9n, 0);
        const members = parseMembersRegistryLogs([claimed, asked, updated, joined]);
        expect(members.registered.map((r) => [r.blockNumber, r.updated, r.metadataURI])).toEqual([[2, true, "ipfs://s2"], [1, false, "ipfs://s"]]);
        expect(members.withdrawn.map((w) => [w.blockNumber, w.logIndex])).toEqual([[3, 4]]);
    });
});

describe("computeClauseKey and DiscoveryGraph — the edges of each check", () => {
    it("a spec that is no plain object is hashed as it is", () => {
        for (const value of [5, "text", true, null, [1, { block: 2 }], []]) {
            expect(computeClauseKey(value), JSON.stringify(value)).toBe(keccak256(toBytes(canonicalize(value))));
        }
    });

    it("the first registration of a clause or a process design stands, and a later one of the same key changes nothing", () => {
        const g = new DiscoveryGraph();
        g.applyEvents(noDiscoveryEvents({
            clauseRegistered: [
                { clauseKey: KEY_1, contentURI: "ipfs://first", registeredBy: CLAUSE_REGISTERED_BY, blockNumber: 1, logIndex: 0, transactionHash: null },
                { clauseKey: KEY_1, contentURI: "ipfs://second", registeredBy: MEMBER_A, blockNumber: 2, logIndex: 0, transactionHash: null },
            ],
            processDesignRegistered: [
                { processDesignHash: COMP_1, registeredBy: PROCESS_DESIGN_REGISTERED_BY, contentURI: "ipfs://first", blockNumber: 1, logIndex: 0, transactionHash: null },
                { processDesignHash: COMP_1, registeredBy: MEMBER_A, contentURI: "ipfs://second", blockNumber: 2, logIndex: 0, transactionHash: null },
            ] as DiscoveryEvents["processDesignRegistered"],
        }));
        expect(g.getClauses()).toEqual([{ clauseKey: KEY_1, contentURI: "ipfs://first", registeredBy: CLAUSE_REGISTERED_BY, stakeWithdrawn: false }]);
        expect(g.getProcessDesigns()).toEqual([{ processDesignHash: COMP_1, registeredBy: PROCESS_DESIGN_REGISTERED_BY, contentURI: "ipfs://first" }]);
    });

    it("a withdrawal of a key never registered changes nothing and throws nothing", () => {
        const g = new DiscoveryGraph();
        g.applyEvents(noDiscoveryEvents({
            clauseWithdrawn: [{ clauseKey: KEY_2, registeredBy: CLAUSE_REGISTERED_BY, blockNumber: 3, logIndex: 0 }],
            processDesignWithdrawn: [{ processDesignHash: COMP_2, registeredBy: PROCESS_DESIGN_REGISTERED_BY, blockNumber: 3, logIndex: 0 }],
            agreementWithdrawn: [{ agreementHash: KEY_2, registeredBy: CLAUSE_REGISTERED_BY, blockNumber: 3, logIndex: 0 }],
        } as Partial<DiscoveryEvents>));
        expect(g.getClauses()).toEqual([]);
        expect(g.getProcessDesigns()).toEqual([]);
        expect(g.getAgreements()).toEqual([]);
    });

    it("an older batch applied after a newer one changes no member, in an earlier block or earlier in the same block", () => {
        const joined = (blockNumber: number, logIndex: number) =>
            noDiscoveryEvents({ memberRegistered: [{ member: MEMBER_A, metadataURI: "ipfs://now", updated: false, blockNumber, logIndex, transactionHash: TX }] });
        for (const [at, stale] of [[[20, 5], [10, 9]], [[20, 5], [20, 3]], [[20, 5], [10, 1]]] as const) {
            const g = new DiscoveryGraph();
            g.applyEvents(joined(at[0], at[1]));
            g.applyEvents(noDiscoveryEvents({ memberWithdrawn: [{ member: MEMBER_A, blockNumber: stale[0], logIndex: stale[1] }] }));
            expect(g.getMember(MEMBER_A), String(stale)).toEqual({ member: MEMBER_A, metadataURI: "ipfs://now" });
        }
    });

    it("a stale event of one member does not stop the events of another in the same batch", () => {
        const g = new DiscoveryGraph();
        g.applyEvents(noDiscoveryEvents({ memberRegistered: [{ member: MEMBER_A, metadataURI: "ipfs://a", updated: false, blockNumber: 20, logIndex: 0, transactionHash: TX }] }));
        g.applyEvents(noDiscoveryEvents({
            memberWithdrawn: [{ member: MEMBER_A, blockNumber: 10, logIndex: 0 }],
            memberRegistered: [{ member: MEMBER_B, metadataURI: "ipfs://b", updated: false, blockNumber: 15, logIndex: 0, transactionHash: TX }],
        }));
        expect(g.getMembers()).toEqual([{ member: MEMBER_A, metadataURI: "ipfs://a" }, { member: MEMBER_B, metadataURI: "ipfs://b" }]);
    });
});

describe("DiscoveryGraph — empty", () => {
    it("returns empty views with no events", () => {
        const g = reconstructDiscovery(noDiscoveryEvents());
        expect(g.getClauses()).toEqual([]);
        expect(g.getMembers()).toEqual([]);
        expect(g.getProcessDesigns()).toEqual([]);
        expect(g.getAgreements()).toEqual([]);
    });
});

describe("fetchDiscoveryEvents — chunked getLogs", () => {
    // The client answers no log: only the chunking of the calls is under test
    // here, and decoding is covered above.
    const addresses: FigaroAddresses = {
        core: CORE,
        keyRegistry: "0x0000000000000000000000000000000000c1a05e" as Address,
        membersRegistry: "0x0000000000000000000000000000000000dead01" as Address,
    };

    it("threads a custom chunkSize through to every configured registry's getLogs calls", async () => {
        const client = logClient();
        await fetchDiscoveryEvents(client, addresses, 0n, 25n, 10n);
        // Two registries (the list of keys, read once for every kind, and the
        // members registry) × three 10-block chunks over [0,25] = 6 calls.
        expect(client.getLogs).toHaveBeenCalledTimes(6);
        expect(client.getLogs).toHaveBeenCalledWith({ address: addresses.keyRegistry, fromBlock: 0n, toBlock: 9n });
        expect(client.getLogs).toHaveBeenCalledWith({
            address: addresses.keyRegistry,
            fromBlock: 20n,
            toBlock: 25n,
        });
    });

    it("defaults to DEFAULT_LOG_CHUNK_SIZE, issuing one call per registry on a devnet-sized range", async () => {
        const client = logClient();
        await fetchDiscoveryEvents(client, addresses, 0n, 100n);
        expect(client.getLogs).toHaveBeenCalledTimes(2);
    });
});
