/**
 * The SDK's hand-written ABIs (`src/abis.ts`, `src/registries/abis.ts` and
 * `src/composability/abis.ts`) against the ABIs the contracts compile to (`abi/*.json`, emitted from the forge artifacts by
 * `scripts/emit-abi-bundle.sh`). Every function, event and error the SDK
 * declares must exist in the contract with the same name, the same input
 * types — events with the same `indexed` flags, since the topics decode by
 * them — and, for functions, the same output types. Each input, output, event
 * field and struct component also carries the contract's name for it, since a
 * decoded log and a struct argument are read by name: two fields of one type,
 * exchanged, would each be reported as the other. A drifted fragment
 * encodes calls the contract refuses or decodes logs into nothing, and is
 * otherwise seen only on a live chain.
 *
 * And the reverse, for errors and for events: every error a contract compiles
 * is in the SDK's ABI, so a refused call decodes by name instead of raw bytes;
 * every event a contract emits is there too, so no log a reader meets on the
 * chain, on either path, is one the SDK cannot decode.
 *
 * What kind of test each block is. The first block runs the SDK's own ABIs
 * against the build's. Every other block is a guard, not a test of SDK code:
 * it reads the compiled ABIs (`abi/*.json`, the build's output) or a document
 * (`docs/DATA_LAYER.md`, `docs/VERIFICATION_MAP.md`) and checks one against
 * the other, or the build against a rule the docs state (no third action,
 * no string in a fingerprinted field). They live here because this file
 * already reads the compiled ABIs; each "the check reads what it claims to"
 * case tests the guard's own helper against a doctored input, so a guard
 * that could not fail is caught.
 */

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { parseAbi, type Abi, type AbiEvent, type AbiParameter } from "viem";
import {
    CORE_ABI, ATTESTATION_COORDINATOR_ABI, BATCH_VERIFIER_ABI,
} from "../src/abis.js";
import { KEY_REGISTRY_ABI, MEMBERS_REGISTRY_ABI } from "../src/registries/abis.js";
import { WITNESS_SWAP_AND_COMMIT_COORDINATOR_ABI } from "../src/composability/abis.js";

const ROOT = path.resolve(__dirname, "..", "..");

function compiled(name: string): Abi {
    const raw = JSON.parse(readFileSync(path.join(ROOT, "abi", `${name}.json`), "utf8"));
    return (Array.isArray(raw) ? raw : raw.abi) as Abi;
}

/** A parameter's canonical type: tuples expanded, arrays kept. */
function typeOf(p: AbiParameter): string {
    const components = (p as { components?: readonly AbiParameter[] }).components;
    if (p.type.startsWith("tuple") && components) {
        return `(${components.map(typeOf).join(",")})${p.type.slice("tuple".length)}`;
    }
    return p.type;
}

/** What must agree between the two ABIs for an item to encode and decode alike. */
function shape(item: Abi[number]): string | null {
    if (item.type === "function") {
        return `function ${item.name}(${item.inputs.map(typeOf).join(",")}) returns (${item.outputs.map(typeOf).join(",")})`;
    }
    if (item.type === "event") {
        return `event ${item.name}(${item.inputs.map((p) => `${typeOf(p)}${(p as { indexed?: boolean }).indexed ? " indexed" : ""}`).join(",")})`;
    }
    if (item.type === "error") {
        return `error ${item.name}(${item.inputs.map(typeOf).join(",")})`;
    }
    return null;
}

/** Every name a parameter list carries, struct components included, in the order `typeOf` prints their types. */
function namesOf(params: readonly AbiParameter[]): string[] {
    return params.flatMap((p) => [p.name ?? "", ...namesOf((p as { components?: readonly AbiParameter[] }).components ?? [])]);
}

/** The names of an item's inputs and, for a function, of its outputs. */
function names(item: Abi[number]): string[] {
    return [
        ...("inputs" in item ? namesOf(item.inputs ?? []) : []),
        ...(item.type === "function" ? namesOf(item.outputs) : []),
    ];
}

/** An item as a failure prints it: its `shape`, then its names. */
function printed(item: Abi[number]): string {
    const all = names(item);
    return all.length === 0 ? `${shape(item)}` : `${shape(item)} named ${all.map((n) => n || "(none)").join(", ")}`;
}

