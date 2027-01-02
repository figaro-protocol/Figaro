/**
 * The token report: what an ERC-20 token's own contract can do to a bond,
 * read from that contract on the chain before a party signs.
 *
 * `FigaroCore` treats every ERC-20 token alike. It pulls an exact amount at
 * commit (`_pullExact`, which refuses a token that delivers less) and pays by
 * direct transfer at the closing, so a token that can block a payee, pause,
 * be upgraded, keep a part of a transfer or call an account's code on one
 * bears on every bond of a process in it (docs/DESIGN_DECISIONS.md § 9). The
 * Core adds no switch over a trade and removes none the token carries. This
 * reader is one builder's tool for a party that wants to see those first.
 *
 * It holds no list of tokens: any address is read the same way, registered
 * nowhere. Every read is pinned to one block, named in the report. Each
 * result says how sure it is and what backs it:
 *
 *   - `fact`: a read of the chain says it. A non-zero upgrade slot; a
 *     `paused()` view that answers a boolean; a simulated transfer whose
 *     recipient received another amount than the one sent, or that ran code
 *     set at an account.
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
 *     recipient's balance change is compared with the amount, and any
 *     difference is reported under this name: less, as a fee leaves, or more,
 *     which a token can also deliver; `received` says which. A node that
 *     does not serve `eth_simulateV1`, a step that reverts, a transfer that
 *     returns `false`, and a report asked with no `probe` leave the property
 *     not determined. A returned `false` counts as a refused transfer, in this
 *     read and in the next: the Core transfers with SafeERC20, which reverts
 *     on it, and accepts a token that returns nothing. Only the named
 *     amount and parties are measured: a fee that depends on the amount, the
 *     party or the time can differ for another trade.
 *   - **Blocklist.** A guess. The runtime code of the token, and of each
 *     implementation an upgrade slot names, is searched for the selectors of
 *     functions that commonly freeze or block a wallet
 *     (`BLOCKLIST_SIGNATURES`), each pushed as a constant (`codePushes`); and each
 *     view among them is called with the probe's holder, or the zero
 *     address, and an answer of 0 or 1 is kept. A blocklist under another
 *     name is not seen, and a selector can match a constant that is no
 *     function.
 *   - **A call to an account's code.** A token that calls the code of the
 *     account sending or receiving it lets that account's own code refuse a
 *     transfer or act inside one, and an account with a private key can
 *     carry code (EIP-7702). Two reads. The ERC-1820 registry, at the one
 *     address its standard fixes, is asked with `eth_call` for the
 *     implementer the token registered under `ERC777Token`; an address is a
 *     fact that the token declares ERC-777, whose transfers call the hooks a
 *     holder registers. And two transfers simulated by `eth_simulateV1` with
 *     probe code set at an account by a state override
 *     (`HOLDER_CALL_PROBE_CODE`, which logs one marker and stops), for the
 *     holder and amount `probe` names: the spender pulls `amount` from the
 *     probe's holder while the probe code stands at the holder and at the
 *     recipient, and the holder transfers `amount` to a recipient that
 *     carries it. The marker in a step's logs is a fact that the token ran
 *     that account's code. A step refused with the probe code is run
 *     again with no code at either account: when it then goes through, that
 *     the transfer depends on the account's code is a fact. Nothing is sent
 *     from an account while it carries the probe code. Not seen: a token
 *     that calls an account only by a static call whose failure it ignores
 *     (the probe's log fails there), only after the account answers a query
 *     the probe does not answer, only for some amounts, parties or times, or
 *     only once its code is replaced; an ERC-777 token outside the registry;
 *     and the sender's code on a plain `transfer`, where the Core is the
 *     sender. ERC-1363 and ERC-677 are not read: they call the recipient in
 *     `transferAndCall`, never in the `transfer` and `transferFrom` the Core
 *     makes.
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
    encodeFunctionData, getAddress, keccak256, numberToHex, parseAbi, stringToHex,
    toFunctionSelector, zeroAddress, type Address, type Hex,
} from "viem";
import { ERC20_ABI } from "./outside/abis.js";
import { isBytes32Hex, isBytesHex, isHexQuantity, isPlainRecord } from "./types.js";
import { isMethodUnserved, rpcFailureLine, traceBalanceDelta, transferRefusal, type BalanceTraceClient } from "./balanceTrace.js";
import { contractRefusal } from "./contractRefusal.js";
import type { TruthBoundary } from "./derive/truth.js";

/** The chain calls the report makes: a client's raw JSON-RPC request
 *  (`eth_blockNumber`, `eth_getCode`, `eth_getStorageAt`, `eth_call`,
 *  `eth_simulateV1`). A viem `PublicClient` is one. */
