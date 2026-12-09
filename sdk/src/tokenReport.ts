/**
 * The token report: what an ERC-20 token's own contract can do to a bond,
 * read from that contract on the chain before a party signs.
 *
 * `FigaroCore` treats every ERC-20 token alike. It pulls an exact amount at
 * commit (`_pullExact`, which refuses a token that delivers less) and pays by
 * direct transfer at the closing, so a token that can block a payee, pause,
 * be upgraded or keep a part of a transfer bears on every bond of a process
 * in it (docs/DESIGN_DECISIONS.md § 9). The Core adds no switch over a trade
 * and removes none the token carries. This reader is one builder's tool for a
 * party that wants to see those switches first.
 *
 * It holds no list of tokens: any address is read the same way, registered
 * nowhere. Every read is pinned to one block, named in the report. Each
 * result says how sure it is and what backs it:
 *
 *   - `fact`: a read of the chain says it. A non-zero upgrade slot; a
 *     `paused()` view that answers a boolean; a simulated transfer whose
 *     recipient received less than the amount.
 *   - `guess`: the contract's functions suggest it. A blocklist is never a
 *     fact here: a selector found in the code, or a view that answers, names
 *     a function and not what the function does.
 *   - `not-determined`: the read that would decide it failed or could not
 *     run; the reason says which. It never means absent.
 *
 * A property with no result is one no read found. That is never a statement
 * that the token is safe: the report does not score a token and does not
 * judge one.
 *
 * What it reads, and its limits:
 *
 *   - **Upgrade.** `eth_getStorageAt` at the EIP-1967 implementation, admin
 *     and beacon slots and at EIP-1822's slot. A non-zero slot is a fact. A
 *     proxy that keeps its implementation in a slot of its own, or a token
 *     whose code calls out to another contract it can replace, is not seen.
 *   - **Pause.** `paused()` called with `eth_call`. A 32-byte answer of 0 or
 *     1 is a fact that the function exists, with its value at the block. A
 *     pause under another name, or a pause folded into the transfer rule, is
 *     not seen.
 *   - **Fee on transfer.** One block of `eth_simulateV1`: the holder named in
 *     `probe` approves a spender and the spender pulls `amount` with
 *     `transferFrom` (the Core's pull at commit); a second block has the
 *     holder `transfer` `amount` (the Core's payment at the closing). Each
 *     recipient's balance change is compared with the amount. A node that
 *     does not serve `eth_simulateV1`, a step that reverts, and a report
 *     asked with no `probe` leave the property not determined. Only the named
 *     amount and parties are measured: a fee that depends on the amount, the
 *     party or the time can differ for another trade.
 *   - **Blocklist.** A guess. The runtime code of the token, and of each
 *     implementation an upgrade slot names, is searched for the selectors of
 *     functions that commonly freeze or block a wallet
 *     (`BLOCKLIST_SIGNATURES`), each pushed as a constant (`codePushesSelector`); and each
 *     view among them is called with the probe's holder, or the zero
 *     address, and an answer of 0 or 1 is kept. A blocklist under another
 *     name is not seen, and a selector can match a constant that is no
 *     function.
 *   - **Rebasing.** Not reported. A token that changes balances by itself
 *     does so at its own events, not inside one transfer, so no single read
 *     or simulated transfer shows it; the report says nothing for it either
 *     way.
 *
 * The report reads a contract outside the Core: what it finds is true by that
 * contract's rules and outside `FigaroCore`'s guarantees, the
 * `composition-derived` boundary of `./derive/truth.ts`.
 */

import {
    BaseError, encodeFunctionData, getAddress, keccak256, numberToHex, parseAbi, stringToHex,
    toFunctionSelector, type Address, type Hex,
} from "viem";
import { ERC20_ABI } from "./abis.js";
import { rpcFailureLine, traceBalanceDelta, type BalanceTraceClient } from "./balanceTrace.js";
import type { TruthBoundary } from "./derive/truth.js";

/** The chain calls the report makes: a client's raw JSON-RPC request
 *  (`eth_blockNumber`, `eth_getCode`, `eth_getStorageAt`, `eth_call`,
 *  `eth_simulateV1`). A viem `PublicClient` is one. */
export type TokenReportClient = BalanceTraceClient;

/** The properties the report reads. Rebasing is not among them: see the
 *  module's documentation. */
