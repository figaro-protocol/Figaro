/**
 * heldValues — which values of an enum content field a chain holds, read from
 * the contracts a clause spec's `block.checkout.heldValues` hint names
 * (placement 1 of `docs/OPEN_WORLD.md` § "Where a composed contract may
 * stand": a contract supplies the terms a party may choose before anyone
 * signs). A presentation hint: it changes nothing the parties sign.
 *
 * One open registry of readers, keyed by the STANDARD the hint names, never by
 * a clause: a stranger's clause that names a registered standard, with its own
 * contracts and values, is read the same way. `registerHeldValuesReader` is
 * the extension point.
 *
 * The outcome of one hint on one chain (`readHeldValuesOutcome`):
 *   - `unhinted`: the hint gives no contracts for the chain, so it says
 *     nothing about it;
 *   - `unread`: the reader standard is unknown here, or the read failed;
 *   - `held`: the values the reader found, in the hint's order.
 * `readHeldValues` folds that into what a checkout offers: every value for
 * `unhinted`, none for `unread`.
 *
 * Two registered standards, one for each of Kleros's court contracts. Each
 * reads the arbitrator's court list (`courts(uint256)`, from 0 up to the first
 * number the contract refuses) and each court's name in its PolicyRegistry
 * (`policies(uint256)`, a link to a JSON document whose `name` names the
 * court). A value lists the names of its court from the root of the dispute
 * courts down; the root is named alone, and any other court by the names of
 * the courts above it below the root, then its own. A value is held when
 * exactly one court of the chain carries that list. A court whose policy
 * cannot be read has no name, so no value finds it, and a court whose parents
 * do not lead to the root is no value's court.
 *   - `kleros-liquid-policy-courts`: a KlerosLiquid arbitrator. The root is
 *     court 0, the General Court.
 *   - `kleros-core-policy-courts`: a KlerosCore arbitrator. Court 0 is the
 *     forking court, which KlerosCore never gives a dispute, and the root is
 *     court 1, the General Court. Its `courts(uint256)` returns a seventh
 *     output, `disabled`.
 */

import { isAddressHex } from "./types.js";

/** One `block.checkout.heldValues` entry: the reader standard, the contracts
 *  per decimal chain id (each by the reader's own role name), and per enum
 *  value what the reader looks for, in the reader's own terms. */
export interface HeldValuesHint {
    reader: string;
    contracts: Readonly<Record<string, Readonly<Record<string, `0x${string}`>>>>;
    values: Readonly<Record<string, readonly string[]>>;
}

/** The one chain call a reader makes: viem's `readContract` shape. */
export type HeldValuesContractRead = (args: {
    address: `0x${string}`;
    abi: readonly unknown[];
    functionName: string;
    args: readonly unknown[];
}) => Promise<unknown>;

/** What a reader is handed: the chain read, a document fetch (null when the
 *  document cannot be read), the hint's contracts for the chain and its values. */
export interface HeldValuesReadContext {
    readContract: HeldValuesContractRead;
    fetchJson: (uri: string) => Promise<unknown>;
    contracts: Readonly<Record<string, `0x${string}`>>;
    values: Readonly<Record<string, readonly string[]>>;
}

/** A reader: the values (keys of `values`) the chain holds. Throws when the
 *  read fails. */
export type HeldValuesReader = (ctx: HeldValuesReadContext) => Promise<readonly string[]>;

/** The outcome of one hint on one chain. */
export type HeldValuesOutcome =
    | { kind: "unhinted" }
    | { kind: "unread"; reason: string }
    | { kind: "held"; values: readonly string[] };

/** "all" when the hint names no contracts for the chain; otherwise the values
 *  held, empty when the reader is unknown or the read fails. */
// lint-allow-duplicate-symbol: the type of the values held; the frontend's `useHeldValues` is the hook that reads them through this module, not a second definition.
export type HeldValues = "all" | readonly string[];

/** What a node says when a call ends on the INVALID instruction, as a contract
 *  compiled before Solidity 0.8 does on a read past the end of a list:
 *  "invalid opcode: INVALID" (Geth, Nethermind, Nitro) or
 *  "EVM error: InvalidFEOpcode" (Reth). */
const INVALID_INSTRUCTION = /invalid opcode|InvalidFEOpcode/i;

/** Whether `err` is the contract refusing the call, as opposed to the read
 *  failing. Read along viem's cause chain with no class of viem's, so an error
 *  thrown by another copy of viem than this package's is read the same: a
 *  revert by the error's name, the INVALID instruction by the node's words,
 *  since viem names that one as it names a node that fails. */
