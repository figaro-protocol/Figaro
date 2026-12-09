/**
 * The `/contracts` page over each state of its reads (the pattern of
 * AppPagesReadStates.test.tsx): the page's view renders with its one hook,
 * `useReleaseCheck`, mocked to each state, and no wallet connected.
 *
 * - Each row state says its sentence: reading, read failed, no code, the
 *   code matches, it differs in its metadata only, it differs, and an address
 *   the deployment record does not name.
 * - A failed read shows the one line that says the network could not be
 *   read, and nothing stands in for the code.
 * - The page never says "verified", "audited", "safe", "secure", "testnet"
 *   or "mainnet", and draws no badge.
 * - With no wallet, the rows render and no prompt to connect stands in for them.
 */
import React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { getAddress, type Hex } from "viem";
import { localhost } from "viem/chains";
import { ABSENT, FAILED, PENDING, present } from "@/lib/shared/networkRead";
import type { ReleaseCandidate } from "@/lib/shared/compareRelease";
import type { ReleaseContract } from "@/lib/shared/releaseCodeFile";
import type { ContractRow, ReleaseCheck } from "@/app/(app)/contracts/_components/useReleaseCheck";
import { CONNECT_PROMPT } from "../lib/__fixtures__/noWallet";
import { CONTRACTS as SCRIPT_CONTRACTS } from "../../../scripts/release-code-lib.mjs";

const m = vi.hoisted(() => ({ check: undefined as unknown }));
vi.mock("wagmi", () => ({
    useAccount: () => ({ address: undefined, isConnected: false, status: "disconnected" as const }),
}));
vi.mock("@/app/(app)/contracts/_components/useReleaseCheck", () => ({
    REPOSITORY: "figaro-protocol/Figaro",
    useReleaseCheck: () => m.check,
}));

import { ContractsView } from "@/app/(app)/contracts/_components/ContractsView";

const A = getAddress("0x00000000000000000000000000000000000c0e01");
const H1 = `0x${"11".repeat(32)}` as Hex;
const H2 = `0x${"22".repeat(32)}` as Hex;
const COMMIT = "a".repeat(40);
const URL1 = `/release-code/${COMMIT}.json`;

const entry: ReleaseContract = {
    name: "FigaroCore", source: "src/core/kernel/FigaroCore.sol", runtimeLength: 100,
    maskedKeccak: H1, executableKeccak: H2, metadata: { cborLength: 51, ipfs: `0x1220${"00".repeat(32)}`, solc: "0.8.39" },
    immutables: [], functions: { "commit()": "0x12345678" },
};
const candidate: ReleaseCandidate = {
    url: URL1,
    file: {
        releaseCommit: COMMIT, about: "", guestKey: null, contracts: { figaroCore: entry },
        build: { command: "forge build --via-ir --ast", solc: "0.8.39", evmVersion: "cancun", optimizer: true, runs: 200, viaIR: true, bytecodeHash: "ipfs" },
    },
};

function row(over: Partial<ContractRow>): ContractRow {
    return { key: "figaroCore", name: "FigaroCore", address: A, noAddress: null, verdict: { state: "reading" }, proxy: PENDING, constants: null, entry: null, ...over };
}

function check(over: Partial<ReleaseCheck> = {}): ReleaseCheck {
    return {
        chain: localhost,
        rpcHost: "127.0.0.1:8545",
        ownEndpoint: false,
        deployment: present({ chainId: 1337, addresses: { figaroCore: A }, programVKey: null, releaseCommit: COMMIT }),
        deploymentSource: "page",
        otherChain: null,
        release: { origin: "site", named: COMMIT, read: present([candidate]), refused: [] },
        expected: ABSENT,
        expectedSource: "/expected/1337.expected.json",
        rows: [],
        outside: [],
        readRepository: () => undefined,
        compareWith: () => undefined,
        giveDeployment: () => undefined,
        giveExpected: () => undefined,
        ...over,
    };
}

