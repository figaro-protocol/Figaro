/**
 * The network behind the registries, for the tests that run the real readers:
 * the logs a node holds, the list of keys' rows and the documents pinned under
 * the CID of their own bytes. One test file has one `net`, shared by its mocks
 * and its cases:
 *
 *     vi.mock("@/lib/core/eventCache", async (importOriginal) => ({
 *         ...(await importOriginal<typeof import("@/lib/core/eventCache")>()),
 *         ...(await import("../support/registryNet")).logReads(),
 *     }));
 */
import { decodeEventLog, encodeAbiParameters, encodeEventTopics, type AbiEvent, type Hex } from "viem";
import { KEY_REGISTRY_ABI, MEMBERS_REGISTRY_ABI } from "@figaro-protocol/sdk";
import { ZERO_ADDRESS } from "@/lib/shared/evm";
import { ANVIL_ACCOUNTS } from "../anvilAccounts";
import { cidOf } from "./contentAddress";
import { registeredLog } from "./registeredLog";
import { CHAIN_ID } from "./parties";

type Contracts = typeof import("@/lib/registries/contracts");
type IpfsService = typeof import("@/lib/shared/ipfsService");

export const KEY_REGISTRY: Hex = "0x00000000000000000000000000000000000a9e01";
export const MEMBERS_REGISTRY: Hex = `0x${"11".repeat(20)}`;
/** What the list of keys answers for a key nobody registered. */
export const UNBOUND = [ZERO_ADDRESS, 0n, false, ""] as const;
/** The account that registers every key below. */
export const DESIGNER = ANVIL_ACCOUNTS[3] as Hex;

export const net = {
    /** The logs each contract emitted, by `<address>:<event name>`. */
    logs: new Map<string, unknown[]>(),
    /** When set, every log read fails. */
    logsFail: false,
    /** The event names asked for, in order. */
    reads: [] as string[],
    /** The list of keys' `bindings(kind, key)` rows, by `<kind>:<key>`. */
    bindings: new Map<string, readonly [string, bigint, boolean, string]>(),
    /** The pinned documents, by CID. */
    served: new Map<string, string>(),
    /** The document URLs asked for, in order. */
    requested: [] as string[],
};

export function clearNet() {
    net.logs.clear();
    net.logsFail = false;
    net.reads.length = 0;
    net.bindings.clear();
    net.served.clear();
    net.requested.length = 0;
}

// ── What the mocks answer ──────────────────────────────────────────────────

/** The event cache's two log reads. A node client decodes each log by the
 *  event it was asked for, so a log without `args` gets them here. */
export function logReads() {
    const logsOf = async (_chainId: unknown, opts: { address: string; eventName: string; event?: AbiEvent }) => {
        net.reads.push(opts.eventName);
        if (net.logsFail) throw new Error("the node refused the log read");
        const rows = (net.logs.get(`${opts.address.toLowerCase()}:${opts.eventName}`) ?? []) as Array<Record<string, unknown>>;
        return rows.map((row) => (row.args || !opts.event ? row : {
            ...row,
            eventName: opts.eventName,
            args: decodeEventLog({ abi: [opts.event], data: row.data as Hex, topics: row.topics as [Hex, ...Hex[]] }).args,
        }));
    };
    return { cachedGetLogs: logsOf, cachedGetContractEvents: logsOf };
}

/** The registries' addresses. */
export function registryContracts(actual: Contracts) {
    return {
        ...actual,
        REGISTRY_CONTRACTS: { keyRegistry: KEY_REGISTRY, membersRegistry: MEMBERS_REGISTRY },
        getKeyRegistry: () => KEY_REGISTRY,
        getMembersRegistry: (): Hex | null => MEMBERS_REGISTRY,
    };
}

/** The real module with the list of keys at `keyRegistry`, for a test that
 *  stands in for nothing else of the registries. */
export function keyRegistryAt(actual: Contracts, keyRegistry: Hex) {
    return { ...actual, REGISTRY_CONTRACTS: { ...actual.REGISTRY_CONTRACTS, keyRegistry }, getKeyRegistry: () => keyRegistry };
}

/** The public client that reads the list of keys' rows. */
export function bindingsClient() {
    return {
        publicClient: {
            chain: { id: CHAIN_ID },
            readContract: async ({ args }: { args: [string, string] }) =>
                net.bindings.get(`${args[0].toLowerCase()}:${args[1].toLowerCase()}`) ?? UNBOUND,
        },
    };
}

/** The real capped fetches over the pinned documents. `missing` is the status
 *  a gateway answers for a document nobody serves. */
export function pinnedDocuments(actual: IpfsService, missing = 404) {
    const fetch = async (url: string) => {
        net.requested.push(url);
        for (const [cid, body] of net.served) {
            if (url.includes(cid)) return new Response(body, { status: 200 });
        }
        return new Response("not found", { status: missing });
    };
    return {
        ...actual,
        fetchCappedBinary: ((url, options) => actual.fetchCappedBinary(url, { ...options, fetch })) as IpfsService["fetchCappedBinary"],
        fetchCappedContent: ((url, options) => actual.fetchCappedContent(url, { ...options, fetch })) as IpfsService["fetchCappedContent"],
    };
}