/** Whether the SDK's item `ours` declares the contract's item `theirs`: the
 *  same `shape`, and the contract's name wherever the contract gives one. A
 *  getter the compiler writes for a mapping leaves its key unnamed (`processes`,
 *  `orderStatus`); the SDK names the key for its reader, and there is no name
 *  in the contract for that one to differ from. */
function declares(ours: Abi[number], theirs: Abi[number]): boolean {
    if (shape(ours) === null || shape(ours) !== shape(theirs)) return false;
    const given = names(ours);
    return names(theirs).every((n, i) => n === "" || n === given[i]);
}

/** The SDK's items the contract's ABI does not have, each as `printed`. */
function drifted(sdkAbi: Abi, reference: Abi): string[] {
    return sdkAbi
        .filter((i) => shape(i) !== null && !reference.some((theirs) => declares(i, theirs)))
        .map(printed);
}

/** The denomination token's ERC-20 errors of ERC-6093, as OpenZeppelin's
 *  ERC-20 declares them (`interfaces/draft-IERC6093.sol`). FigaroCore pulls
 *  bonds with safeTransferFrom, so these revert inside the token and bubble
 *  up through a Core call; the SDK carries them so they decode by name. */
const tokenErrors = (): Abi => parseAbi([
    "error ERC20InsufficientBalance(address sender, uint256 balance, uint256 needed)",
    "error ERC20InvalidSender(address sender)",
    "error ERC20InvalidReceiver(address receiver)",
    "error ERC20InsufficientAllowance(address spender, uint256 allowance, uint256 needed)",
    "error ERC20InvalidApprover(address approver)",
    "error ERC20InvalidSpender(address spender)",
]);

/** The compiled errors or events an SDK ABI lacks, each as `printed`. */
function missing(kind: "error" | "event", sdkAbi: Abi, compiledAbi: Abi): string[] {
    return compiledAbi
        .filter((i) => i.type === kind && !sdkAbi.some((ours) => declares(ours, i)))
        .map(printed);
}

const PAIRS: [string, Abi, string, (() => Abi)?][] = [
    ["CORE_ABI", CORE_ABI, "FigaroCore", tokenErrors],
    ["ATTESTATION_COORDINATOR_ABI", ATTESTATION_COORDINATOR_ABI, "AttestationCoordinator"],
    ["KEY_REGISTRY_ABI", KEY_REGISTRY_ABI, "KeyRegistry"],
    ["MEMBERS_REGISTRY_ABI", MEMBERS_REGISTRY_ABI, "MembersRegistry"],
    ["BATCH_VERIFIER_ABI", BATCH_VERIFIER_ABI, "FigaroBatchVerifier"],
    ["WITNESS_SWAP_AND_COMMIT_COORDINATOR_ABI", WITNESS_SWAP_AND_COMMIT_COORDINATOR_ABI, "WitnessSwapAndCommitCoordinator"],
];

