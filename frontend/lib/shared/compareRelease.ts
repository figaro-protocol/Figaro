/**
 * lib/shared/compareRelease.ts
 *
 * The comparison of the code at a deployment's addresses with the code a
 * release builds, from values already read: it reads no network. The reads
 * are `lib/shared/readDeployedCode.ts`; the release's code file is
 * `lib/shared/releaseCodeFile.ts`.
 *
 * Every input is an argument: the deployment's addresses (the page's own
 * deployment record, or one a visitor gives), the release files, and the
 * expected-values file `deployments/<chainId>.expected.json` when there is
 * one. A value nothing states is shown as not compared, and nothing stands in
 * for it.
 *
 * The order of the comparison holds what can be said at each step:
 *   1. The code's length against the file's: code of another length is other
 *      code, and its immutables' ranges mean nothing in it.
 *   2. The code with the file's ranges set to zero, hashed whole, and hashed
 *      without its metadata tail.
 *   3. Only when step 2 matches are the constants read out of the code; when
 *      it does not, they are read from the contract's public getters.
 */

import { domainSeparator, getAddress, keccak256, numberToHex, stringToHex, type Address, type Hex } from "viem";
import type { NetworkRead } from "./networkRead";
import type { ReleaseCodeFile, ReleaseContract } from "./releaseCodeFile";
import { codeDigests, immutableWords, shortString, type CodeDigests } from "./runtimeCode";
import type { Eip712DomainRead, ProxyLocations } from "./readDeployedCode";

// ── The inputs ─────────────────────────────────────────────────────────────

/** A deployment as this comparison reads it: its chain, every address its
 *  deployment record names by key, its guest key and its release commit. */
export interface DeploymentInput {
    chainId: number | null;
    addresses: Readonly<Record<string, Address>>;
    programVKey: Hex | null;
    releaseCommit: string | null;
}

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const BYTES32 = /^0x[0-9a-fA-F]{64}$/;
const SHA = /^[0-9a-f]{40}$/;
const UINT = /^\d+$/;

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);

/** A deployment record, as `deployments/<chainId>.json` lays it out, read as
 *  a `DeploymentInput`: every key whose value is an address is an address of
 *  the deployment. Null when the value is not an object naming at least one
 *  address. */
export function deploymentInputOf(value: unknown): DeploymentInput | null {
    if (!isObj(value)) return null;
    const addresses: Record<string, Address> = {};
    for (const [key, v] of Object.entries(value)) {
        if (typeof v === "string" && ADDRESS.test(v)) addresses[key] = getAddress(v);
    }
    if (Object.keys(addresses).length === 0) return null;
    const chainId = typeof value.chainId === "number" && Number.isSafeInteger(value.chainId) ? value.chainId : null;
    const programVKey = typeof value.programVKey === "string" && BYTES32.test(value.programVKey) ? (value.programVKey.toLowerCase() as Hex) : null;
    const releaseCommit = typeof value.releaseCommit === "string" && SHA.test(value.releaseCommit) ? value.releaseCommit : null;
    return { chainId, addresses, programVKey, releaseCommit };
}

/** The expected-values file, `deployments/<chainId>.expected.json`, kept as
 *  it was read: each comparison reads the one field it needs and treats any
 *  other shape as a value the file does not state. */
export interface ExpectedValues {
    /** The record keys the file names under `fingerprintAbsent`. */
    fingerprintAbsent: readonly string[];
    raw: Readonly<Obj>;
}

/** The expected-values file, or null when the value is not an object. */
export function expectedValuesOf(value: unknown): ExpectedValues | null {
    if (!isObj(value)) return null;
    const listed = Array.isArray(value.fingerprintAbsent) ? value.fingerprintAbsent.filter((k): k is string => typeof k === "string") : [];
    return { fingerprintAbsent: listed, raw: value };
}

const at = (o: unknown, path: readonly string[]): unknown => path.reduce<unknown>((v, k) => (isObj(v) ? v[k] : undefined), o);

/** One release file and the address it was read from. */
export interface ReleaseCandidate {
    url: string;
    file: ReleaseCodeFile;
}

/** Every record key the given release files build, in the order the first
 *  file lists them, then any further keys of later files. */
export function releaseKeys(candidates: readonly ReleaseCandidate[]): string[] {
    const keys: string[] = [];
    for (const { file } of candidates) for (const key of Object.keys(file.contracts)) if (!keys.includes(key)) keys.push(key);
    return keys;
}