export type TokenProperty = "upgrade" | "pause" | "fee-on-transfer" | "blocklist";

/** The storage slots a proxy standard fixes. */
export type UpgradeStorageName = "eip1967-implementation" | "eip1967-admin" | "eip1967-beacon" | "eip1822-proxiable";

/** EIP-1967's slot of a label: `keccak256(label) − 1`. */
function eip1967StorageKey(label: string): Hex {
    return numberToHex(BigInt(keccak256(stringToHex(label))) - 1n, { size: 32 });
}

/** Each slot, as its standard defines it. */
export const UPGRADE_STORAGE_KEYS: Readonly<Record<UpgradeStorageName, Hex>> = {
    "eip1967-implementation": eip1967StorageKey("eip1967.proxy.implementation"),
    "eip1967-admin": eip1967StorageKey("eip1967.proxy.admin"),
    "eip1967-beacon": eip1967StorageKey("eip1967.proxy.beacon"),
    "eip1822-proxiable": keccak256(stringToHex("PROXIABLE")),
};

/** Functions that commonly block or freeze a wallet's tokens. A `view`
 *  entry takes one address and is also called; the others are only searched
 *  for in the code. This names functions, never tokens, and it is not
 *  complete. */
export const BLOCKLIST_SIGNATURES: readonly { signature: string; view: boolean }[] = [
    { signature: "isBlacklisted(address)", view: true },
    { signature: "isBlackListed(address)", view: true },
    { signature: "getBlackListStatus(address)", view: true },
    { signature: "isBlocklisted(address)", view: true },
    { signature: "isBlocked(address)", view: true },
    { signature: "blocked(address)", view: true },
    { signature: "blacklisted(address)", view: true },
    { signature: "isFrozen(address)", view: true },
    { signature: "frozen(address)", view: true },
    { signature: "blacklist(address)", view: false },
    { signature: "unBlacklist(address)", view: false },
    { signature: "addBlackList(address)", view: false },
    { signature: "removeBlackList(address)", view: false },
    { signature: "addToBlacklist(address)", view: false },
    { signature: "setBlocked(address,bool)", view: false },
    { signature: "freeze(address)", view: false },
    { signature: "unfreeze(address)", view: false },
    { signature: "destroyBlackFunds(address)", view: false },
];

/** One result of the report. `backedBy` names the read behind it. */
export type TokenFinding =
    | {
        property: "upgrade";
        certainty: "fact";
        standard: UpgradeStorageName;
        storageKey: Hex;
        /** The slot's word: for the implementation, admin and EIP-1822 slots
         *  an address in its low 20 bytes, for the beacon slot the beacon's. */
        value: Hex;
        backedBy: string;
    }
    | {
        property: "pause";
        certainty: "fact";
        /** `paused()`'s answer at the report's block. */
        paused: boolean;
        backedBy: string;
    }
    | {
        property: "fee-on-transfer";
        certainty: "fact";
        /** The Core's pull at commit is `transferFrom`; its payment at the
         *  closing is `transfer`. */
        leg: "transferFrom" | "transfer";
        amount: bigint;
        /** What the recipient's balance rose by. */
        received: bigint;
        backedBy: string;
    }
    | {
        property: "blocklist";
        certainty: "guess";
        signature: string;
        selector: Hex;
        /** The code the selector was found in (the token, or an
         *  implementation an upgrade slot names); absent when only the view
         *  answered. */
        foundIn?: Address;
        /** The view's answer for `answeredFor`, when it answered 0 or 1. */
        answer?: boolean;
        answeredFor?: Address;
        backedBy: string;
    }
    | {
        property: TokenProperty;
        certainty: "not-determined";
        reason: string;
    };

/** What the report is asked to simulate a transfer with. */
export interface TokenReportProbe {
    /** A wallet holding at least `amount` of the token, such as the party's
     *  own. Nothing is sent from it: the transfer is simulated. */
    holder: Address;
    /** The amount to move, such as the bond the party will lock. */
    amount: bigint;
}

export interface TokenReport {
    token: Address;
    /** The block every read was pinned to; null when it could not be read. */
    block: bigint | null;
    /** Every fact, guess and undetermined property; a property no read found
     *  has no entry. */
    findings: TokenFinding[];
    /** The token's contract is outside the Core. */
    truthBoundary: Extract<TruthBoundary, "composition-derived">;
}