describe("the SDK's ABIs are the contracts' ABIs", () => {
    for (const [sdkName, sdkAbi, contract, alsoReverts] of PAIRS) {
        it(`${sdkName} declares nothing ${contract} does not have, as it has it`, () => {
            const reference = [...compiled(contract), ...(alsoReverts?.() ?? [])];
            expect(drifted(sdkAbi, reference), `${sdkName} fragments not in abi/${contract}.json`).toEqual([]);
        });
        it(`${sdkName} carries every error ${contract} compiles`, () => {
            expect(missing("error", sdkAbi, compiled(contract)), `abi/${contract}.json errors not in ${sdkName}`).toEqual([]);
        });
        it(`${sdkName} carries every event ${contract} emits`, () => {
            expect(missing("event", sdkAbi, compiled(contract)), `abi/${contract}.json events not in ${sdkName}`).toEqual([]);
        });
    }

    it("a drifted fragment is caught", () => {
        // The check reads what it claims to: an indexed flag moved is a miss.
        const committed = (CORE_ABI as Abi).find((i): i is AbiEvent => i.type === "event" && i.name === "OrderCommitted")!;
        const moved: AbiEvent = {
            ...committed,
            inputs: committed.inputs.map((p, i) => (i === 3 ? { ...p, indexed: true } : p)),
        };
        expect(drifted([committed], compiled("FigaroCore"))).toEqual([]);
        expect(drifted([moved], compiled("FigaroCore"))).toEqual([printed(moved)]);
    });

    it("two fields of one type exchanged are caught, in an event, in a struct argument and in an output", () => {
        // `payment` and `runningTotal` stand side by side, both uint256: only the names tell them apart.
        const swapped: Record<string, string> = {
            payment: "runningTotal", runningTotal: "payment", activeOrderCount: "runningTotal",
        };
        const exchange = (params: readonly AbiParameter[]): AbiParameter[] => params.map((p) => ({
            ...p,
            name: swapped[p.name ?? ""] ?? p.name,
            ...("components" in p ? { components: exchange(p.components) } : {}),
        }) as AbiParameter);
        for (const name of ["OrderCommitted", "commit", "resolveProcess", "processes"]) {
            const item = (CORE_ABI as Abi).find((i) => "name" in i && i.name === name)!;
            const exchanged = {
                ...item,
                ...("inputs" in item ? { inputs: exchange(item.inputs ?? []) } : {}),
                ...("outputs" in item ? { outputs: exchange(item.outputs) } : {}),
            } as Abi[number];
            expect(shape(exchanged), `${name}: the types alone do not tell`).toBe(shape(item));
            expect(drifted([item], compiled("FigaroCore")), name).toEqual([]);
            expect(drifted([exchanged], compiled("FigaroCore")), name).toEqual([printed(exchanged)]);
        }
    });

    it("an error the SDK drops is caught", () => {
        // The reverse check reads what it claims to: one error removed is a miss.
        const dropped = BATCH_VERIFIER_ABI.filter((i) => !(i.type === "error" && i.name === "ZeroVerifier")) as Abi;
        expect(missing("error", dropped, compiled("FigaroBatchVerifier"))).toEqual(["error ZeroVerifier()"]);
    });

    it("an event the SDK drops is caught", () => {
        // The same reverse check for events: one event left out is a miss.
        const dropped = BATCH_VERIFIER_ABI.filter((i) => !(i.type === "event" && i.name === "BatchSettled")) as Abi;
        expect(missing("event", dropped, compiled("FigaroBatchVerifier"))).toEqual([
            "event BatchSettled(uint64 indexed,bytes32 indexed,bytes32 indexed,uint256) named batchId, prevStateRoot, newStateRoot, positionCount",
        ]);
    });
});

/** The names of an ABI's items that change state: every function that is not
 *  view or pure, and any fallback or receive (which would be a state-changing
 *  entry with no name). */
function stateChanging(abi: Abi): string[] {
    return abi
        .filter((i) =>
            (i.type === "function" && i.stateMutability !== "view" && i.stateMutability !== "pure")
            || i.type === "fallback" || i.type === "receive")
        .map((i) => (i.type === "function" ? i.name : i.type))
        .sort();
}

/** The function names that read as an escape hatch: an owner or admin, a
 *  pause, an upgrade, or a way to move a bond out of the mechanism. */
function escapeHatchNames(names: readonly string[]): string[] {
    return names.filter((n) => /owner|admin|pause|upgrade|sweep|withdraw|rescue|recover|implementation|proxy/i.test(n)).sort();
}

