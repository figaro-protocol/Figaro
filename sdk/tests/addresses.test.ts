/**
 * addressesFromDeploymentRecord — the deployment-record→FigaroAddresses map.
 *
 * The published record's vocabulary (`figaroCore`, `tokenAddress`) is not
 * the SDK's (`core`, `token`); this is the one place they meet. A record
 * spread verbatim must NOT silently half-work, and extra record keys
 * (coordinators, routers, governance tokens) must not leak through.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { addressesFromDeploymentRecord, type FigaroDeploymentRecord } from "../src/index.js";
import { CHAIN_ID } from "./parties.js";

/** The repository's real Sepolia deployment record. */
const SEPOLIA = JSON.parse(readFileSync(path.resolve(__dirname, "../../deployments/11155111.json"), "utf8")) as Record<string, unknown>;

/** The record's vocabulary -> the SDK's, for every key that names a contract
 *  the SDK addresses. */
const VOCABULARY: Record<string, string> = {
    figaroCore: "core", tokenAddress: "token", attestationCoordinator: "attestationCoordinator",
    keyRegistry: "keyRegistry", membersRegistry: "membersRegistry",
    batchVerifier: "batchVerifier", retiredBatchVerifiers: "retiredBatchVerifiers",
    witnessSwapAndCommitCoordinator: "witnessSwapAndCommitCoordinator", daoTreasury: "daoTreasury",
};
/** The record's keys that name no address the SDK maps. */
const NOT_ADDRESSES = ["chainId", "programVKey", "deploymentBlock", "releaseCommit"];
/** What the deploy did not deploy, which the record never names: an outside
 *  contract is read from the chain (a coordinator states its router and
 *  Permit2), and a reader brings its own endpoint. */
const NEVER_IN_THE_RECORD = ["permit2", "swapRouter", "swapQuoter", "multisender", "rpcUrl"];
/** The live Sepolia record was written by a deployment made before the one
 *  list of keys: it names three registries the SDK no longer maps, and its
 *  next deploy writes `keyRegistry` in their place. */
const BEFORE_THE_ONE_LIST = ["clauseRegistry", "processRegistry", "agreementRegistry"];
/** It also names three contracts this tree does not build; its next deploy
 *  writes no such key. */
const NOT_BUILT_HERE = ["florinToken", "usageCounter", "rpgfMinter"];

const RECORD = {
    chainId: CHAIN_ID,
    figaroCore: "0x1b788bD14e2798479f5d984B8B7f9Dd653720Bc7",
    tokenAddress: "0x2C2a169Fb5aD5364205FE77DbbcFA24744c200b2",
    attestationCoordinator: "0xc66312DDc3CFe8e224C1904d05170226D650F159",
    keyRegistry: "0x33599bF469bE8cB082919a22b6efFC46bD00F0Ba",
    membersRegistry: "0x6FbDc4b41Bc30713F08A4c82350e203934E97D3e",
    witnessSwapAndCommitCoordinator: "0x67F046CAfa8Bd95d84AF7c5Dfc7F67966C2B20DF",
    batchVerifier: "0x17e331C83621abB5702735c992a2FCB769DC51C7",
    daoTreasury: "0xA683d1B0Ba731A3993397706579DF152671E2d7E",
} as const;

describe("addressesFromDeploymentRecord — the real Sepolia record", () => {
    it("every key of deployments/11155111.json is mapped or named as no SDK address", () => {
        for (const key of Object.keys(SEPOLIA)) {
            expect(key in VOCABULARY || NOT_ADDRESSES.includes(key) || BEFORE_THE_ONE_LIST.includes(key) || NOT_BUILT_HERE.includes(key), `deployments/11155111.json: ${key}`).toBe(true);
        }
    });

    it("names no contract the deploy did not deploy and no endpoint", () => {
        for (const key of NEVER_IN_THE_RECORD) expect(key in SEPOLIA, `deployments/11155111.json: ${key}`).toBe(false);
    });

    it("maps each address the record carries, and nothing it lacks", () => {
        const addresses = addressesFromDeploymentRecord(SEPOLIA as unknown as FigaroDeploymentRecord);
        const expected = Object.fromEntries(Object.entries(VOCABULARY)
            .filter(([recordKey]) => SEPOLIA[recordKey] !== undefined)
            .map(([recordKey, sdkKey]) => [sdkKey, SEPOLIA[recordKey]]));
        expect(addresses).toEqual(expected);
        // The record names no deployment-wide token: a process's token is the
        // parties' choice, signed in each commitment.
        expect("tokenAddress" in SEPOLIA).toBe(false);
        expect("token" in addresses).toBe(false);
    });
});