/** The spender and the recipient the simulated transfers name: fixed
 *  addresses with no code, from labels so a reader can recompute them. */
const PROBE_SPENDER = getAddress(`0x${keccak256(stringToHex("figaro:token-report:spender")).slice(26)}`);
const PROBE_RECIPIENT = getAddress(`0x${keccak256(stringToHex("figaro:token-report:recipient")).slice(26)}`);

const PAUSED_ABI = parseAbi(["function paused() view returns (bool)"]);

/** Whether a failed `eth_call` is the contract reverting, as opposed to the
 *  node failing: JSON-RPC code 3, or a message that says the execution
 *  reverted. */
function isRevert(e: unknown): boolean {
    if (!(e instanceof BaseError)) return false;
    return e.walk((err) => {
        const { code, message } = err as { code?: unknown; message?: unknown };
        return code === 3 || (typeof message === "string" && /execution reverted/i.test(message));
    }) !== null;
}

/** An answer that is one 32-byte word equal to 0 or 1. */
function boolWord(data: unknown): boolean | null {
    if (typeof data !== "string" || !/^0x[0-9a-fA-F]{64}$/.test(data)) return null;
    const n = BigInt(data);
    return n === 0n ? false : n === 1n ? true : null;
}

type CallAnswer = { kind: "answered"; data: Hex } | { kind: "reverted" } | { kind: "failed"; reason: string };

async function ethCall(client: TokenReportClient, to: Address, data: Hex, block: Hex): Promise<CallAnswer> {
    try {
        const out = await client.request({ method: "eth_call", params: [{ to, data }, block] } as never);
        return { kind: "answered", data: out as Hex };
    } catch (e) {
        if (isRevert(e)) return { kind: "reverted" };
        return { kind: "failed", reason: rpcFailureLine(e) };
    }
}

async function readCode(client: TokenReportClient, address: Address, block: Hex): Promise<{ code: Hex } | { reason: string }> {
    try {
        const code = await client.request({ method: "eth_getCode", params: [address, block] } as never);
        if (typeof code !== "string" || !/^0x([0-9a-fA-F]{2})*$/.test(code)) return { reason: `eth_getCode answered ${String(code)}` };
        return { code: code as Hex };
    } catch (e) {
        return { reason: `eth_getCode failed: ${rpcFailureLine(e)}` };
    }
}

/** Whether runtime code pushes `selector` as a constant. The compiler pushes
 *  a selector in the fewest bytes that hold it, so a selector with leading
 *  zero bytes (such as 0x000af2a1) is pushed by PUSH3 or shorter; any push of
 *  one to four bytes whose value equals the selector counts. The code is
 *  walked opcode by opcode, so push data is never read as an opcode. */
export function codePushesSelector(code: Hex, selector: Hex): boolean {
    const bytes = code.slice(2).toLowerCase();
    const want = BigInt(selector);
    for (let i = 0; i < bytes.length; i += 2) {
        const op = parseInt(bytes.slice(i, i + 2), 16);
        if (op >= 0x60 && op <= 0x7f) {
            const size = op - 0x5f;
            const data = bytes.slice(i + 2, i + 2 + size * 2);
            if (size <= 4 && data.length === size * 2 && BigInt(`0x${data}`) === want) return true;
            i += size * 2;
        }
    }
    return false;
}

/** The address in the low 20 bytes of a storage word. */
function wordAddress(word: Hex): Address {
    return getAddress(`0x${word.slice(-40)}`);
}

interface UpgradeRead {
    findings: TokenFinding[];
    /** Implementations the slots name, whose code the blocklist search reads. */
    implementations: Address[];
}