/** The deployment's keys whose address no release file builds a contract for. */
export function keysOutsideRelease(deployment: DeploymentInput, candidates: readonly ReleaseCandidate[]): string[] {
    const built = new Set(releaseKeys(candidates));
    return Object.keys(deployment.addresses).filter((key) => !built.has(key));
}

/** The contract's name for a key, as the first release file that builds it gives it. */
export function contractNameOf(key: string, candidates: readonly ReleaseCandidate[]): string {
    for (const { file } of candidates) if (file.contracts[key]) return file.contracts[key].name;
    return key;
}

/** Why a release key has no address: the expected-values file names it under
 *  `fingerprintAbsent` ("stated"), the file does not ("disagree"), or no
 *  expected-values file was read ("unstated"). */
export type NoAddress = "stated" | "disagree" | "unstated";

export function noAddressOf(key: string, expected: ExpectedValues | null): NoAddress {
    if (!expected) return "unstated";
    return expected.fingerprintAbsent.includes(key) ? "stated" : "disagree";
}

// ── The code ───────────────────────────────────────────────────────────────

/** One release file's entry for a key, beside the file it came from. */
export interface ReleaseEntry {
    candidate: ReleaseCandidate;
    entry: ReleaseContract;
}

/** The entries every candidate file holds for `key`. */
export function entriesFor(key: string, candidates: readonly ReleaseCandidate[]): ReleaseEntry[] {
    return candidates.flatMap((candidate) => (candidate.file.contracts[key] ? [{ candidate, entry: candidate.file.contracts[key] }] : []));
}

/** The entries every candidate file holds for a contract of `name`. */
export function entriesNamed(name: string, candidates: readonly ReleaseCandidate[]): ReleaseEntry[] {
    return candidates.flatMap((candidate) => Object.values(candidate.file.contracts)
        .filter((entry) => entry.name === name)
        .map((entry) => ({ candidate, entry })));
}

/** How the code read at one address stands against one file's entry. */
export interface Difference extends ReleaseEntry {
    /** The code's length in bytes. */
    length: number;
    /** The code's digests under this entry's ranges; null when the lengths
     *  differ, since the ranges then mean nothing in this code. */
    digests: CodeDigests | null;
}

export type CodeVerdict =
    | { state: "reading" }
    | { state: "failed" }
    | { state: "no-code" }
    | ({ state: "match"; digests: CodeDigests } & ReleaseEntry)
    | ({ state: "metadata-only"; digests: CodeDigests } & ReleaseEntry)
    | { state: "differs"; against: Difference[] };

/** Compare the code read at an address with each entry: the first entry whose
 *  full hash matches, else the first whose hash without the metadata tail
 *  matches, else every difference. */
export function compareCode(code: NetworkRead<Hex>, entries: readonly ReleaseEntry[]): CodeVerdict {
    if (code.status === "pending") return { state: "reading" };
    if (code.status !== "present") return { state: "failed" };
    if (code.value === "0x") return { state: "no-code" };
    const length = (code.value.length - 2) / 2;
    const against: Difference[] = entries.map((e) => ({
        ...e,
        length,
        digests: length === e.entry.runtimeLength ? codeDigests(code.value, e.entry) : null,
    }));
    const full = against.find((d) => d.digests && d.digests.maskedKeccak === e(d.entry.maskedKeccak));
    if (full?.digests) return { state: "match", candidate: full.candidate, entry: full.entry, digests: full.digests };
    const body = against.find((d) => d.digests?.executableKeccak && d.digests.executableKeccak === e(d.entry.executableKeccak));
    if (body?.digests) return { state: "metadata-only", candidate: body.candidate, entry: body.entry, digests: body.digests };
    return { state: "differs", against };
}
const e = (h: Hex): Hex => h.toLowerCase() as Hex;

// ── The constants ──────────────────────────────────────────────────────────

/** The links the deploy wires: [record key, public immutable, record key it
 *  must hold]. `scripts/release-code-lib.mjs` `LINKS` holds the same table for
 *  `scripts/check-deployment.mjs`; `tests/lib/compareRelease.test.ts` holds
 *  the two equal.
 *  @public Exported for that test; the comparison here reads it. */