const FORBIDDEN = /verified|audited|\bsafe\b|secure|testnet|mainnet/i;
const digests = { length: 100, maskedKeccak: H1, executableKeccak: H2 };

const cases: Record<string, { rows: ContractRow[]; says: RegExp[]; everyFile?: boolean }> = {
    reading: { rows: [row({})], says: [new RegExp(`Reading the code at ${A}…`)] },
    failed: {
        rows: [row({ verdict: { state: "failed" } })],
        says: [new RegExp(`The network could not be read for the code at ${A} \\(read from 127\\.0\\.0\\.1:8545\\), so nothing is shown here\\.`)],
    },
    "no code": { rows: [row({ verdict: { state: "no-code" }, proxy: present({ implementation: H1, admin: H1, beacon: H1 }) })], says: [new RegExp(`No code stands at ${A}\\.`)] },
    match: {
        rows: [row({ verdict: { state: "match", candidate, entry, digests }, proxy: present({ implementation: `0x${"00".repeat(32)}`, admin: `0x${"00".repeat(32)}`, beacon: `0x${"00".repeat(32)}` }), entry })],
        says: [
            new RegExp(`With its constants set to zero, the code at ${A} hashes to ${H1}\\. The file at ${URL1} gives ${H1} for FigaroCore\\.`),
            /Proxy storage locations: implementation, admin and beacon all read zero\./,
            /The release's FigaroCore declares these functions\./,
            new RegExp(`The read this row made: cast code ${A} --rpc-url \\$RPC`),
        ],
    },
    "metadata only": {
        rows: [row({ verdict: { state: "metadata-only", candidate, entry, digests: { ...digests, maskedKeccak: H2 } } })],
        says: [/Apart from its metadata tail and its constants, the code is the release's\. The constants are listed below\. The metadata names a different metadata file: other source text, comments or settings\./],
    },
    differs: {
        rows: [row({ verdict: { state: "differs", against: [{ candidate, entry, length: 99, digests: null }] } })],
        says: [new RegExp(`The code at ${A} is 99 bytes long\\. The file at ${URL1} gives 100 bytes for FigaroCore\\.`)],
    },
    "differs, the deployment record naming no release": {
        rows: [row({ verdict: { state: "differs", against: [{ candidate, entry, length: 100, digests: { ...digests, maskedKeccak: H2 } }] } })],
        everyFile: true,
        says: [
            /This deployment record names no release commit, and no release file this site carries matches\./,
            new RegExp(`hashes to ${H2}\\. The file at ${URL1} gives ${H1} for FigaroCore\\.`),
        ],
    },
    "no address, stated": { rows: [row({ address: null, noAddress: "stated" })], says: [/The deployment record names no address for FigaroCore, as the expectations state\./] },
    "no address, disagreeing": {
        rows: [row({ address: null, noAddress: "disagree" })],
        says: [/The deployment record names no address for FigaroCore, and the expected-values file does not state it absent: the deployment record and the expected-values file disagree\./],
    },
};

describe("the /contracts page, with no wallet connected", () => {
    beforeEach(() => { m.check = check(); });

    for (const [name, c] of Object.entries(cases)) {
        it(`says the row's state: ${name}`, () => {
            m.check = check({
                rows: c.rows,
                ...(c.everyFile ? { release: { origin: "site", named: null, read: present([candidate]), refused: [] } } : {}),
            });
            const { container } = render(<ContractsView />);
            const text = (container.textContent ?? "").replace(/\s+/g, " ");
            for (const sentence of c.says) expect(text).toMatch(sentence);
            expect(text).not.toMatch(FORBIDDEN);
            expect(text).not.toMatch(CONNECT_PROMPT);
            expect(container.querySelector("svg, img")).toBeNull();
        });
    }

    // Fails if a hash, a length or a stand-in shows where the read failed.
    it("shows nothing for a failed read but the line that says so", () => {
        m.check = check({ rows: [row({ verdict: { state: "failed" } })] });
        render(<ContractsView />);
        const r = screen.getByTestId("contracts-row-figaroCore");
        expect(r.textContent).not.toMatch(/0x[0-9a-f]{64}|bytes|same|differs|Reading/);
    });

    it("says the site carries no release file, and still offers the repository and another file", () => {
        m.check = check({ release: { origin: "site", named: null, read: ABSENT, refused: [] } });
        render(<ContractsView />);
        expect(screen.getByTestId("contracts-release-absent").textContent).toBe("This site carries no release file to compare with.");
        expect(screen.getByRole("button", { name: "Read the file from the repository" })).toBeTruthy();
        expect(screen.getByRole("button", { name: "Compare with another file" })).toBeTruthy();
    });

    it("says there is no address to read when the page's deployment is not listed, and offers a deployment record", () => {
        m.check = check({ deployment: ABSENT });
        render(<ContractsView />);
        expect(screen.getByTestId("contracts-no-deployment").textContent)
            .toBe("This page's address names a deployment this site does not list, so there is no address to read until you give a deployment record.");
        expect(screen.getByRole("button", { name: "Read this deployment" })).toBeTruthy();
    });

    it("shows the failed release read as the network line, never as no file", () => {
        m.check = check({ release: { origin: "site", named: COMMIT, read: FAILED, refused: [] } });
        render(<ContractsView />);
        expect(screen.getByTestId("contracts-release-failed").textContent).toMatch(/The network could not be read for the release file/);
        expect(screen.queryByTestId("contracts-release-absent")).toBeNull();
    });

    it("names the endpoint it reads, and the five steps that depend on neither this site nor its file", () => {
        render(<ContractsView />);
        const own = screen.getByTestId("contracts-own-check");
        expect(own.querySelectorAll("li")).toHaveLength(5);
        expect(own.textContent).toMatch(/through the site's endpoint, 127\.0\.0\.1:8545/);
        expect(screen.getByTestId("contracts-limits").textContent).toMatch(/Nothing on this page checks the page\./);
    });
});

describe("the page's own deployment", () => {
    // Fails if the page leaves out a contract the release-code scripts build.
    it("gathers an address for every record key the scripts build", async () => {
        vi.resetModules();
        vi.doUnmock("@/app/(app)/contracts/_components/useReleaseCheck");
        vi.stubEnv("NEXT_PUBLIC_FIGARO_CORE", "0x0000000000000000000000000000000000000001");
        const keys = Object.keys(SCRIPT_CONTRACTS);
        const envOf: Record<string, string> = {
            attestationCoordinator: "NEXT_PUBLIC_ATTESTATION_COORDINATOR", keyRegistry: "NEXT_PUBLIC_KEY_REGISTRY",
            membersRegistry: "NEXT_PUBLIC_MEMBERS_REGISTRY", florinToken: "NEXT_PUBLIC_FLORIN_TOKEN_ADDRESS",
            usageCounter: "NEXT_PUBLIC_USAGE_COUNTER", rpgfMinter: "NEXT_PUBLIC_RPGF_MINTER", batchVerifier: "NEXT_PUBLIC_BATCH_VERIFIER",
            witnessSwapAndCommitCoordinator: "NEXT_PUBLIC_WITNESS_SWAP_AND_COMMIT_COORDINATOR",
        };
        keys.filter((k) => k !== "figaroCore").forEach((k, i) => vi.stubEnv(envOf[k], `0x${(i + 2).toString(16).padStart(40, "0")}`));
        const { pageDeploymentInput } = await import("@/app/(app)/contracts/_components/pageDeployment");
        const d = pageDeploymentInput();
        expect(Object.keys(d?.addresses ?? {}).sort()).toEqual([...keys].sort());
        vi.unstubAllEnvs();
    });
});