describe("the Core has no third action (no admin, no pause, no upgrade, no third entry point)", () => {
    it("FigaroCore changes state only through commit and resolveProcess", () => {
        expect(stateChanging(compiled("FigaroCore"))).toEqual(["commit", "resolveProcess"]);
    });

    it("AttestationCoordinator changes state only through attestAsBuyer and attestAsSeller", () => {
        expect(stateChanging(compiled("AttestationCoordinator"))).toEqual(["attestAsBuyer", "attestAsSeller"]);
    });

    it("FigaroBatchVerifier changes state only through settleBatch", () => {
        expect(stateChanging(compiled("FigaroBatchVerifier"))).toEqual(["settleBatch"]);
    });

    it("none of the three names an owner, pause, upgrade, sweep or withdraw function", () => {
        const names = [...compiled("FigaroCore"), ...compiled("AttestationCoordinator"), ...compiled("FigaroBatchVerifier")]
            .filter((i) => i.type === "function")
            .map((i) => (i as { name: string }).name);
        expect(escapeHatchNames(names)).toEqual([]);
    });

    it("the check reads what it claims to: an owner and an upgrade function on the verifier are caught", () => {
        const withHatches = [
            ...compiled("FigaroBatchVerifier"),
            { type: "function", name: "transferOwnership", inputs: [{ name: "to", type: "address" }], outputs: [], stateMutability: "nonpayable" },
            { type: "function", name: "upgradeToAndCall", inputs: [], outputs: [], stateMutability: "payable" },
        ] as Abi;
        expect(stateChanging(withHatches)).toEqual(["settleBatch", "transferOwnership", "upgradeToAndCall"]);
        const names = withHatches.filter((i) => i.type === "function").map((i) => (i as { name: string }).name);
        expect(escapeHatchNames(names)).toEqual(["transferOwnership", "upgradeToAndCall"]);
    });

    it("the check reads what it claims to: a third state-changing function is caught", () => {
        const extra = [
            ...compiled("FigaroCore"),
            { type: "function", name: "sweep", inputs: [], outputs: [], stateMutability: "nonpayable" },
        ] as Abi;
        expect(stateChanging(extra)).toEqual(["commit", "resolveProcess", "sweep"]);
    });
});

describe("a composed contract changes state only by its one act", () => {
    // The swap coordinator funds a bond from a swap and commits, in one call.
    // Its state-changing functions, whole: an added one, an owner, a pause or
    // a sweep among them, fails the exact set.
    it("WitnessSwapAndCommitCoordinator changes state only through swapAndCommit", () => {
        expect(stateChanging(compiled("WitnessSwapAndCommitCoordinator"))).toEqual(["swapAndCommit"]);
    });

    it("it names no owner, pause, upgrade, sweep or withdraw function", () => {
        const names = compiled("WitnessSwapAndCommitCoordinator")
            .filter((i) => i.type === "function")
            .map((i) => (i as { name: string }).name);
        expect(escapeHatchNames(names)).toEqual([]);
    });
});

describe("the registries change state only by registering, updating a profile and returning a stake", () => {
    // Each registry's state-changing functions, whole: an added or a removed
    // one, an owner, a pause or a sweep among them, fails the exact set.
    it("KeyRegistry (the list of keys) changes state only through register, requestWithdrawal and withdraw", () => {
        expect(stateChanging(compiled("KeyRegistry"))).toEqual(["register", "requestWithdrawal", "withdraw"]);
    });

    it("MembersRegistry changes state only through register, updateProfile, requestWithdrawal and withdraw", () => {
        expect(stateChanging(compiled("MembersRegistry"))).toEqual([
            "register", "requestWithdrawal", "updateProfile", "withdraw",
        ]);
    });

    it("the check reads what it claims to: an owner's function on a registry is caught", () => {
        const extra = [
            ...compiled("MembersRegistry"),
            { type: "function", name: "setRegistrationDeposit", inputs: [{ name: "v", type: "uint256" }], outputs: [], stateMutability: "nonpayable" },
        ] as Abi;
        expect(stateChanging(extra)).not.toEqual(stateChanging(compiled("MembersRegistry")));
        expect(stateChanging(extra)).toContain("setRegistrationDeposit");
    });
});

/** Every `string` and dynamic `bytes` an ABI carries in a function's inputs,
 *  a function's outputs or an event's fields, struct members included, as
 *  `function name(path): type` or `event name(path): type`. Errors are left
 *  out: they are the contract's own refusals, never data a party supplies. */
function dynamicFields(abi: Abi): string[] {
    const out: string[] = [];
    const walk = (p: AbiParameter, at: string, item: string) => {
        const here = at ? `${at}.${p.name ?? "?"}` : (p.name || "?");
        const components = (p as { components?: readonly AbiParameter[] }).components;
        if (components) for (const c of components) walk(c, here, item);
        if (/^(string|bytes)(\[\d*\])*$/.test(p.type)) out.push(`${item}(${here}): ${p.type}`);
    };
    for (const i of abi) {
        if (i.type === "function") {
            for (const p of i.inputs) walk(p, "in", `function ${i.name}`);
            for (const p of i.outputs) walk(p, "out", `function ${i.name}`);
        } else if (i.type === "event") {
            for (const p of i.inputs) walk(p, "", `event ${i.name}`);
        }
    }
    return out.sort();
}