function isRefusal(err: unknown): boolean {
    for (let e: unknown = err, depth = 0; e && typeof e === "object" && depth < 16; depth++) {
        const { name, message, details, cause } = e as { name?: unknown; message?: unknown; details?: unknown; cause?: unknown };
        if (name === "ContractFunctionRevertedError") return true;
        if ([message, details].some((said) => typeof said === "string" && INVALID_INSTRUCTION.test(said))) return true;
        e = cause;
    }
    return false;
}

const KLEROS_LIQUID_COURTS_ABI = [{
    type: "function",
    name: "courts",
    stateMutability: "view",
    inputs: [{ name: "", type: "uint256" }],
    outputs: [
        { name: "parent", type: "uint96" },
        { name: "hiddenVotes", type: "bool" },
        { name: "minStake", type: "uint256" },
        { name: "alpha", type: "uint256" },
        { name: "feeForJuror", type: "uint256" },
        { name: "jurorsForCourtJump", type: "uint256" },
    ],
}] as const;

const KLEROS_CORE_COURTS_ABI = [{
    type: "function",
    name: "courts",
    stateMutability: "view",
    inputs: [{ name: "", type: "uint256" }],
    outputs: [
        { name: "parent", type: "uint96" },
        { name: "hiddenVotes", type: "bool" },
        { name: "minStake", type: "uint256" },
        { name: "alpha", type: "uint256" },
        { name: "feeForJuror", type: "uint256" },
        { name: "jurorsForCourtJump", type: "uint256" },
        { name: "disabled", type: "bool" },
    ],
}] as const;

const POLICY_REGISTRY_ABI = [{
    type: "function",
    name: "policies",
    stateMutability: "view",
    inputs: [{ name: "", type: "uint256" }],
    outputs: [{ name: "", type: "string" }],
}] as const;

/** The most courts read from one arbitrator. */
const MAX_COURTS = 256;

/** The values held by an arbitrator whose court list `courtsAbi` reads and
 *  whose dispute courts descend from court `root`. */
async function readPolicyCourts(
    ctx: HeldValuesReadContext,
    courtsAbi: typeof KLEROS_LIQUID_COURTS_ABI | typeof KLEROS_CORE_COURTS_ABI,
    root: number,
): Promise<readonly string[]> {
    const arbitrator = ctx.contracts.arbitrator;
    const policyRegistry = ctx.contracts.policyRegistry;
    if (!arbitrator || !policyRegistry) throw new Error("the hint names no arbitrator or no policy registry");

    const parents: number[] = [];
    for (let id = 0; id < MAX_COURTS; id++) {
        let court: unknown;
        try {
            court = await ctx.readContract({ address: arbitrator, abi: courtsAbi, functionName: "courts", args: [BigInt(id)] });
        } catch (err) {
            if (isRefusal(err)) break;
            throw err;
        }
        const parent = Array.isArray(court) ? court[0] : undefined;
        if (typeof parent !== "bigint" && typeof parent !== "number") throw new Error("a court read returned no parent");
        parents.push(Number(parent));
    }

    const names = await Promise.all(parents.map(async (_parent, id): Promise<string | undefined> => {
        try {
            const uri = await ctx.readContract({ address: policyRegistry, abi: POLICY_REGISTRY_ABI, functionName: "policies", args: [BigInt(id)] });
            if (typeof uri !== "string" || uri === "") return undefined;
            const doc = await ctx.fetchJson(uri);
            const name = doc !== null && typeof doc === "object" ? (doc as { name?: unknown }).name : undefined;
            return typeof name === "string" && name !== "" ? name : undefined;
        } catch {
            return undefined;
        }
    }));

    /** A court's names from the root down; null when one is unreadable or
     *  the parents do not lead to the root. */
    const pathOf = (id: number): string[] | null => {
        if (id === root) return names[root] === undefined ? null : [names[root]];
        const path: string[] = [];
        for (let c = id, steps = 0; c !== root; c = parents[c]!, steps++) {
            const name = names[c];
            if (name === undefined || steps >= parents.length || c >= parents.length) return null;
            path.unshift(name);
        }
        return path;
    };
    const paths = parents.map((_p, id) => pathOf(id)).map((p) => (p === null ? null : JSON.stringify(p)));

    return Object.entries(ctx.values)
        .filter(([, wanted]) => paths.filter((p) => p === JSON.stringify(wanted)).length === 1)
        .map(([value]) => value);
}

const READERS = new Map<string, HeldValuesReader>([
    ["kleros-liquid-policy-courts", (ctx) => readPolicyCourts(ctx, KLEROS_LIQUID_COURTS_ABI, 0)],
    ["kleros-core-policy-courts", (ctx) => readPolicyCourts(ctx, KLEROS_CORE_COURTS_ABI, 1)],
]);

/** Register a reader under the standard name a spec's
 *  `block.checkout.heldValues` entry gives it. Last write wins: a standard a
 *  stranger's clause names lands here without touching the code that reads. */
export function registerHeldValuesReader(standard: string, reader: HeldValuesReader): void {
    READERS.set(standard, reader);
}