export type TokenReportClient = BalanceTraceClient;

/** The properties the report reads. Rebasing is not among them: see the
 *  module's documentation. */
export type TokenProperty = "upgrade" | "pause" | "fee-on-transfer" | "blocklist" | "holder-call";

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
        /** What the recipient's balance rose by: below `amount` for a fee,
         *  above it for a token that delivers more. */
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
        property: "holder-call";
        certainty: "fact";
        /** `erc777`: the ERC-1820 registry names an `ERC777Token` implementer
         *  for the token. `code-ran`: a simulated transfer ran the probe code
         *  at `party`. `depends-on-code`: a simulated transfer went through
         *  with no code at the sender and the recipient, and reverted, or
         *  returned `false`, with the probe code at them. */
        how: "erc777" | "code-ran" | "depends-on-code";
        /** The simulated leg; absent for `erc777`. */
        leg?: "transferFrom" | "transfer";
        /** Whose code ran, for `code-ran`: the account the tokens left or
         *  the account they reached. */
        party?: "sender" | "recipient";
        /** The registered implementer, for `erc777`. */
        implementer?: Address;
        backedBy: string;
    }
    | {
        property: TokenProperty;
        certainty: "not-determined";
        reason: string;
        /** True when the chain was not read: the request failed, or the node
         *  answered with no value of the form asked for. Reading again may
         *  determine the property. False when the reads were answered and do
         *  not determine it, or when none was made. */
        readFailed: boolean;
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
const PROBE_SPENDER = wordAddress(keccak256(stringToHex("figaro:token-report:spender")));
const PROBE_RECIPIENT = wordAddress(keccak256(stringToHex("figaro:token-report:recipient")));

const PAUSED_ABI = parseAbi(["function paused() view returns (bool)"]);

/** An answer that is one 32-byte word equal to 0 or 1. */
function boolWord(data: unknown): boolean | null {
    if (!isBytes32Hex(data)) return null;
    const n = BigInt(data);
    return n === 0n ? false : n === 1n ? true : null;
}

type CallAnswer = { kind: "answered"; data: Hex } | { kind: "reverted" } | { kind: "failed"; reason: string; readFailed: boolean };

async function ethCall(client: TokenReportClient, to: Address, data: Hex, block: Hex): Promise<CallAnswer> {
    try {
        const out = await client.request({ method: "eth_call", params: [{ to, data }, block] } as never);
        if (!isBytesHex(out)) return { kind: "failed", reason: `eth_call answered ${String(out)}`, readFailed: true };
        return { kind: "answered", data: out };
    } catch (e) {
        // A revert only: a call that ends on the INVALID instruction stays a
        // call that could not be made, so its property reads "not determined".
        const refusal = contractRefusal(e);
        if (refusal === "revert") return { kind: "reverted" };
        return { kind: "failed", reason: rpcFailureLine(e), readFailed: refusal === null };
    }
}

async function readCode(client: TokenReportClient, address: Address, block: Hex): Promise<{ code: Hex } | { reason: string }> {
    try {
        const code = await client.request({ method: "eth_getCode", params: [address, block] } as never);
        if (!isBytesHex(code)) return { reason: `eth_getCode answered ${String(code)}` };
        return { code };
    } catch (e) {
        return { reason: `eth_getCode failed: ${rpcFailureLine(e)}` };
    }
}

/** Whether runtime code pushes `constant` (a function selector, an event's
 *  topic, any value of 1 to 32 bytes). The compiler pushes a constant in the
 *  fewest bytes that hold it, so a selector with leading zero bytes (such as
 *  0x000af2a1) is pushed by PUSH3 or shorter; a push of any length, PUSH1 to
 *  PUSH32, whose value equals the constant counts. The code is walked opcode
 *  by opcode, so push data is never read as an opcode and a match never
 *  starts inside it. */
export function codePushes(code: Hex, constant: Hex): boolean {
    const bytes = code.slice(2).toLowerCase();
    const want = BigInt(constant);
    for (let i = 0; i < bytes.length; i += 2) {
        const op = parseInt(bytes.slice(i, i + 2), 16);
        if (op >= 0x60 && op <= 0x7f) {
            const size = op - 0x5f;
            const data = bytes.slice(i + 2, i + 2 + size * 2);
            if (data.length === size * 2 && BigInt(`0x${data}`) === want) return true;
            i += size * 2;
        }
    }
    return false;
}

/** The address in the low 20 bytes of a storage word. */
function wordAddress(word: Hex): Address {
    return getAddress(`0x${word.slice(-40)}`);
}

/** The 32-byte word `address` stores at `storageKey`, at the block named by
 *  number. Every node's form of the word is made whole (some drop the leading
 *  zeros). Throws when the node cannot answer and when its answer is no word:
 *  neither says the location is empty. */
export async function readStorageWord(client: Pick<TokenReportClient, "request">, address: Address, storageKey: Hex, block: Hex): Promise<Hex> {
    let value: unknown;
    try {
        value = await client.request({ method: "eth_getStorageAt", params: [address, storageKey, block] } as never);
    } catch (cause) {
        throw new Error(`eth_getStorageAt failed: ${rpcFailureLine(cause)}`, { cause });
    }
    if (!isHexQuantity(value) || value.length > 66) throw new Error(`eth_getStorageAt answered ${String(value)}`);
    return numberToHex(BigInt(value), { size: 32 });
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
        let word: Hex;
        try {
            word = await readStorageWord(client, token, storageKey, block);
        } catch (e) {
            findings.push({ property: "upgrade", certainty: "not-determined", reason: `the ${name} slot could not be read: ${(e as Error).message}`, readFailed: true });
            continue;
        }
        if (BigInt(word) === 0n) continue;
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
            if (answer.kind === "answered" && isBytes32Hex(answer.data)) {
                implementations.push(wordAddress(answer.data));
            } else {
                const failed = answer.kind === "failed" ? answer : null;
                findings.push({
                    property: "blocklist", certainty: "not-determined",
                    reason: failed
                        ? `implementation() on the beacon ${beacon} could not be called: ${failed.reason}`
                        : `the beacon ${beacon} named no implementation whose code could be searched`,
                    readFailed: failed?.readFailed ?? false,
                });
            }
        }
    }
    return { findings, implementations };
}