const EIP5267 = "EIP-5267's domain read: the EIP-712 name and version, fixed at deploy, no party's data";

/** Each `string` or dynamic `bytes` the Core, the batch verifier and the registries
 *  carry, with why it is there, read from the contract. Anything else fails. */
const DYNAMIC_ALLOWED: Record<string, Record<string, string>> = {
    FigaroCore: {
        "function commit(in.buyerSig): bytes": "the buyer's EIP-712 signature over the commitment (FigaroCore.commit @param buyerSig)",
        "function commit(in.sellerSig): bytes": "the seller's EIP-712 signature over the commitment (FigaroCore.commit @param sellerSig)",
        "function eip712Domain(out.name): string": EIP5267,
        "function eip712Domain(out.version): string": EIP5267,
    },
    AttestationCoordinator: {},
    FigaroBatchVerifier: {
        "function settleBatch(in.proof): bytes": "the SP1 proof's bytes",
        "function settleBatch(in.publicValues): bytes": "the proof's public values, decoded by _decodePV",
        "function settleBatch(in.operations): bytes": "the batch's operation stream: commitments, signatures and wallet-code authorizations, never clause content",
        "event BatchOperations(operations): bytes": "the same operation stream, logged so the batch path's state rebuilds from the chain",
        "function eip712Domain(out.name): string": EIP5267,
        "function eip712Domain(out.version): string": EIP5267,
    },
    // The registries carry a designer's or a member's URI in plain text: a
    // pointer to a public document, never a trade's content. The clause,
    // agreement and process design registries are one source, KeyRegistry,
    // whose URI points at a document the key verifies (keccak256 of the spec's
    // bytes, a merkle root); the member's URI is not verified by any hash on
    // chain (MembersRegistry.register @param metadataURI: "IPFS or HTTPS URI").
    KeyRegistry: {
        "function register(in.contentURI): string": "the pointer to the pinned document, which its key verifies",
        "event Registered(contentURI): string": "the same pointer, logged for readers",
        "function bindings(out.contentURI): string": "the same pointer, stored with the binding",
    },
    MembersRegistry: {
        "function register(in.metadataURI): string": "the pointer to the member's public profile document, which no hash on chain verifies",
        "function updateProfile(in.metadataURI): string": "the same pointer, replaced",
        "event MemberRegistered(metadataURI): string": "the same pointer, logged for discovery",
        "event MemberProfileUpdated(metadataURI): string": "the same pointer, logged for discovery",
    },
};

describe("data: the chain holds a fingerprint, never content; the protocol holds no user data to sell", () => {
    for (const [contract, allowed] of Object.entries(DYNAMIC_ALLOWED)) {
        it(`${contract} carries no string and no dynamic bytes beyond its allowlist`, () => {
            expect(dynamicFields(compiled(contract))).toEqual(Object.keys(allowed).sort());
        });
    }

    it("no function and no event of the Core or the batch verifier takes a string", () => {
        const strings = ["FigaroCore", "AttestationCoordinator", "FigaroBatchVerifier"]
            .flatMap((c) => dynamicFields(compiled(c)).filter((f) => f.endsWith("string")).map((f) => `${c}: ${f}`));
        expect(strings.filter((f) => !f.includes("function eip712Domain(out."))).toEqual([]);
    });

    it("the check reads what it claims to: a string inside a struct a party signs is caught", () => {
        const withContent = compiled("AttestationCoordinator").map((i) =>
            i.type === "event" && i.name === "Attestation"
                ? { ...i, inputs: [...i.inputs, { name: "detail", type: "tuple", components: [{ name: "content", type: "string" }] }] }
                : i,
        ) as Abi;
        expect(dynamicFields(withContent)).toEqual(["event Attestation(detail.content): string"]);
    });
});

/** The contracts whose events a trade causes: the Core's three that declare
 *  events (`CommitmentTypes` is a library). */
const TRADE_EMITTERS = ["FigaroCore", "AttestationCoordinator", "FigaroBatchVerifier"];

/** The table of docs/DATA_LAYER.md § "The fields the chain's events carry, and
 *  who reads them": one row per field, its reader and its grain. */
const DATA_LAYER = path.join(ROOT, "docs", "DATA_LAYER.md");
const FIELD_TABLE_HEADING = "## The fields the chain's events carry, and who reads them";