// ── What a case puts on the network ────────────────────────────────────────

/** The URI a registrant records for `body`, with nothing served. */
export const uriOf = (body: unknown) => `ipfs://${cidOf(JSON.stringify(body))}`;

/** Serves `text` and returns its URI. */
export function pinText(text: string): string {
    const cid = cidOf(text);
    net.served.set(cid, text);
    return `ipfs://${cid}`;
}
export const pin = (body: unknown) => pinText(JSON.stringify(body));

export function emit(address: Hex, eventName: string, log: unknown) {
    const key = `${address.toLowerCase()}:${eventName}`;
    net.logs.set(key, [...(net.logs.get(key) ?? []), log]);
}

const topicsOf = (abi: unknown, eventName: string, args: unknown) =>
    encodeEventTopics({ abi, eventName, args } as Parameters<typeof encodeEventTopics>[0]);
const stringData = (value: string) => encodeAbiParameters([{ type: "string" }], [value]);

function memberLog(eventName: string, member: string, blockNumber: bigint, data: Hex) {
    emit(MEMBERS_REGISTRY, eventName, { blockNumber, logIndex: 0, topics: topicsOf(MEMBERS_REGISTRY_ABI, eventName, { member }), data });
}
export const memberRegistered = (member: string, metadataURI: string, blockNumber: bigint) =>
    memberLog("MemberRegistered", member, blockNumber, stringData(metadataURI));
export const memberUpdated = (member: string, metadataURI: string, blockNumber: bigint) =>
    memberLog("MemberProfileUpdated", member, blockNumber, stringData(metadataURI));
export const memberLeaving = (member: string, blockNumber: bigint) =>
    memberLog("MemberWithdrawalRequested", member, blockNumber, encodeAbiParameters([{ type: "uint256" }, { type: "uint256" }], [1n, 2n]));

/** One entry of the list of keys: its `Registered` log and its row. */
export function keyRegistered(kind: Hex, key: Hex, contentURI: string, blockNumber: bigint) {
    emit(KEY_REGISTRY, "Registered", { blockNumber, logIndex: 0, ...registeredLog({ kind, key, contentURI, registeredBy: DESIGNER }) });
    net.bindings.set(`${kind.toLowerCase()}:${key.toLowerCase()}`, [DESIGNER, blockNumber, false, contentURI]);
}

/** The designer withdraws the entry and asks for its stake back. */
export function keyWithdrawn(kind: Hex, key: Hex, blockNumber: bigint) {
    const args = { kind, key, registeredBy: DESIGNER };
    emit(KEY_REGISTRY, "WithdrawalRequested", {
        blockNumber, logIndex: 0, topics: topicsOf(KEY_REGISTRY_ABI, "WithdrawalRequested", args),
        data: encodeAbiParameters([{ type: "uint256" }, { type: "uint256" }], [1n, 1n]),
        eventName: "WithdrawalRequested", args: { ...args, amount: 1n, releaseAt: 1n },
    });
}

/** A member's catalog of one meal at 5, pinned; answers its URI. */
export const pinMealCatalog = (member: string) => pin({
    subjectAddress: member, version: "1",
    items: [{ id: "meal", name: "Meal", price: "5", category: "Goods", available: true }],
});

/** The token the members here price in, "DNM". */
export const TOKEN: Hex = `0x${"ab".repeat(20)}`;

/** A member's profile document: priced in `TOKEN` at `decimals`, bound to
 *  `design` under "b1", with whatever else `more` states. */
export const boundProfile = (member: Hex, name: string, design: Hex, decimals: number, more: Record<string, unknown> = {}) => ({
    name,
    defaultTokenAddress: TOKEN,
    acceptedTokens: [{ address: TOKEN, symbol: "DNM", decimals }],
    processDesignBindings: [{ bindingId: "b1", subjectAddress: member, processDesignHash: design, coSellerBindings: [] }],
    ...more,
});

/** The member "Kitchen", registered at block 50: bound to `design`, naming its meal catalog. */
export function registerKitchen(member: Hex, design: Hex, decimals: number, more: Record<string, unknown> = {}) {
    memberRegistered(member, pin(boundProfile(member, "Kitchen", design, decimals, { ...more, catalogURI: pinMealCatalog(member) })), 50n);
}

/** The module with each URI its own fetch URL, and the capped content read
 *  answering the text `read` gives for a URL, or null for a gateway that serves
 *  none. `read` throws for a gateway that did not answer. */
export function servedContent(actual: IpfsService, read: (url: string) => string | null) {
    return {
        ...actual,
        DEFAULT_IPFS_SERVICE: { ...actual.DEFAULT_IPFS_SERVICE, resolveFetchUrl: (uri: string) => uri },
        fetchCappedContent: async (url: string) => {
            const body = read(url);
            if (body === null) return { ok: false, status: 404, statusText: "Not Found", text: async () => "" };
            return { ok: true, status: 200, statusText: "OK", text: async () => body };
        },
    };
}