export const LINKS: readonly (readonly [string, string, string])[] = [
    ["attestationCoordinator", "core", "figaroCore"],
    ["usageCounter", "core", "figaroCore"],
    ["usageCounter", "members", "membersRegistry"],
    ["usageCounter", "processDesigns", "keyRegistry"],
    ["usageCounter", "batchVerifier", "batchVerifier"],
    ["batchVerifier", "usageCounter", "usageCounter"],
    ["rpgfMinter", "florin", "florinToken"],
    ["rpgfMinter", "counter", "usageCounter"],
    ["rpgfMinter", "members", "membersRegistry"],
    ["rpgfMinter", "processDesigns", "keyRegistry"],
    ["witnessSwapAndCommitCoordinator", "figaroCore", "figaroCore"],
];

/** The fixed parameters the expected-values file states: [record key,
 *  public immutable, the path of its value in the file]. The same fields
 *  `scripts/check-deployment.mjs` reads. */
const STATED: readonly (readonly [string, string, readonly string[]])[] = [
    ["keyRegistry", "registrationDeposit", ["registries", "keyRegistrationDeposit"]],
    ["membersRegistry", "registrationDeposit", ["registries", "membersRegistrationDeposit"]],
    ["membersRegistry", "withdrawalCooldown", ["registries", "membersWithdrawalCooldown"]],
    ["usageCounter", "seasoning", ["usageCounter", "seasoning"]],
    ["usageCounter", "periodLength", ["usageCounter", "periodLength"]],
    ["rpgfMinter", "reserve", ["rpgfMinter", "reserve"]],
    ["rpgfMinter", "divisor", ["rpgfMinter", "divisor"]],
    ["batchVerifier", "programVKey", ["batchVerifier", "programVKey"]],
    ["florinToken", "deployer", ["wallets", "deployer"]],
    // The swap coordinator's router and Permit2 are outside contracts, which
    // no deployment record names: the expected-values file states them.
    ["witnessSwapAndCommitCoordinator", "router", ["witnessSwapAndCommitCoordinator", "router"]],
    ["witnessSwapAndCommitCoordinator", "permit2", ["witnessSwapAndCommitCoordinator", "permit2"]],
];

/** Where a constant's value was read. */
export type ReadFrom = "code" | "getter";

/** One constant's value, as read. */
export interface ConstantWord {
    /** The immutable's name, or null when the release file names none. */
    name: string | null;
    declaredIn: string | null;
    readFrom: ReadFrom;
    /** The word: present, or `absent` when the getter the release declares
     *  is refused by the contract, or not read. */
    word: NetworkRead<Hex>;
    /** Read from the code: the copies of the immutable hold different words. */
    copiesDiffer: boolean;
}

/** The immutables' words read out of code whose masked hash matched `entry`:
 *  one per immutable, the first copy's word. */
function wordsFromCode(code: Hex, entry: ReleaseContract): ConstantWord[] {
    return entry.immutables.map((im) => {
        const words = immutableWords(code, im.ranges).map((w) => w.toLowerCase());
        return {
            name: im.name,
            declaredIn: im.declaredIn,
            readFrom: "code" as const,
            word: { status: "present" as const, value: words[0] as Hex },
            copiesDiffer: words.some((w) => w !== words[0]),
        };
    });
}

/** The immutables a contract answers through a public getter, as the release
 *  declares its functions: their names, to be read through
 *  `readGetterWord` when the code does not match. */
export function gettersOf(entry: ReleaseContract): string[] {
    return entry.immutables
        .map((im) => im.name)
        .filter((name): name is string => name !== null && `${name}()` in entry.functions);
}

/** One comparison of a constant's word with one value. */
export interface Comparison {
    /** What the word is compared with, in words. */
    against: string;
    /** The value compared with, as shown; null when it was not read. */
    value: string | null;
    result: "same" | "differs" | "not read";
}

/** One constant, as the page lists it. */
export interface ConstantLine extends ConstantWord {
    /** The word, shown in the form of what it is compared with. */
    shown: string | null;
    /** Empty: nothing the page has states this value ("not compared"). */
    comparisons: Comparison[];
}

/** The reads beside the code that some constants are compared with. Each is
 *  null when the page did not ask for it. */
export interface ConstantReads {
    domain: NetworkRead<Eip712DomainRead> | null;
    /** `DOMAIN_SEPARATOR()`, read when the release declares it. */
    domainSeparator: NetworkRead<Hex> | null;
    /** `VERIFIER_HASH()` read on the verifier the batch verifier binds. */
    verifierHash: NetworkRead<Hex> | null;
    /** The verifier the stated gateway routes the batch verifier's selector to. */
    gatewayRoute: NetworkRead<Address> | null;
    /** The code at the verifier, compared with the release files' entries of
     *  the contract the expected-values file names for it. */
    verifierCode: CodeVerdict | null;
}

