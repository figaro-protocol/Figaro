import { describe, it, expect, vi } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { writeHarvestedFixture } from "./harvest.js";
import {
    maxOrdersResolvableForGasLimit,
    resolveExecutionGasForOrders,
    resolveStateGasForOrders,
    TRANSACTION_GAS_CAP,
    STATE_GAS_PER_NEW_STORAGE_ENTRY,
    maxCommitsLandableForGasLimit,
    maxCommitsLandableInOneBlock,
    maxOrdersResolvablePerProcess,
    readProcessResolveCapacity,
    assertOrderFitsResolveCap,
    type ResolveCapReader,
} from "../src/gasCeilings.js";

const MAINNET_GAS_LIMIT = 30_000_000n;
const ZERO_PROCESS_ID = `0x${"0".repeat(64)}` as `0x${string}`;
const PROCESS_ID = `0x${"ab".repeat(32)}` as `0x${string}`;
const CORE = `0x${"11".repeat(20)}` as `0x${string}`;

/** Stub client: a process with `activeOrderCount` on a chain with `gasLimit`. */
function stubClient(activeOrderCount: bigint, gasLimit: bigint): ResolveCapReader {
    return {
        getBlock: vi.fn(async () => ({ gasLimit })),
        readContract: vi.fn(async () => [
            `0x${"22".repeat(20)}`,
            `0x${"33".repeat(20)}`,
            123n,
            activeOrderCount,
        ]),
    };
}

// The resolve over n orders with every payee at a zero balance, written out
// here so the test does not borrow the SDK's own arithmetic: its execution gas
// (the receipt line and its memory) and its state gas (a new storage slot for
// each order's seller and one for the buyer, EIP-8037).
const execution = (n: number) => 73_000n + 30_000n * BigInt(n) + (23n * BigInt(n)) ** 2n / 512n;
const state = (n: number) => 97_920n * BigInt(n + 1);
const blockBudget = (gasLimit: bigint) => (gasLimit * 95n) / 100n;
const UNCAPPED = 1n << 62n;
/** A process of n orders fits both limits of one transaction. */
const fitsBothLimits = (n: number, gasLimit: bigint, cap: bigint = TRANSACTION_GAS_CAP) =>
    execution(n) <= cap && execution(n) + state(n) <= blockBudget(gasLimit);
/** A block leg that leaves state gas out. */
const fitsWithoutStateGas = (n: number, gasLimit: bigint, cap: bigint = TRANSACTION_GAS_CAP) =>
    execution(n) <= cap && execution(n) <= blockBudget(gasLimit);

