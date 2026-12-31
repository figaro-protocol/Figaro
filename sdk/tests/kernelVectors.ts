/**
 * `test/fixtures/kernel-transition-vectors.json`, read once for the SDK's
 * tests: six scenarios `KernelTransitionVectorsTest` ran through the live
 * `FigaroCore`, with every order as committed, every party's total deposit
 * and payout, and each process's final state as `processes(id)` answered it.
 * Every number in the file is a decimal string.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import type { Address, Hex } from "../src/types.js";

export interface KernelOrder {
    /** The process id the commitment was signed with: zero for a root. */
    commitmentProcessId: Hex;
    /** The process id `commit` returned. */
    processId: Hex;
    orderHash: Hex;
    buyer: Address;
    seller: Address;
    token: Address;
    payment: string;
    runningTotal: string;
    checkoutHash: Hex;
    salt: string;
    commitDeadline: string;
}
export interface KernelParty { address: Address; deposit: string; payout: string }
export interface KernelProcess { processId: Hex; runningTotal: string; activeOrderCount: string }
export interface KernelScenario {
    name: string;
    resolved: boolean;
    orders: KernelOrder[];
    parties: KernelParty[];
    processes: KernelProcess[];
}

const FIXTURE = path.resolve(__dirname, "..", "..", "test", "fixtures", "kernel-transition-vectors.json");
const vectors = JSON.parse(readFileSync(FIXTURE, "utf8")) as Record<string, unknown>;

/** The entries `<prefix>0`, `<prefix>1`, … of a scenario, `count` of them. */
const listed = <T>(s: Record<string, unknown>, prefix: string, count: unknown): T[] =>
    Array.from({ length: Number(count) }, (_, i) => s[`${prefix}${i}`] as T);

/** How many scenarios the file says it holds. */
export const KERNEL_SCENARIO_COUNT = Number(vectors.scenarioCount);

/** Every scenario the file holds. */
export const KERNEL_SCENARIOS: KernelScenario[] = Object.keys(vectors)
    .filter((k) => /^s\d+$/.test(k))
    .map((k) => vectors[k] as Record<string, unknown>)
    .map((s) => ({
        name: s.name as string,
        resolved: s.resolve === "true",
        orders: listed<KernelOrder>(s, "o", s.orderCount),
        parties: listed<KernelParty>(s, "p", s.partyCount),
        processes: listed<KernelProcess>(s, "pr", s.processCount),
    }));