export const NO_CONSTANT_READS: ConstantReads = { domain: null, domainSeparator: null, verifierHash: null, gatewayRoute: null, verifierCode: null };

/** What a comparand is: an address, a 32-byte value, or an unsigned integer. */
type Kind = "address" | "bytes32" | "uint";

function kindOf(value: string): Kind | null {
    if (ADDRESS.test(value)) return "address";
    if (BYTES32.test(value)) return "bytes32";
    if (UINT.test(value)) return "uint";
    return null;
}

function asWord(value: string, kind: Kind): Hex {
    if (kind === "address") return `0x${"0".repeat(24)}${value.slice(2).toLowerCase()}`;
    if (kind === "uint") return numberToHex(BigInt(value), { size: 32 });
    return value.toLowerCase() as Hex;
}

function shownAs(word: Hex, kind: Kind | null): string {
    if (kind === "address") return getAddress(`0x${word.slice(26)}`);
    if (kind === "uint") return BigInt(word).toString();
    return word;
}

/** A comparison of `word` with a value the page has, or with one not read. */
function compare(word: NetworkRead<Hex>, against: string, value: NetworkRead<string> | string): Comparison {
    const v = typeof value === "string" ? value : value.status === "present" ? value.value : null;
    if (v === null) return { against, value: null, result: "not read" };
    const kind = kindOf(v);
    if (word.status === "absent") return { against, value: v, result: "differs" };
    if (word.status !== "present" || !kind) return { against, value: v, result: "not read" };
    return { against, value: kind === "address" ? getAddress(v) : v, result: asWord(v, kind) === word.value.toLowerCase() ? "same" : "differs" };
}

/** An expected-values field as an address or a literal, following
 *  `{ "record": key }` into the deployment and `{ "wallet": name }` into the
 *  file's `wallets`. Undefined when the file states no literal for it: null,
 *  absent, `{ "guest": … }` (a key that depends on the binary built) and
 *  `{ "code": … }` (compared by code) are not literals. */
function literalOf(spec: unknown, deployment: DeploymentInput, expected: ExpectedValues, depth = 0): string | undefined {
    if (typeof spec === "string" && kindOf(spec)) return spec;
    if (!isObj(spec) || depth > 4) return undefined;
    if (typeof spec.record === "string") return deployment.addresses[spec.record];
    if (typeof spec.wallet === "string") return literalOf(at(expected.raw, ["wallets", spec.wallet]), deployment, expected, depth + 1);
    return undefined;
}