describe("maxOrdersResolvableForGasLimit", () => {
    it("counts 97,920 state gas for each new storage slot (EIP-8037)", () => {
        expect(STATE_GAS_PER_NEW_STORAGE_ENTRY).toBe(97_920n);
        expect(TRANSACTION_GAS_CAP).toBe(16_777_216n);
    });

    it("holds a process of the cap's size, every payee at zero balance, under both limits, and not one more", () => {
        const cases: Array<[bigint, bigint]> = [
            [199_000_000n, TRANSACTION_GAS_CAP],
            [74_024_478n, TRANSACTION_GAS_CAP],
            [60_000_000n, TRANSACTION_GAS_CAP],
            [MAINNET_GAS_LIMIT, TRANSACTION_GAS_CAP],
            [10_000_000n, TRANSACTION_GAS_CAP],
            [199_000_000n, UNCAPPED],
            [MAINNET_GAS_LIMIT, UNCAPPED],
        ];
        for (const [gasLimit, cap] of cases) {
            const n = maxOrdersResolvableForGasLimit(gasLimit, cap);
            expect(n).toBeGreaterThan(0);
            expect(fitsBothLimits(n, gasLimit, cap)).toBe(true);
            expect(fitsBothLimits(n + 1, gasLimit, cap)).toBe(false);
        }
    });

    it("on a large block the execution leg binds: 546 orders under 2^24", () => {
        // 73k + 30k·N + (23·N)²/512 ≤ 2^24 at N = 546; the state gas,
        // 97,920 × 547, fits beside it in 199M × 95%.
        expect(maxOrdersResolvableForGasLimit(199_000_000n)).toBe(546);
        expect(execution(546) <= TRANSACTION_GAS_CAP && execution(547) > TRANSACTION_GAS_CAP).toBe(true);
        // The smallest block on which the execution leg binds.
        expect(maxOrdersResolvableForGasLimit(74_024_478n)).toBe(546);
        expect(maxOrdersResolvableForGasLimit(74_024_477n)).toBe(545);
    });

    it("on a smaller block the block leg, state gas included, binds", () => {
        // 73k + 30k·N + (23·N)²/512 + 97,920·(N + 1) ≤ 30M × 95% at N = 221.
        expect(maxOrdersResolvableForGasLimit(MAINNET_GAS_LIMIT)).toBe(221);
        expect(maxOrdersResolvableForGasLimit(60_000_000n)).toBe(442);
        expect(maxOrdersResolvableForGasLimit(10_000_000n)).toBe(72);
    });

    it("refuses a count that a block leg without state gas admits", () => {
        // On a 30M block the execution gas of 546 orders fits 95% of it; with
        // their 547 new storage slots it does not.
        expect(fitsWithoutStateGas(546, MAINNET_GAS_LIMIT)).toBe(true);
        expect(fitsBothLimits(546, MAINNET_GAS_LIMIT)).toBe(false);
        expect(maxOrdersResolvableForGasLimit(MAINNET_GAS_LIMIT)).toBeLessThan(546);
        // On a 10M block execution alone admits 310 orders; with state gas, 72.
        expect(fitsWithoutStateGas(310, 10_000_000n)).toBe(true);
        expect(fitsBothLimits(310, 10_000_000n)).toBe(false);
        expect(maxOrdersResolvableForGasLimit(10_000_000n)).toBe(72);
    });

    it("scales with the chain's gas limit on a chain without the cap", () => {
        expect(maxOrdersResolvableForGasLimit(MAINNET_GAS_LIMIT, UNCAPPED)).toBe(221);
        expect(maxOrdersResolvableForGasLimit(60_000_000n, UNCAPPED)).toBe(442);
        expect(maxOrdersResolvableForGasLimit(199_000_000n, UNCAPPED)).toBe(1459);
        // A block smaller than the cap needs is the bound.
        expect(maxOrdersResolvableForGasLimit(10_000_000n)).toBe(maxOrdersResolvableForGasLimit(10_000_000n, UNCAPPED));
    });

    it("carries the memory the resolve expands into, quadratic in the orders", () => {
        // The receipt line alone (73k + 30k·N) admits 556 under 2^24; the
        // resolve's memory, (23·N)²/512, takes ten of them back.
        expect((TRANSACTION_GAS_CAP - 73_000n) / 30_000n).toBe(556n);
        expect(maxOrdersResolvableForGasLimit(199_000_000n)).toBe(546);
    });

    it("returns 0 when the budget cannot cover one order's execution and state gas", () => {
        expect(maxOrdersResolvableForGasLimit(30_000n)).toBe(0);
        // One order: 103,001 execution gas and 195,840 state gas, under 95% of the block.
        expect(maxOrdersResolvableForGasLimit(314_569n)).toBe(0);
        expect(maxOrdersResolvableForGasLimit(314_570n)).toBe(1);
    });
});

describe("maxOrdersResolvableForGasLimit — the edges of each check", () => {
    // This block holds twenty orders, so its leg binds in none of the caps below.
    const LARGE_BLOCK = 3_000_000n;

    it("admits the count whose execution gas equals the cap exactly", () => {
        const cap = resolveExecutionGasForOrders(10n);
        expect(maxOrdersResolvableForGasLimit(LARGE_BLOCK, cap)).toBe(10);
        expect(maxOrdersResolvableForGasLimit(LARGE_BLOCK, cap - 1n)).toBe(9);
    });

    it("a cap five gas past ten orders' receipt line holds nine orders, the memory taking the tenth", () => {
        // 73,000 fixed and 30,000 for each of ten orders, plus 5: the ten
        // orders' memory, 103 gas, does not fit, and nine orders do.
        expect(maxOrdersResolvableForGasLimit(LARGE_BLOCK, 73_000n + 300_000n + 5n)).toBe(9);
    });

    it("a block budget at ten orders' line exactly holds nine orders, the memory taking the tenth", () => {
        // 95% of 1,526,443 is 1,450,120: 73,000 fixed, eleven new storage
        // entries at 97,920 and ten orders at 30,000, with nothing left for
        // the ten orders' memory.
        expect(maxOrdersResolvableForGasLimit(1_526_443n)).toBe(9);
    });
});