/** The outcome of one hint on `chainId`. Never throws. */
export async function readHeldValuesOutcome(
    hint: HeldValuesHint,
    chainId: number,
    io: { readContract: HeldValuesContractRead; fetchJson: (uri: string) => Promise<unknown> },
): Promise<HeldValuesOutcome> {
    const contracts = hint.contracts[String(chainId)];
    if (!contracts) return { kind: "unhinted" };
    const reader = READERS.get(hint.reader);
    if (!reader) return { kind: "unread", reason: `no reader is registered for the standard "${hint.reader}"` };
    try {
        const held = await reader({ readContract: io.readContract, fetchJson: io.fetchJson, contracts, values: hint.values });
        return { kind: "held", values: Object.keys(hint.values).filter((v) => held.includes(v)) };
    } catch (err) {
        return { kind: "unread", reason: err instanceof Error ? err.message : String(err) };
    }
}

/** The values one hint holds on `chainId`, as a checkout offers them. Never throws. */
export async function readHeldValues(
    hint: HeldValuesHint,
    chainId: number,
    io: { readContract: HeldValuesContractRead; fetchJson: (uri: string) => Promise<unknown> },
): Promise<HeldValues> {
    const outcome = await readHeldValuesOutcome(hint, chainId, io);
    if (outcome.kind === "unhinted") return "all";
    return outcome.kind === "held" ? outcome.values : [];
}

const CHAIN_ID = /^[1-9][0-9]*$/;

function isObject(raw: unknown): raw is Record<string, unknown> {
    return raw !== null && typeof raw === "object" && !Array.isArray(raw);
}

/** What `parseHeldValuesHint` returns: the hint, or where the entry breaks
 *  the rule and how (`at` is a path under the entry, such as `.reader`). */
export type HeldValuesHintParse =
    | { hint: HeldValuesHint }
    | { at: string; message: string };

/** One `block.checkout.heldValues` entry read against the rule of
 *  `clause-spec.schema.json`: a non-empty `reader`, `contracts` mapping
 *  decimal chain ids to role names → addresses, and `values` mapping each
 *  enum value to a non-empty list of non-empty strings. The one parser of an
 *  entry: a spec parser that reports errors by path calls it too. */
export function parseHeldValuesHint(raw: unknown): HeldValuesHintParse {
    if (!isObject(raw) || typeof raw.reader !== "string" || raw.reader.length === 0) {
        return { at: ".reader", message: "must name its reader standard (a non-empty reader)" };
    }
    if (!isObject(raw.contracts)) {
        return { at: ".contracts", message: "must map decimal chain ids to { role: address }" };
    }
    const contracts: Record<string, Record<string, `0x${string}`>> = {};
    for (const [chainId, roles] of Object.entries(raw.contracts)) {
        if (!CHAIN_ID.test(chainId) || !isObject(roles)
            || Object.values(roles).some((a) => typeof a !== "string" || !isAddressHex(a))) {
            return { at: `.contracts.${chainId}`, message: "must be a decimal chain id mapping role names to 0x-prefixed 20-byte addresses" };
        }
        contracts[chainId] = roles as Record<string, `0x${string}`>;
    }
    if (!isObject(raw.values)) {
        return { at: ".values", message: "must map each enum value to a non-empty list of non-empty strings" };
    }
    const values: Record<string, readonly string[]> = {};
    for (const [value, names] of Object.entries(raw.values)) {
        if (!Array.isArray(names) || names.length === 0
            || names.some((n) => typeof n !== "string" || n.length === 0)) {
            return { at: `.values.${value}`, message: "must be a non-empty list of non-empty strings" };
        }
        values[value] = names as string[];
    }
    return { hint: { reader: raw.reader, contracts, values } };
}

/** The `block.checkout.heldValues` map of a raw spec document: every entry,
 *  by its field name, as `hints` when well formed and in `malformed` when
 *  not. A spec that declares none gives two empty results. */
export function specHeldValues(rawSpec: unknown): {
    hints: Readonly<Record<string, HeldValuesHint>>;
    malformed: readonly string[];
} {
    const block = isObject(rawSpec) ? rawSpec.block : undefined;
    const checkout = isObject(block) ? block.checkout : undefined;
    const raw = isObject(checkout) ? checkout.heldValues : undefined;
    if (raw === undefined) return { hints: {}, malformed: [] };
    if (!isObject(raw)) return { hints: {}, malformed: ["(the map itself)"] };
    const hints: Record<string, HeldValuesHint> = {};
    const malformed: string[] = [];
    for (const [field, entry] of Object.entries(raw)) {
        const parsed = parseHeldValuesHint(entry);
        if ("hint" in parsed) hints[field] = parsed.hint; else malformed.push(field);
    }
    return { hints, malformed };
}