/** The comparisons of one constant. */
function comparisonsOf(
    key: string,
    address: Address,
    chainId: number,
    c: ConstantWord,
    deployment: DeploymentInput,
    expected: ExpectedValues | null,
    reads: ConstantReads,
): Comparison[] {
    const out: Comparison[] = [];
    const { name, word } = c;
    if (name === null) return out;

    if (c.declaredIn === "EIP712") {
        const domain = reads.domain;
        const fromDomain = (fn: (d: Eip712DomainRead) => string): NetworkRead<string> =>
            domain && domain.status === "present" ? { status: "present", value: fn(domain.value) } : { status: "failed" };
        if (name === "_cachedThis") out.push(compare(word, "the address itself", address));
        if (name === "_cachedChainId") out.push(compare(word, "the chain this page reads", String(chainId)));
        if (name === "_hashedName") out.push(compare(word, "keccak256 of eip712Domain().name", fromDomain((d) => keccak256(stringToHex(d.name)))));
        if (name === "_hashedVersion") out.push(compare(word, "keccak256 of eip712Domain().version", fromDomain((d) => keccak256(stringToHex(d.version)))));
        if (name === "_name") out.push(compare(word, "eip712Domain().name as a short string", fromDomain((d) => safeShortString(d.name))));
        if (name === "_version") out.push(compare(word, "eip712Domain().version as a short string", fromDomain((d) => safeShortString(d.version))));
        if (name === "_cachedDomainSeparator") {
            out.push(compare(word, "the separator recomputed from eip712Domain()", fromDomain((d) =>
                domainSeparator({ domain: { name: d.name, version: d.version, chainId: d.chainId, verifyingContract: d.verifyingContract } }))));
            if (reads.domainSeparator) out.push(compare(word, "DOMAIN_SEPARATOR()", reads.domainSeparator));
        }
        return out;
    }

    const link = LINKS.find(([from, getter]) => from === key && getter === name);
    if (link) {
        const override: unknown = expected ? at(expected.raw, ["links", `${key}.${name}`]) : undefined;
        if (override === "absent") {
            const result = word.status === "absent" ? "same" : word.status === "present" ? "differs" : "not read";
            out.push({ against: "the expected-values file, which states that this contract has no such getter", value: null, result });
        } else if (typeof override === "string" && ADDRESS.test(override)) {
            out.push(compare(word, "the address the expected-values file states for this link", override));
        } else {
            const target = deployment.addresses[link[2]];
            if (target) out.push(compare(word, `the deployment record's ${link[2]}`, target));
        }
    }

    if (key === "batchVerifier" && name === "programVKey" && deployment.programVKey) {
        out.push(compare(word, "the deployment record's programVKey", deployment.programVKey));
    }
    if (key === "batchVerifier" && name === "verifierHash" && reads.verifierHash) {
        out.push(compare(word, "VERIFIER_HASH() read on the verifier this contract binds", reads.verifierHash));
    }
    if (key === "batchVerifier" && name === "verifier" && expected) {
        const gateway = at(expected.raw, ["batchVerifier", "gateway"]);
        const spec = at(expected.raw, ["batchVerifier", "verifier"]);
        if (typeof gateway === "string" && ADDRESS.test(gateway) && reads.gatewayRoute) {
            out.push(compare(word, `the verifier the gateway ${getAddress(gateway)} routes this contract's selector to`, reads.gatewayRoute));
        } else if (isObj(spec) && typeof spec.code === "string") {
            const v = reads.verifierCode;
            const result = !v || v.state === "reading" || v.state === "failed" ? "not read" : v.state === "match" ? "same" : "differs";
            if (v) out.push({ against: `the code the release files give for ${spec.code}`, value: v.state === "match" ? `${spec.code}, from ${v.candidate.url}` : null, result });
        } else if (expected) {
            const literal = literalOf(spec, deployment, expected);
            if (literal) out.push(compare(word, "the expected-values file", literal));
        }
    }

    if (expected) {
        const stated = STATED.find(([from, getter]) => from === key && getter === name);
        if (stated) {
            const literal = literalOf(at(expected.raw, stated[2]), deployment, expected);
            if (literal) out.push(compare(word, `the expected-values file's ${stated[2].join(".")}`, literal));
        }
    }
    return out;
}

function safeShortString(s: string): string {
    try {
        return shortString(s);
    } catch {
        return "";
    }
}

/** The page's list of constants for one contract. */
export function constantLines(args: {
    key: string;
    address: Address;
    chainId: number;
    words: readonly ConstantWord[];
    deployment: DeploymentInput;
    expected: ExpectedValues | null;
    reads: ConstantReads;
}): ConstantLine[] {
    return args.words.map((c) => {
        const comparisons = comparisonsOf(args.key, args.address, args.chainId, c, args.deployment, args.expected, args.reads);
        const firstValue = comparisons.find((x) => x.value !== null)?.value ?? null;
        const kind = firstValue ? kindOf(firstValue) : null;
        return {
            ...c,
            shown: c.word.status === "present" ? shownAs(c.word.value, kind) : null,
            comparisons,
        };
    });
}

/** The words of the constants the code's comparison picks: read out of the
 *  code after a match, else the getters' answers. The getters' reads are
 *  given by name. */
export function constantWords(verdict: CodeVerdict, code: Hex | null, entry: ReleaseContract, getters: Readonly<Record<string, NetworkRead<Hex>>>): ConstantWord[] {
    if ((verdict.state === "match" || verdict.state === "metadata-only") && code) return wordsFromCode(code, verdict.entry);
    return gettersOf(entry).map((name) => ({
        name,
        declaredIn: entry.immutables.find((im) => im.name === name)?.declaredIn ?? null,
        readFrom: "getter" as const,
        word: getters[name] ?? { status: "pending" as const },
        copiesDiffer: false,
    }));
}

/** Whether every proxy location reads zero. */
export function proxyEmpty(proxy: ProxyLocations): boolean {
    return [proxy.implementation, proxy.admin, proxy.beacon].every((w) => BigInt(w) === 0n);
}