describe("maxCommitsLandableForGasLimit", () => {
    it("derives the per-block commit landing rate", () => {
        // 30M × 95% ÷ 383k = 74
        expect(maxCommitsLandableForGasLimit(MAINNET_GAS_LIMIT)).toBe(74);
    });
});

describe("maxCommitsLandableInOneBlock", () => {
    it("reads the live block gas limit and derives the landing rate from it", async () => {
        const client = stubClient(0n, MAINNET_GAS_LIMIT);
        await expect(maxCommitsLandableInOneBlock(client)).resolves.toBe(74);
        expect(client.getBlock).toHaveBeenCalledWith({ blockTag: "latest" });
        // 60M × 95% ÷ 383k = 148: the figure follows the chain, never a literal.
        await expect(maxCommitsLandableInOneBlock(stubClient(0n, 60_000_000n))).resolves.toBe(148);
    });
});

describe("maxOrdersResolvablePerProcess", () => {
    it("reads the live block gas limit", async () => {
        const client = stubClient(0n, MAINNET_GAS_LIMIT);
        await expect(maxOrdersResolvablePerProcess(client)).resolves.toBe(221);
        expect(client.getBlock).toHaveBeenCalledWith({ blockTag: "latest" });
    });
});

describe("readProcessResolveCapacity", () => {
    it("combines FigaroCore's activeOrderCount with the chain ceiling", async () => {
        const client = stubClient(200n, MAINNET_GAS_LIMIT);
        const capacity = await readProcessResolveCapacity(client, CORE, PROCESS_ID);
        expect(capacity).toEqual({ activeOrderCount: 200, cap: 221, remaining: 21 });
        expect(client.readContract).toHaveBeenCalledWith(
            expect.objectContaining({ address: CORE, functionName: "processes", args: [PROCESS_ID] }),
        );
    });

    it("floors remaining at 0 for a process already past the cap", async () => {
        const capacity = await readProcessResolveCapacity(
            stubClient(2000n, MAINNET_GAS_LIMIT), CORE, PROCESS_ID,
        );
        expect(capacity.remaining).toBe(0);
    });
});