async function readPause(client: TokenReportClient, token: Address, block: Hex): Promise<TokenFinding[]> {
    const answer = await ethCall(client, token, encodeFunctionData({ abi: PAUSED_ABI, functionName: "paused" }), block);
    if (answer.kind === "failed") return [{ property: "pause", certainty: "not-determined", reason: `paused() could not be called: ${answer.reason}`, readFailed: answer.readFailed }];
    if (answer.kind === "reverted") return [];
    const paused = boolWord(answer.data);
    if (paused === null) return [];
    return [{ property: "pause", certainty: "fact", paused, backedBy: `eth_call paused() on ${token} at block ${BigInt(block)} answered ${paused}` }];
}

/** The two transfers the Core makes, simulated here and never sent. */
const TRANSFER_LEGS = ["transferFrom", "transfer"] as const;
type TransferLeg = (typeof TRANSFER_LEGS)[number];

/** One call of a simulated leg, as `eth_simulateV1` takes it. */
interface LegCall { from: Address; to: Address; data: Hex }

/** The calls of one leg: the transfer, and the holder's approve before the
 *  spender pulls. */
function legCalls(token: Address, leg: TransferLeg, { holder, amount }: TokenReportProbe): { approve?: LegCall; transfer: LegCall } {
    if (leg === "transfer") {
        return { transfer: { from: holder, to: token, data: encodeFunctionData({ abi: ERC20_ABI, functionName: "transfer", args: [PROBE_RECIPIENT, amount] }) } };
    }
    return {
        approve: { from: holder, to: token, data: encodeFunctionData({ abi: ERC20_ABI, functionName: "approve", args: [PROBE_SPENDER, amount] }) },
        transfer: { from: PROBE_SPENDER, to: token, data: encodeFunctionData({ abi: ERC20_ABI, functionName: "transferFrom", args: [holder, PROBE_RECIPIENT, amount] }) },
    };
}

/** The probe a transfer can be simulated with, or why there is none. */
function usableProbe(probe: TokenReportProbe | undefined): TokenReportProbe | string {
    if (probe === undefined) return "no holder and amount were named to simulate a transfer with";
    return probe.amount > 0n ? probe : "the amount to simulate is not above zero";
}