interface FieldRow { emitters: string[]; event: string; position: string; field: string; type: string; reader: string; grain: string }

function fieldTable(markdown: string): FieldRow[] {
    const start = markdown.indexOf(FIELD_TABLE_HEADING);
    if (start < 0) throw new Error(`docs/DATA_LAYER.md has no heading "${FIELD_TABLE_HEADING}"`);
    const rest = markdown.slice(start + FIELD_TABLE_HEADING.length);
    const end = rest.search(/\n## /);
    const tableText = end < 0 ? rest : rest.slice(0, end);
    const code = (cell: string) => cell.replace(/`/g, "").trim();
    return tableText
        .split("\n")
        .filter((line) => line.startsWith("| `"))
        .map((line) => {
            const cells = line.slice(1, line.endsWith("|") ? -1 : undefined).split(" | ").map((c) => c.trim());
            if (cells.length !== 7) throw new Error(`a row of the field table has ${cells.length} cells, not 7: ${line}`);
            const [emitters, event, position, field, type, reader, grain] = cells;
            return { emitters: emitters.split(",").map(code), event: code(event), position, field: code(field), type: code(type), reader, grain };
        });
}

/** Each event field as `Contract.Event #position field: type[ indexed]`, and an
 *  event with no field as `Contract.Event (no field)`. */
function eventFields(contract: string, abi: Abi): string[] {
    return abi
        .filter((i): i is Extract<Abi[number], { type: "event" }> => i.type === "event")
        .flatMap((e) => e.inputs.length === 0
            ? [`${contract}.${e.name} (no field)`]
            : e.inputs.map((p, n) => `${contract}.${e.name} #${n} ${p.name}: ${typeOf(p)}${(p as { indexed?: boolean }).indexed ? " indexed" : ""}`));
}

function tableFields(rows: FieldRow[]): string[] {
    return rows.flatMap((r) => r.emitters.map((c) => r.field === "—"
        ? `${c}.${r.event} (no field)`
        : `${c}.${r.event} #${r.position} ${r.field}: ${r.type}`));
}

describe("data: every field an event carries has a row in docs/DATA_LAYER.md, with its reader and its grain", () => {
    const rows = fieldTable(readFileSync(DATA_LAYER, "utf8"));

    it("the table and the compiled events list the same fields, at the same positions, with the same types", () => {
        const compiledFields = TRADE_EMITTERS.flatMap((c) => eventFields(c, compiled(c))).sort();
        expect(tableFields(rows).sort(), "docs/DATA_LAYER.md field table against abi/*.json").toEqual(compiledFields);
    });

    it("the table names no contract outside the trade's emitters", () => {
        expect(rows.flatMap((r) => r.emitters).filter((c) => !TRADE_EMITTERS.includes(c))).toEqual([]);
    });

    it("every row says who reads the field, citing the code, or says no reader was found; and states a grain", () => {
        const bare = rows.filter((r) =>
            !r.grain || !(r.reader.startsWith("no reader found") || /`[\w./-]+\.(ts|tsx|rs|sol):\d+`/.test(r.reader)));
        expect(bare.map((r) => `${r.event}.${r.field}`)).toEqual([]);
    });

    it("the check reads what it claims to: a field added to an event, or one retyped, is caught", () => {
        const added = compiled("FigaroCore").map((i) =>
            i.type === "event" && i.name === "OrderCommitted"
                ? { ...i, inputs: [...i.inputs, { name: "note", type: "bytes32", indexed: false }] }
                : i,
        ) as Abi;
        const retyped = compiled("FigaroBatchVerifier").map((i) =>
            i.type === "event" && i.name === "BatchSettled"
                ? { ...i, inputs: i.inputs.map((p) => (p.name === "positionCount" ? { ...p, type: "uint64" } : p)) }
                : i,
        ) as Abi;
        const documented = new Set(tableFields(rows));
        expect(eventFields("FigaroCore", added).filter((f) => !documented.has(f))).toEqual([
            "FigaroCore.OrderCommitted #10 note: bytes32",
        ]);
        expect(eventFields("FigaroBatchVerifier", retyped).filter((f) => !documented.has(f))).toEqual([
            "FigaroBatchVerifier.BatchSettled #3 positionCount: uint64",
        ]);
    });
});

/** A line pointer written with its symbol, `` `name` `File:line` ``, in the
 *  documents and comments that cite the Core's code. The test opens the file at
 *  that line and requires the symbol there, so a pointer that drifts with an
 *  edit above it is caught. A pointer written without its symbol is not held. */
const SYMBOL_POINTER = /`([A-Za-z_][A-Za-z0-9_]*)` `([A-Za-z0-9_./-]+\.(?:sol|rs|ts|tsx)):(\d+)`/g;

/** The tracked files, each by its path from the root. */
const TRACKED = execFileSync("git", ["ls-files"], { cwd: ROOT, encoding: "utf8" }).split("\n").filter(Boolean);

/** A pointer that names a file by its last segment resolves to the one tracked
 *  file with that name; a name two files share resolves to none. */
const POINTED_FILES: Record<string, string> = (() => {
    const byName = new Map<string, string[]>();
    for (const f of TRACKED) byName.set(path.basename(f), [...(byName.get(path.basename(f)) ?? []), f]);
    return Object.fromEntries([...byName].filter(([, paths]) => paths.length === 1).map(([name, [only]]) => [name, only]));
})();

/** The documents and comments whose symbol pointers are held: docs/*.md
 *  (less the handover, which stands at the commits it names), the docs-site
 *  pages, and the bond figure. */
const POINTING_FILES = [
    ...TRACKED.filter((f) => /^docs\/[^/]+\.md$/.test(f) && f !== "docs/AUDITOR_HANDOVER.md"),
    ...TRACKED.filter((f) => /^docs-site\/site\/.+\.mdx$/.test(f)),
    "frontend/components/figures/LockedFundsStateFigure.tsx",
];

interface SymbolPointer { from: string; symbol: string; file: string; line: number }

function symbolPointers(from: string, text: string): SymbolPointer[] {
    return [...text.matchAll(SYMBOL_POINTER)].map((m) => ({ from, symbol: m[1], file: m[2], line: Number(m[3]) }));
}

/** The pointers whose cited line does not hold the symbol, each as `from: symbol file:line`. */
function strayPointers(pointers: SymbolPointer[], read: (file: string) => string): string[] {
    return pointers
        .filter((p) => {
            const file = p.file.includes("/") ? p.file : POINTED_FILES[p.file];
            if (!file) return true;
            const cited = read(file).split("\n")[p.line - 1] ?? "";
            return !new RegExp(`\\b${p.symbol}\\b`).test(cited);
        })
        .map((p) => `${p.from}: ${p.symbol} ${p.file}:${p.line}`);
}

describe("docs: a line pointer written with its symbol lands on a line that holds the symbol", () => {
    const pointers = POINTING_FILES.flatMap((f) => symbolPointers(f, readFileSync(path.join(ROOT, f), "utf8")));
    const read = (file: string) => readFileSync(path.join(ROOT, file), "utf8");

    it("every such pointer in the batch path's rows and the bond figure lands on its symbol", () => {
        expect(strayPointers(pointers, read)).toEqual([]);
    });

    it("the verification map and the bond figure carry such pointers, into the verifier, the Core, the guest and the relay's client", () => {
        const from = new Set(pointers.map((p) => p.from));
        for (const f of ["docs/VERIFICATION_MAP.md", "frontend/components/figures/LockedFundsStateFigure.tsx"]) expect(from.has(f), f).toBe(true);
        const named = new Set(pointers.map((p) => p.file));
        for (const f of ["FigaroBatchVerifier.sol", "FigaroCore.sol", "kernel.rs", "sdk/src/agent/sequencer.ts"]) {
            expect(named.has(f), f).toBe(true);
        }
    });

    it("the check reads what it claims to: a pointer one line off, or into a file it cannot resolve, is caught", () => {
        const settle = pointers.find((p) => p.symbol === "settleBatch");
        expect(settle, "the settleBatch pointer").toBeDefined();
        const off = { ...settle!, line: settle!.line + 1 };
        expect(strayPointers([off], read)).toEqual([`${off.from}: settleBatch ${off.file}:${off.line}`]);
        expect(strayPointers([{ from: "x", symbol: "settleBatch", file: "Elsewhere.sol", line: 1 }], read)).toEqual([
            "x: settleBatch Elsewhere.sol:1",
        ]);
    });
});