describe("assertOrderFitsResolveCap", () => {
    it("passes a root commitment (zero processId) without touching the chain", async () => {
        const client = stubClient(0n, MAINNET_GAS_LIMIT);
        await expect(assertOrderFitsResolveCap(client, CORE, ZERO_PROCESS_ID)).resolves.toBeUndefined();
        expect(client.readContract).not.toHaveBeenCalled();
        expect(client.getBlock).not.toHaveBeenCalled();
    });

    it("passes a sub-order into a process below the ceiling", async () => {
        const client = stubClient(10n, MAINNET_GAS_LIMIT);
        await expect(assertOrderFitsResolveCap(client, CORE, PROCESS_ID)).resolves.toBeUndefined();
    });

    it("passes the LAST order that still fits (activeOrderCount + 1 === cap)", async () => {
        const client = stubClient(220n, MAINNET_GAS_LIMIT);
        await expect(assertOrderFitsResolveCap(client, CORE, PROCESS_ID)).resolves.toBeUndefined();
    });

    it("refuses the order that would make the process unresolvable", async () => {
        const client = stubClient(221n, MAINNET_GAS_LIMIT);
        await expect(assertOrderFitsResolveCap(client, CORE, PROCESS_ID)).rejects.toThrow(
            /permanently unresolvable/,
        );
    });

    it("names the ceiling as the SDK's own estimate, never as a limit the chain enforces", async () => {
        const client = stubClient(221n, MAINNET_GAS_LIMIT);
        const error = await assertOrderFitsResolveCap(client, CORE, PROCESS_ID).catch((e: Error) => e);
        expect(error).toBeInstanceOf(Error);
        expect((error as Error).message).not.toMatch(/this chain resolves/);
        expect((error as Error).message).toMatch(/the SDK's own estimate/);
    });
});

// The resolve model's memory term and its state gas live in two copies: the SDK's ceiling and the Foundry test that
// measures it at the published cap. Each is read from its source, so a figure changed on one side
// fails here, in CI, before the cap it publishes drifts from what was measured.
describe("the resolve memory and state gas constants, SDK and Foundry in lockstep", () => {
    const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
    const read = (rel: string) => readFileSync(path.join(repo, rel), "utf8");
    const constant = (src: string, name: string): string => {
        const m = src.match(new RegExp(`\\b${name}\\s*=\\s*(\\d[\\d_]*)n?\\s*;`));
        if (!m) throw new Error(`${name} not found`);
        return m[1].replace(/_/g, "");
    };
    const sdk = read("sdk/src/gasCeilings.ts");
    const forge = read("test/core/kernel/GasCeilingTest.t.sol");
    for (const name of ["RESOLVE_MEMORY_WORDS_PER_ORDER", "RESOLVE_MEMORY_QUADRATIC_DIVISOR", "STATE_GAS_PER_NEW_STORAGE_ENTRY"]) {
        it(`${name} is the same in sdk/src/gasCeilings.ts and GasCeilingTest.t.sol`, () => {
            expect(constant(sdk, name)).toBe(constant(forge, name));
        });
    }
});

describe("a chain without the transaction cap passes its own figure", () => {
    const uncapped = 1n << 62n;

    it("readProcessResolveCapacity derives the ceiling under the caller's cap", async () => {
        const capacity = await readProcessResolveCapacity(stubClient(1000n, 199_000_000n), CORE, PROCESS_ID, uncapped);
        expect(capacity).toEqual({ activeOrderCount: 1000, cap: 1459, remaining: 459 });
    });

    it("maxOrdersResolvablePerProcess derives the ceiling under the caller's cap", async () => {
        await expect(maxOrdersResolvablePerProcess(stubClient(0n, 199_000_000n), uncapped)).resolves.toBe(1459);
    });

    it("assertOrderFitsResolveCap admits past the default cap under the caller's own", async () => {
        const client = stubClient(900n, 199_000_000n);
        await expect(assertOrderFitsResolveCap(client, CORE, PROCESS_ID)).rejects.toThrow(/permanently unresolvable/);
        await expect(assertOrderFitsResolveCap(client, CORE, PROCESS_ID, uncapped)).resolves.toBeUndefined();
    });
});

// ── The fixture Foundry reads: the SDK's published caps and its gas model ──
//
// `test/core/kernel/GasCeilingTest.t.sol` resolves a process of the cap the
// SDK publishes through the real FigaroCore and holds it under 2^24, and checks
// each cap against the SDK's own execution and state gas at the cap and one
// past it. The numbers are this module's functions' outputs, written to
// `test/fixtures/gas-ceiling-vectors.json` on `HARVEST_GAS_CEILING_VECTORS=1`;
// otherwise this test fails when the SDK no longer reproduces the file.
const GAS_CEILING_FIXTURE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../test/fixtures/gas-ceiling-vectors.json");
const FIXTURE_GAS_LIMITS = [199_000_000n, 74_024_478n, 74_024_477n, 60_000_000n, 30_000_000n, 10_000_000n];

function gasCeilingVectors() {
    return {
        transactionGasCap: TRANSACTION_GAS_CAP.toString(),
        resolveCaps: FIXTURE_GAS_LIMITS.map((gasLimit) => {
            const cap = BigInt(maxOrdersResolvableForGasLimit(gasLimit));
            return {
                gasLimit: gasLimit.toString(),
                cap: cap.toString(),
                executionGasAtCap: resolveExecutionGasForOrders(cap).toString(),
                stateGasAtCap: resolveStateGasForOrders(cap).toString(),
                executionGasPastCap: resolveExecutionGasForOrders(cap + 1n).toString(),
                stateGasPastCap: resolveStateGasForOrders(cap + 1n).toString(),
            };
        }),
    };
}

describe("the gas-ceiling fixture Foundry reads", () => {
    const text = `${JSON.stringify(gasCeilingVectors(), null, 4)}\n`;
    if (process.env.HARVEST_GAS_CEILING_VECTORS === "1") {
        it("regenerates test/fixtures/gas-ceiling-vectors.json", () => {
            writeHarvestedFixture(GAS_CEILING_FIXTURE, text);
        });
        return;
    }
    it("the SDK still reproduces test/fixtures/gas-ceiling-vectors.json", () => {
        expect(readFileSync(GAS_CEILING_FIXTURE, "utf8")).toBe(text);
    });
});