/** Why one leg's property is not determined: the simulation that did not run,
 *  or, as a text, what refused it. */
function notSimulated(leg: TransferLeg, why: { kind: "unserved" } | { kind: "failed"; reason: string; readFailed: boolean } | string): { reason: string; readFailed: boolean } {
    const said = typeof why === "string" ? why : why.kind === "unserved" ? "the node does not serve eth_simulateV1" : why.reason;
    return {
        reason: `the ${leg} leg could not be simulated: ${said}`,
        readFailed: typeof why !== "string" && why.kind === "failed" && why.readFailed,
    };
}

async function readFee(client: TokenReportClient, token: Address, block: bigint, named: TokenReportProbe | undefined): Promise<TokenFinding[]> {
    const undetermined = (why: { reason: string; readFailed: boolean }): TokenFinding => ({ property: "fee-on-transfer", certainty: "not-determined", ...why });
    const probe = usableProbe(named);
    if (typeof probe === "string") return [undetermined({ reason: probe, readFailed: false })];
    const { holder, amount } = probe;
    const findings: TokenFinding[] = [];
    for (const leg of TRANSFER_LEGS) {
        const { approve, transfer } = legCalls(token, leg, probe);
        const steps = [
            ...(approve ? [{ ...approve, label: "the holder's approve" }] : []),
            { ...transfer, label: approve ? "the spender's transferFrom" : "the holder's transfer", transfer: true as const },
        ];
        const trace = await traceBalanceDelta(client, token, PROBE_RECIPIENT, steps, block);
        if (trace.kind === "unserved" || trace.kind === "failed") {
            findings.push(undetermined(notSimulated(leg, trace)));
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
            findings.push({ property: "blocklist", certainty: "not-determined", reason: `the code of the implementation ${impl} could not be read: ${read.reason}`, readFailed: true });
        } else {
            if (read.code === "0x") {
                findings.push({ property: "blocklist", certainty: "not-determined", reason: `an upgrade slot names the implementation ${impl}, which has no code to search at block ${BigInt(block)}`, readFailed: false });
            }
            codes.push({ address: impl, code: read.code });
        }
    }
    for (const { signature, view } of BLOCKLIST_SIGNATURES) {
        const selector = toFunctionSelector(`function ${signature}`);
        const foundIn = codes.find((c) => codePushes(c.code, selector))?.address;
        let answer: boolean | null = null;
        if (view) {
            // Every view entry takes one address: its selector, then the
            // address as one ABI word.
            const data = `${selector}${asked.slice(2).toLowerCase().padStart(64, "0")}` as Hex;
            const called = await ethCall(client, token, data, block);
            if (called.kind === "failed") {
                findings.push({ property: "blocklist", certainty: "not-determined", reason: `${signature} could not be called: ${called.reason}`, readFailed: called.readFailed });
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

/** The ERC-1820 registry: one address on every chain, fixed by the standard
 *  (its deployment transaction is signed by a key nobody holds). */
export const ERC1820_REGISTRY: Address = "0x1820a4B7618BdE71Dce8cdc73aAB6C95905faD24";

/** The name an ERC-777 token registers itself under in the registry. */
const ERC777_TOKEN_HASH = keccak256(stringToHex("ERC777Token"));

const ERC1820_ABI = parseAbi(["function getInterfaceImplementer(address account, bytes32 interfaceHash) view returns (address)"]);

/** The topic the probe code logs: from a label, so a reader can recompute it. */
export const HOLDER_CALL_PROBE_TOPIC = keccak256(stringToHex("figaro:token-report:holder-call"));

/** The probe code a state override sets at an account: `PUSH32 topic,
 *  PUSH1 0, PUSH1 0, LOG1, STOP`. Whatever it is called with, it logs the
 *  marker with no data and returns nothing. In a static call the log fails. */
export const HOLDER_CALL_PROBE_CODE = `0x7f${HOLDER_CALL_PROBE_TOPIC.slice(2)}60006000a100` as Hex;

/** One call's result in an `eth_simulateV1` block, with its logs. */
interface ProbedCall { status?: unknown; returnData?: unknown; error?: { message?: unknown }; logs?: unknown }

type ProbeRun =
    | { kind: "unserved" }
    | { kind: "failed"; reason: string; readFailed: boolean }
    /** The transfer step's result, and why it was refused: it reverted, or it
     *  returned what the Core refuses. Null when it went through. */
    | { kind: "ran"; call: ProbedCall; refused: string | null };

/** Whether a simulated block's entry is a call's result: a JSON object. */
function isCallResult(entry: unknown): entry is ProbedCall {
    return isPlainRecord(entry);
}

/** One simulated leg with `code` set at the holder and at the recipient.
 *  `transferFrom`: the holder approves in a first block, with its own code,
 *  and the spender pulls in a second, where the override sets `code` at both
 *  accounts. `transfer`: the holder sends to a recipient that carries `code`.
 *  No account sends a call while the override sets its code. */
async function runProbedLeg(
    client: TokenReportClient,
    token: Address,
    leg: TransferLeg,
    probe: TokenReportProbe,
    code: Hex,
    block: bigint,
): Promise<ProbeRun> {
    const { approve, transfer } = legCalls(token, leg, probe);
    const blockStateCalls = [
        ...(approve ? [{ calls: [approve] }] : []),
        {
            stateOverrides: { ...(approve ? { [probe.holder]: { code } } : {}), [PROBE_RECIPIENT]: { code } },
            calls: [transfer],
        },
    ];
    let result: unknown;
    try {
        result = await client.request({ method: "eth_simulateV1", params: [{ blockStateCalls }, numberToHex(block)] } as never);
    } catch (e) {
        if (isMethodUnserved(e)) return { kind: "unserved" };
        return { kind: "failed", reason: `eth_simulateV1 failed: ${rpcFailureLine(e)}`, readFailed: true };
    }
    const blocks = Array.isArray(result) ? result as { calls?: unknown }[] : [];
    const calls = blocks.map((b) => (Array.isArray(b?.calls) && b.calls.length === 1 && isCallResult(b.calls[0]) ? b.calls[0] : undefined));
    if (blocks.length !== blockStateCalls.length || calls.some((c) => c === undefined)) {
        return { kind: "failed", reason: `eth_simulateV1 answered with a shape other than ${blockStateCalls.length} block(s) of one call`, readFailed: true };
    }
    if (leg === "transferFrom" && calls[0]!.status !== "0x1") {
        const why = typeof calls[0]!.error?.message === "string" ? `: ${calls[0]!.error.message}` : "";
        return { kind: "failed", reason: `the holder's approve reverted in eth_simulateV1${why}`, readFailed: false };
    }
    const call = calls[calls.length - 1]!;
    if (call.status !== "0x1") {
        return { kind: "ran", call, refused: `reverted in eth_simulateV1${typeof call.error?.message === "string" ? `: ${call.error.message}` : ""}` };
    }
    if (!isBytesHex(call.returnData)) {
        return { kind: "failed", reason: "eth_simulateV1 answered the transfer with no return data", readFailed: true };
    }
    return { kind: "ran", call, refused: transferRefusal(call.returnData) };
}

/** The accounts whose probe code logged the marker in one call's logs. */
function probeLoggers(call: ProbedCall): Set<string> {
    const found = new Set<string>();
    if (!Array.isArray(call.logs)) return found;
    for (const log of call.logs as { address?: unknown; topics?: unknown }[]) {
        if (typeof log?.address !== "string" || !Array.isArray(log.topics)) continue;
        if (typeof log.topics[0] === "string" && log.topics[0].toLowerCase() === HOLDER_CALL_PROBE_TOPIC) {
            found.add(log.address.toLowerCase());
        }
    }
    return found;
}

async function readHolderCall(
    client: TokenReportClient,
    token: Address,
    block: bigint,
    named: TokenReportProbe | undefined,
): Promise<TokenFinding[]> {
    const findings: TokenFinding[] = [];
    const undetermined = (why: { reason: string; readFailed: boolean }) => { findings.push({ property: "holder-call", certainty: "not-determined", ...why }); };

    // What the token declares: an ERC-777 token registers itself. A chain
    // with no registry, and a token it does not name, answer nothing.
    const declared = await ethCall(client, ERC1820_REGISTRY, encodeFunctionData({
        abi: ERC1820_ABI, functionName: "getInterfaceImplementer", args: [token, ERC777_TOKEN_HASH],
    }), numberToHex(block));
    if (declared.kind === "failed") {
        undetermined({ reason: `the ERC-1820 registry could not be called: ${declared.reason}`, readFailed: declared.readFailed });
    } else if (declared.kind === "answered" && isBytes32Hex(declared.data) && BigInt(declared.data) !== 0n) {
        const implementer = wordAddress(declared.data);
        findings.push({
            property: "holder-call", certainty: "fact", how: "erc777", implementer,
            backedBy: `eth_call getInterfaceImplementer(${token}, keccak256("ERC777Token")) on the ERC-1820 registry ${ERC1820_REGISTRY} at block ${block} answered ${implementer}`,
        });
    }

    // What the token does: a transfer simulated with probe code at the accounts.
    const probe = usableProbe(named);
    if (typeof probe === "string") {
        undetermined({ reason: probe, readFailed: false });
        return findings;
    }
    const parties = [
        { party: "sender" as const, address: probe.holder.toLowerCase() },
        { party: "recipient" as const, address: PROBE_RECIPIENT.toLowerCase() },
    ];
    for (const leg of TRANSFER_LEGS) {
        const probed = await runProbedLeg(client, token, leg, probe, HOLDER_CALL_PROBE_CODE, block);
        if (probed.kind !== "ran") {
            undetermined(notSimulated(leg, probed));
            continue;
        }
        if (probed.call.status === "0x1") {
            const loggers = probeLoggers(probed.call);
            for (const { party, address } of parties) {
                if (!loggers.has(address)) continue;
                findings.push({
                    property: "holder-call", certainty: "fact", how: "code-ran", leg, party,
                    backedBy: `eth_simulateV1 at block ${block}: ${leg} of ${probe.amount} from ${probe.holder} ran the probe code set at the ${party}`,
                });
            }
        }
        if (probed.refused === null) continue;
        // The step was refused with the probe code: run it with none.
        const bare = await runProbedLeg(client, token, leg, probe, "0x", block);
        if (bare.kind === "ran" && bare.refused === null) {
            findings.push({
                property: "holder-call", certainty: "fact", how: "depends-on-code", leg,
                backedBy: `eth_simulateV1 at block ${block}: ${leg} of ${probe.amount} from ${probe.holder} went through with no code at the sender and the recipient, and ${probed.refused} with the probe code at them`,
            });
        } else {
            undetermined(notSimulated(leg, bare.kind === "ran" ? `the ${leg} ${bare.refused}` : bare));
        }
    }
    return findings;
}

const ALL_PROPERTIES: readonly TokenProperty[] = ["upgrade", "pause", "fee-on-transfer", "blocklist", "holder-call"];

/**
 * Read what `token`'s own contract can do to a bond, at the chain's latest
 * block. `probe` names a holder and an amount for the simulated transfers;
 * without it the fee on transfer is not determined. Never throws for a
 * failed read: that property is `not-determined`, with the reason, and
 * `readFailed` says that the chain was not read.
 */
export async function readTokenReport(
    client: TokenReportClient,
    token: Address,
    probe?: TokenReportProbe,
): Promise<TokenReport> {
    const base = { token, truthBoundary: "composition-derived" as const };
    const undetermined = (reason: string, readFailed: boolean): TokenFinding[] =>
        ALL_PROPERTIES.map((property) => ({ property, certainty: "not-determined" as const, reason, readFailed }));

    let block: bigint;
    try {
        const answered = await client.request({ method: "eth_blockNumber" } as never);
        if (!isHexQuantity(answered)) {
            return { ...base, block: null, findings: undetermined(`eth_blockNumber answered ${String(answered)}`, true) };
        }
        block = BigInt(answered);
    } catch (e) {
        return { ...base, block: null, findings: undetermined(`eth_blockNumber failed: ${rpcFailureLine(e)}`, true) };
    }
    const blockHex = numberToHex(block);

    const code = await readCode(client, token, blockHex);
    if ("reason" in code) return { ...base, block, findings: undetermined(code.reason, true) };
    if (code.code === "0x") return { ...base, block, findings: undetermined(`no code at ${token} at block ${block}`, false) };

    const upgrade = await readUpgrade(client, token, blockHex);
    const [pause, fee, blocklist, holderCall] = await Promise.all([
        readPause(client, token, blockHex),
        readFee(client, token, block, probe),
        readBlocklist(client, token, code.code, upgrade.implementations, blockHex,
            probe?.holder ?? zeroAddress),
        readHolderCall(client, token, block, probe),
    ]);
    return { ...base, block, findings: [...upgrade.findings, ...pause, ...fee, ...blocklist, ...holderCall] };
}
