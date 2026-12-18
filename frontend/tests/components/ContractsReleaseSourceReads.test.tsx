/**
 * The `/contracts` page's release reads: which release files `useReleaseCheck`
 * requests, from which origin, and what it makes of each answer. The page's
 * deployment is mocked and names no address, so no chain read is made; fetch
 * answers from a table of URLs and records every request.
 *
 * - The site: the index `/release-code/releases.json` is always read, and only
 *   a file it lists is requested. A deployment record that names a release
 *   commit is held to `<commit>.json` when listed, and reads as absent with
 *   no request when not listed.
 * - The repository, with a named commit: that commit's file, from
 *   raw.githubusercontent.com.
 * - A given URL: fetched as given.
 * - An index whose `files` is not a list of `<commit>.json` names is refused
 *   with a stated problem; an index the site answers 404 for is absent.
 */
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DeploymentInput } from "@/lib/shared/compareRelease";
import type { CodeReader } from "@/lib/shared/readDeployedCode";

const m = vi.hoisted(() => ({ deployment: null as DeploymentInput | null }));
vi.mock("@/app/(app)/contracts/_components/pageDeployment", () => ({ pageDeploymentInput: () => m.deployment }));

import { useReleaseCheck } from "@/app/(app)/contracts/_components/useReleaseCheck";
import { REPOSITORY } from "@/lib/shared/repository";

const COMMIT = "a".repeat(40);
const OTHER = "b".repeat(40);
const INDEX = "/release-code/releases.json";
const H = `0x${"11".repeat(32)}`;

const releaseFile = (commit: string) => ({
    releaseCommit: commit,
    about: "",
    guestKey: null,
    build: { command: "forge build --via-ir --ast", solc: "0.8.39", evmVersion: "cancun", optimizer: true, runs: 200, viaIR: true, bytecodeHash: "ipfs" },
    contracts: {
        figaroCore: {
            name: "FigaroCore", source: "src/core/kernel/FigaroCore.sol", runtimeLength: 100, maskedKeccak: H, executableKeccak: H,
            metadata: { cborLength: 51, ipfs: `0x1220${"00".repeat(32)}`, solc: "0.8.39" }, immutables: [], functions: { "commit()": "0x12345678" },
        },
    },
});

/** The URLs fetch was asked for, in order. */
let requested: string[] = [];
/** URL → the JSON answered; a URL not in the table is answered 404. */
let answers: Record<string, unknown> = {};

beforeEach(() => {
    requested = [];
    answers = {};
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        requested.push(url);
        if (!(url in answers)) return new Response("not found", { status: 404 });
        return new Response(JSON.stringify(answers[url]), { status: 200, headers: { "content-type": "application/json" } });
    }));
});
afterEach(() => { vi.unstubAllGlobals(); });

/** The page's deployment: no address, so the hook reads no code. */
const deploymentNaming = (releaseCommit: string | null): DeploymentInput => ({ chainId: null, addresses: {}, programVKey: null, releaseCommit });
const noChain = {} as CodeReader;

const releaseRequests = () => requested.filter((u) => !u.startsWith("/expected/"));

async function settled(releaseCommit: string | null) {
    m.deployment = deploymentNaming(releaseCommit);
    const hook = renderHook(() => useReleaseCheck(noChain));
    await waitFor(() => expect(hook.result.current.release.read.status).not.toBe("pending"));
    return hook;
}

describe("the release files the /contracts page reads", () => {
    // Fails if a named commit is fetched from the site without its index.
    it("on the site, reads the index first and fetches the named commit's file only as listed", async () => {
        answers[INDEX] = { files: [`${OTHER}.json`, `${COMMIT}.json`] };
        answers[`/release-code/${COMMIT}.json`] = releaseFile(COMMIT);
        const { result } = await settled(COMMIT);
        expect(releaseRequests()).toEqual([INDEX, `/release-code/${COMMIT}.json`]);
        const read = result.current.release.read;
        expect(read.status).toBe("present");
        expect(read.status === "present" && read.value.map((c) => c.url)).toEqual([`/release-code/${COMMIT}.json`]);
    });

    // Fails if a named commit the index does not list is still requested.
    it("on the site, reads a named commit the index does not list as absent, with no request for it", async () => {
        answers[INDEX] = { files: [`${OTHER}.json`] };
        const { result } = await settled(COMMIT);
        expect(releaseRequests()).toEqual([INDEX]);
        expect(result.current.release.read.status).toBe("absent");
        expect(result.current.release.refused).toEqual([]);
    });

    it("on the site, with no named commit, fetches every listed file", async () => {
        answers[INDEX] = { files: [`${OTHER}.json`, `${COMMIT}.json`] };
        answers[`/release-code/${OTHER}.json`] = releaseFile(OTHER);
        answers[`/release-code/${COMMIT}.json`] = releaseFile(COMMIT);
        const { result } = await settled(null);
        expect(releaseRequests()).toEqual([INDEX, `/release-code/${OTHER}.json`, `/release-code/${COMMIT}.json`]);
        const read = result.current.release.read;
        expect(read.status === "present" && read.value).toHaveLength(2);
    });

    // Fails if a `files` entry of a wrong shape is accepted.
    for (const [name, files] of Object.entries({
        "a name that is not <commit>.json": [`${COMMIT}.json`, "../secret.json"],
        "an entry that is not a string": [`${COMMIT}.json`, 7],
        "not a list": `${COMMIT}.json`,
    })) {
        it(`refuses an index whose files holds ${name}, with the problem stated and no file requested`, async () => {
            answers[INDEX] = { files };
            answers[`/release-code/${COMMIT}.json`] = releaseFile(COMMIT);
            const { result } = await settled(COMMIT);
            expect(releaseRequests()).toEqual([INDEX]);
            const read = result.current.release.read;
            expect(read.status === "present" && read.value).toEqual([]);
            expect(result.current.release.refused).toEqual([{ url: INDEX, problems: ["files: not a list of <commit>.json names"] }]);
        });
    }

    // Fails if a 404 on the index is reported as a failed read.
    it("reads an index the site answers 404 for as absent, never as failed", async () => {
        const { result } = await settled(COMMIT);
        expect(releaseRequests()).toEqual([INDEX]);
        expect(result.current.release.read.status).toBe("absent");
    });

    it("reads an index the network does not answer as failed", async () => {
        vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
            requested.push(String(input));
            if (String(input) === INDEX) throw new TypeError("network down");
            return new Response("not found", { status: 404 });
        }));
        const { result } = await settled(COMMIT);
        expect(result.current.release.read.status).toBe("failed");
    });

    it("from the repository, fetches the named commit's own file from raw.githubusercontent.com", async () => {
        const url = `https://raw.githubusercontent.com/${REPOSITORY}/${COMMIT}/deployments/code/${COMMIT}.json`;
        answers[INDEX] = { files: [] };
        answers[url] = releaseFile(COMMIT);
        const { result } = await settled(COMMIT);
        requested = [];
        act(() => result.current.readRepository());
        await waitFor(() => expect(result.current.release.read.status).toBe("present"));
        expect(result.current.release.origin).toBe("repository");
        expect(releaseRequests()).toEqual([url]);
    });

    it("fetches a given URL as given", async () => {
        const url = "https://example.org/some/release.json";
        answers[INDEX] = { files: [] };
        answers[url] = releaseFile(COMMIT);
        const { result } = await settled(COMMIT);
        requested = [];
        act(() => result.current.compareWith(url));
        await waitFor(() => expect(result.current.release.read.status).toBe("present"));
        expect(result.current.release.origin).toBe("given");
        expect(releaseRequests()).toEqual([url]);
    });
});