describe("addressesFromDeploymentRecord", () => {
    it("maps the published record vocabulary onto FigaroAddresses", () => {
        const addresses = addressesFromDeploymentRecord(RECORD);
        expect(addresses).toEqual({
            core: RECORD.figaroCore,
            token: RECORD.tokenAddress,
            attestationCoordinator: RECORD.attestationCoordinator,
            keyRegistry: RECORD.keyRegistry,
            membersRegistry: RECORD.membersRegistry,
            witnessSwapAndCommitCoordinator: RECORD.witnessSwapAndCommitCoordinator,
            batchVerifier: RECORD.batchVerifier,
            daoTreasury: RECORD.daoTreasury,
        });
        // Extra record keys not in FigaroDeploymentRecord (chainId, …) never leak.
        expect("chainId" in addresses).toBe(false);
        // A record written before the deploy stopped naming outside contracts
        // passes none of them through.
        const older = addressesFromDeploymentRecord({ ...RECORD, permit2: RECORD.figaroCore, swapRouter: RECORD.figaroCore } as FigaroDeploymentRecord);
        for (const key of NEVER_IN_THE_RECORD) expect(key in older, key).toBe(false);
        expect("figaroCore" in addresses).toBe(false);
    });

    it("keeps absent optional entries absent rather than undefined-valued", () => {
        const addresses = addressesFromDeploymentRecord({ figaroCore: RECORD.figaroCore });
        expect(addresses).toEqual({ core: RECORD.figaroCore });
        expect("token" in addresses).toBe(false);
        expect("keyRegistry" in addresses).toBe(false);
        expect("batchVerifier" in addresses).toBe(false);
        expect("witnessSwapAndCommitCoordinator" in addresses).toBe(false);
        expect("daoTreasury" in addresses).toBe(false);
    });

    it("passes through each optional deployment-record key present, one at a time", () => {
        expect(addressesFromDeploymentRecord({ figaroCore: RECORD.figaroCore, keyRegistry: RECORD.keyRegistry }))
            .toEqual({ core: RECORD.figaroCore, keyRegistry: RECORD.keyRegistry });
        expect(addressesFromDeploymentRecord({ figaroCore: RECORD.figaroCore, batchVerifier: RECORD.batchVerifier }))
            .toEqual({ core: RECORD.figaroCore, batchVerifier: RECORD.batchVerifier });
        expect(addressesFromDeploymentRecord({
            figaroCore: RECORD.figaroCore,
            witnessSwapAndCommitCoordinator: RECORD.witnessSwapAndCommitCoordinator,
        })).toEqual({ core: RECORD.figaroCore, witnessSwapAndCommitCoordinator: RECORD.witnessSwapAndCommitCoordinator });
        expect(addressesFromDeploymentRecord({ figaroCore: RECORD.figaroCore, daoTreasury: RECORD.daoTreasury }))
            .toEqual({ core: RECORD.figaroCore, daoTreasury: RECORD.daoTreasury });
        // The verifiers a redeploy replaced pass through; an empty list is absent.
        expect(addressesFromDeploymentRecord({ figaroCore: RECORD.figaroCore, retiredBatchVerifiers: [RECORD.batchVerifier] }))
            .toEqual({ core: RECORD.figaroCore, retiredBatchVerifiers: [RECORD.batchVerifier] });
        expect(addressesFromDeploymentRecord({ figaroCore: RECORD.figaroCore, retiredBatchVerifiers: [] }))
            .toEqual({ core: RECORD.figaroCore });
    });

    it("throws on a record with no FigaroCore address — never a silent half-map", () => {
        expect(() => addressesFromDeploymentRecord({} as never))
            .toThrow(/figaroCore/);
    });
});