async function readUpgrade(client: TokenReportClient, token: Address, block: Hex): Promise<UpgradeRead> {
    const findings: TokenFinding[] = [];
    const implementations: Address[] = [];
    for (const [name, storageKey] of Object.entries(UPGRADE_STORAGE_KEYS) as [UpgradeStorageName, Hex][]) {
        let value: unknown;
        try {
            value = await client.request({ method: "eth_getStorageAt", params: [token, storageKey, block] } as never);
        } catch (e) {
            findings.push({ property: "upgrade", certainty: "not-determined", reason: `the ${name} slot could not be read: eth_getStorageAt failed: ${rpcFailureLine(e)}` });
            continue;
        }
        if (typeof value !== "string" || !/^0x[0-9a-fA-F]{1,64}$/.test(value)) {
            findings.push({ property: "upgrade", certainty: "not-determined", reason: `the ${name} slot could not be read: eth_getStorageAt answered ${String(value)}` });
            continue;
        }
        if (BigInt(value) === 0n) continue;
        const word = numberToHex(BigInt(value), { size: 32 });
        findings.push({
            property: "upgrade", certainty: "fact", standard: name, storageKey, value: word,
            backedBy: `eth_getStorageAt(${token}, ${storageKey}) at block ${BigInt(block)} is non-zero`,
        });
        if (name === "eip1967-implementation" || name === "eip1822-proxiable") {
            implementations.push(wordAddress(word));
        } else if (name === "eip1967-beacon") {
            const beacon = wordAddress(word);
            const answer = await ethCall(client, beacon, encodeFunctionData({
                abi: parseAbi(["function implementation() view returns (address)"]), functionName: "implementation",
            }), block);
            if (answer.kind === "answered" && /^0x[0-9a-fA-F]{64}$/.test(answer.data)) {
                implementations.push(wordAddress(answer.data));
            } else {
                findings.push({
                    property: "blocklist", certainty: "not-determined",
                    reason: `the beacon ${beacon} named no implementation whose code could be searched`,
                });
            }
        }
    }
    return { findings, implementations };
}

async function readPause(client: TokenReportClient, token: Address, block: Hex): Promise<TokenFinding[]> {
    const answer = await ethCall(client, token, encodeFunctionData({ abi: PAUSED_ABI, functionName: "paused" }), block);
    if (answer.kind === "failed") return [{ property: "pause", certainty: "not-determined", reason: `paused() could not be called: ${answer.reason}` }];
    if (answer.kind === "reverted") return [];
    const paused = boolWord(answer.data);
    if (paused === null) return [];
    return [{ property: "pause", certainty: "fact", paused, backedBy: `eth_call paused() on ${token} at block ${BigInt(block)} answered ${paused}` }];
}

async function readFee(client: TokenReportClient, token: Address, block: bigint, probe: TokenReportProbe | undefined): Promise<TokenFinding[]> {
    if (probe === undefined) {
        return [{ property: "fee-on-transfer", certainty: "not-determined", reason: "no holder and amount were named to simulate a transfer with" }];
    }
    if (probe.amount <= 0n) {
        return [{ property: "fee-on-transfer", certainty: "not-determined", reason: "the amount to simulate is not above zero" }];
    }
    const { holder, amount } = probe;
    const legs = [
        {
            leg: "transferFrom" as const,
            steps: [
                { from: holder, to: token, label: "the holder's approve", data: encodeFunctionData({ abi: ERC20_ABI, functionName: "approve", args: [PROBE_SPENDER, amount] }) },
                {
                    from: PROBE_SPENDER, to: token, label: "the spender's transferFrom",
                    data: encodeFunctionData({
                        abi: parseAbi(["function transferFrom(address from, address to, uint256 amount) returns (bool)"]),
                        functionName: "transferFrom", args: [holder, PROBE_RECIPIENT, amount],
                    }),
                },
            ],
        },
        {
            leg: "transfer" as const,
            steps: [{
                from: holder, to: token, label: "the holder's transfer",
                data: encodeFunctionData({
                    abi: parseAbi(["function transfer(address to, uint256 amount) returns (bool)"]),
                    functionName: "transfer", args: [PROBE_RECIPIENT, amount],
                }),
            }],
        },
    ];
    const findings: TokenFinding[] = [];
    for (const { leg, steps } of legs) {
        const trace = await traceBalanceDelta(client, token, PROBE_RECIPIENT, steps, block);
        if (trace.kind === "unserved") {
            findings.push({ property: "fee-on-transfer", certainty: "not-determined", reason: `the ${leg} leg could not be simulated: the node does not serve eth_simulateV1` });
        } else if (trace.kind === "failed") {
            findings.push({ property: "fee-on-transfer", certainty: "not-determined", reason: `the ${leg} leg could not be simulated: ${trace.reason}` });
        } else if (trace.delta !== amount) {
            findings.push({
                property: "fee-on-transfer", certainty: "fact", leg, amount, received: trace.delta,
                backedBy: `eth_simulateV1 at block ${block}: ${leg} of ${amount} from ${holder} raised the recipient's balance by ${trace.delta}`,
            });
        }
    }
    return findings;
}

