/**
 * The one fold of the list of keys' `Registered` and `DepositWithdrawn`
 * streams (`keyRegistryRows`): the clauses, the registered agreements and the
 * process designs each take their rows from it and only rename the key.
 */
import { describe, expect, it } from "vitest";
import { encodeAbiParameters, encodeEventTopics, type Hex, type Log } from "viem";
import { AGREEMENT_KIND, CLAUSE_KIND, KEY_REGISTRY_ABI } from "@figaro-protocol/sdk";
import { keyRegistryRows } from "@/lib/registries/registryEventScan";
import { registeredLog } from "../support/registeredLog";

const OWNER: Hex = `0x${"5e".repeat(20)}`;
const KEY_A: Hex = `0x${"aA".repeat(32)}`;
const KEY_B: Hex = `0x${"bb".repeat(32)}`;
const TX: Hex = `0x${"77".repeat(32)}`;

const registered = (kind: Hex, key: Hex, blockNumber: bigint, transactionHash: Hex | null = TX) =>
    ({ ...registeredLog({ kind, key, contentURI: `ipfs://${key.slice(2, 6)}`, registeredBy: OWNER }), blockNumber, logIndex: 0, transactionHash }) as unknown as Log;
const withdrawn = (kind: Hex, key: Hex, blockNumber: bigint) => ({
    topics: encodeEventTopics({ abi: KEY_REGISTRY_ABI, eventName: "DepositWithdrawn", args: { kind, key, registeredBy: OWNER } }),
    data: encodeAbiParameters([{ type: "uint256" }], [1n]),
    blockNumber, logIndex: 0, transactionHash: TX,
}) as unknown as Log;

describe("keyRegistryRows", () => {
    it("gives each registration of the kind, the most recent block first, flagged when its stake was withdrawn", () => {
        const rows = keyRegistryRows(
            [registered(CLAUSE_KIND, KEY_A, 10n), registered(CLAUSE_KIND, KEY_B, 30n, null), registered(AGREEMENT_KIND, KEY_B, 20n)],
            // The withdrawal names the key in another letter case than the registration reads it in.
            [withdrawn(CLAUSE_KIND, KEY_A.toLowerCase() as Hex, 40n), withdrawn(AGREEMENT_KIND, KEY_B, 50n)],
            CLAUSE_KIND,
        );
        expect(rows).toEqual([
            { key: KEY_B, registeredBy: expect.any(String), contentURI: "ipfs://bbbb", blockNumber: 30n, transactionHash: "0x", stakeWithdrawn: false },
            { key: expect.any(String), registeredBy: expect.any(String), contentURI: "ipfs://aAaA", blockNumber: 10n, transactionHash: TX, stakeWithdrawn: true },
        ]);
        expect(rows[1]!.key.toLowerCase()).toBe(KEY_A.toLowerCase());
        expect(rows.every((r) => r.registeredBy.toLowerCase() === OWNER)).toBe(true);
    });

    it("reads no entry of another kind", () => {
        expect(keyRegistryRows([registered(AGREEMENT_KIND, KEY_A, 10n)], [], CLAUSE_KIND)).toEqual([]);
    });
});