async function readBlocklist(
    client: TokenReportClient,
    token: Address,
    tokenCode: Hex,
    implementations: readonly Address[],
    block: Hex,
    asked: Address,
): Promise<TokenFinding[]> {
    const findings: TokenFinding[] = [];
    const codes: { address: Address; code: Hex }[] = [{ address: token, code: tokenCode }];
    for (const impl of implementations) {
        const read = await readCode(client, impl, block);
        if ("reason" in read) {
            findings.push({ property: "blocklist", certainty: "not-determined", reason: `the code of the implementation ${impl} could not be read: ${read.reason}` });
        } else {
            codes.push({ address: impl, code: read.code });
        }
    }
    for (const { signature, view } of BLOCKLIST_SIGNATURES) {
        const selector = toFunctionSelector(`function ${signature}`);
        const foundIn = codes.find((c) => codePushesSelector(c.code, selector))?.address;
        let answer: boolean | null = null;
        if (view) {
            // Every view entry takes one address: its selector, then the
            // address as one ABI word.
            const data = `${selector}${asked.slice(2).toLowerCase().padStart(64, "0")}` as Hex;
            const called = await ethCall(client, token, data, block);
            if (called.kind === "failed") {
                findings.push({ property: "blocklist", certainty: "not-determined", reason: `${signature} could not be called: ${called.reason}` });
            } else if (called.kind === "answered") {
                answer = boolWord(called.data);
            }
        }
        if (foundIn === undefined && answer === null) continue;
        const backing = [
            ...(foundIn === undefined ? [] : [`the selector ${selector} is pushed in the code of ${foundIn}`]),
            ...(answer === null ? [] : [`eth_call ${signature} for ${asked} answered ${answer}`]),
        ].join("; ");
        findings.push({
            property: "blocklist", certainty: "guess", signature, selector,
            ...(foundIn === undefined ? {} : { foundIn }),
            ...(answer === null ? {} : { answer, answeredFor: asked }),
            backedBy: `${backing}, at block ${BigInt(block)}: a function's name, not what it does`,
        });
    }
    return findings;
}

const ALL_PROPERTIES: readonly TokenProperty[] = ["upgrade", "pause", "fee-on-transfer", "blocklist"];

/**
 * Read what `token`'s own contract can do to a bond, at the chain's latest
 * block. `probe` names a holder and an amount for the simulated transfers;
 * without it the fee on transfer is not determined. Never throws for a
 * failed read: that property is `not-determined`, with the reason.
 */
export async function readTokenReport(
    client: TokenReportClient,
    token: Address,
    probe?: TokenReportProbe,
): Promise<TokenReport> {
    const base = { token, truthBoundary: "composition-derived" as const };
    const undetermined = (reason: string): TokenFinding[] =>
        ALL_PROPERTIES.map((property) => ({ property, certainty: "not-determined" as const, reason }));

    let block: bigint;
    try {
        const answered = await client.request({ method: "eth_blockNumber" } as never);
        if (typeof answered !== "string" || !/^0x[0-9a-fA-F]+$/.test(answered)) {
            return { ...base, block: null, findings: undetermined(`eth_blockNumber answered ${String(answered)}`) };
        }
        block = BigInt(answered);
    } catch (e) {
        return { ...base, block: null, findings: undetermined(`eth_blockNumber failed: ${rpcFailureLine(e)}`) };
    }
    const blockHex = numberToHex(block);

    const code = await readCode(client, token, blockHex);
    if ("reason" in code) return { ...base, block, findings: undetermined(code.reason) };
    if (code.code === "0x") return { ...base, block, findings: undetermined(`no code at ${token} at block ${block}`) };

    const upgrade = await readUpgrade(client, token, blockHex);
    const [pause, fee, blocklist] = await Promise.all([
        readPause(client, token, blockHex),
        readFee(client, token, block, probe),
        readBlocklist(client, token, code.code, upgrade.implementations, blockHex,
            probe?.holder ?? "0x0000000000000000000000000000000000000000"),
    ]);
    return { ...base, block, findings: [...upgrade.findings, ...pause, ...fee, ...blocklist] };
}
