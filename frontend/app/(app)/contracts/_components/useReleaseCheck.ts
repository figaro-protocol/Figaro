"use client";

/**
 * useReleaseCheck — the `/contracts` page's reads: the release files, the
 * expected-values file, and the code at each address of the deployment. With
 * no wallet: every chain read goes through the page's public client.
 *
 * Which release files: the one the deployment record names by its release
 * commit; when it names none, every file the source lists, and each contract
 * is compared with all of them. No file stands in for a commit that no
 * deployment record names. The source is this site (the copies the build serves
 * under `/release-code/`), the repository, or a file the visitor gives.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import type { Address, Chain, Hex } from "viem";
import { activeChain } from "@/lib/shared/chains";
import { pageRpcUrl, publicClient, userRpcOverride } from "@/lib/shared/publicClient";
import { safeJsonFromResponse, safeJsonParse } from "@/lib/shared/safeJson";
import {
    ABSENT, FAILED, PENDING, applyUntilCleanup, present, readNetworkDocument, type NetworkRead,
} from "@/lib/shared/networkRead";
import { parseReleaseCodeFile, type ReleaseContract } from "@/lib/shared/releaseCodeFile";
import {
    NO_CONSTANT_READS, compareCode, constantLines, constantWords, contractNameOf, deploymentInputOf, entriesFor,
    entriesNamed, expectedValuesOf, gettersOf, keysOutsideRelease, noAddressOf, releaseKeys,
    type CodeVerdict, type ConstantLine, type ConstantReads, type DeploymentInput, type ExpectedValues,
    type NoAddress, type ReleaseCandidate,
} from "@/lib/shared/compareRelease";
import {
    readDeployedCode, readEip712Domain, readGatewayRoute, readGetterWord, type CodeReader, type ProxyLocations,
} from "@/lib/shared/readDeployedCode";
import { pageDeploymentInput } from "./pageDeployment";

/** The repository the release files are committed in. */
export const REPOSITORY = "figaro-protocol/Figaro";
const raw = (ref: string, path: string) => `https://raw.githubusercontent.com/${REPOSITORY}/${ref}/${path}`;
const RELEASE_FILE = /^[0-9a-f]{40}\.json$/;

/** Where the release files were read. */
export type ReleaseOrigin = "site" | "repository" | "given";

export interface ReleaseSourceRead {
    origin: ReleaseOrigin;
    /** The release commit the deployment record names, or null. */
    named: string | null;
    /** The files read; `absent` when the source holds none. */
    read: NetworkRead<ReleaseCandidate[]>;
    /** Files that were read and refused, with every reason. */
    refused: { url: string; problems: string[] }[];
}

/** One contract the release builds, at the deployment's address for it. */
export interface ContractRow {
    key: string;
    name: string;
    address: Address | null;
    /** Set when the deployment names no address for the key. */
    noAddress: NoAddress | null;
    verdict: CodeVerdict;
    proxy: NetworkRead<ProxyLocations>;
    /** Null until the code is read and holds code. */
    constants: ConstantLine[] | null;
    /** The release's entry the functions are listed from. */
    entry: ReleaseContract | null;
}

/** An address of the deployment the release builds no contract for. */
export interface OutsideRow {
    key: string;
    address: Address;
    code: NetworkRead<Hex>;
}

export interface ReleaseCheck {
    chain: Chain;
    /** The host of the endpoint the page reads, or null when none is named. */
    rpcHost: string | null;
    /** Whether that endpoint is the visitor's own. */
    ownEndpoint: boolean;
    deployment: NetworkRead<DeploymentInput>;
    /** "page", "pasted", or the URL the visitor gave. */
    deploymentSource: string;
    /** The chain the given deployment names, when it is not the page's. */
    otherChain: number | null;
    release: ReleaseSourceRead;
    expected: NetworkRead<ExpectedValues>;
    expectedSource: string;
    rows: ContractRow[];
    outside: OutsideRow[];
    readRepository: () => void;
    compareWith: (url: string) => void;
    giveDeployment: (text: string) => void;
    giveExpected: (url: string) => void;
}

/** Fetch JSON: absent on 404, failed when no answer or not JSON. */
async function fetchJson(url: string): Promise<NetworkRead<unknown>> {
    return readNetworkDocument(`contracts:${url}`, async () => {
        const res = await fetch(url, { cache: "no-store" });
        if (res.status === 404) return null;
        const value = await safeJsonFromResponse<unknown>(res);
        if (value === null) throw new Error(`${url}: not a JSON answer (${res.status})`);
        return value;
    });
}

/** Read and parse every release file at `urls`. Absent when none exists;
 *  failed when any could not be read. */
async function readReleaseFiles(urls: readonly string[]): Promise<Pick<ReleaseSourceRead, "read" | "refused">> {
    const reads = await Promise.all(urls.map(async (url) => ({ url, read: await fetchJson(url) })));
    if (reads.some((r) => r.read.status === "failed")) return { read: FAILED, refused: [] };
    const candidates: ReleaseCandidate[] = [];
    const refused: { url: string; problems: string[] }[] = [];
    for (const { url, read } of reads) {
        if (read.status !== "present") continue;
        const parsed = parseReleaseCodeFile(read.value);
        if (parsed.ok) candidates.push({ url, file: parsed.file });
        else refused.push({ url, problems: parsed.problems });
    }
    if (candidates.length === 0 && refused.length === 0) return { read: ABSENT, refused };
    return { read: present(candidates), refused };
}

/** The release files of `origin` for a deployment naming `named`. */
async function readReleaseSource(origin: ReleaseOrigin, named: string | null, given: string | null): Promise<Pick<ReleaseSourceRead, "read" | "refused">> {
    if (origin === "given" && given) return readReleaseFiles([given]);
    // The repository holds a release's file at that release's own commit. The site
    // is asked only for a file its index lists, so a page load requests nothing
    // the site does not carry.
    if (named && origin !== "site") return readReleaseFiles([raw(named, `deployments/code/${named}.json`)]);
    const list = await fetchJson(origin === "site" ? "/release-code/releases.json" : raw("main", "deployments/code/releases.json"));
    if (list.status !== "present") return { read: list.status === "absent" ? ABSENT : list.status === "failed" ? FAILED : PENDING, refused: [] };
    const files = Array.isArray((list.value as { files?: unknown }).files) ? (list.value as { files: unknown[] }).files : null;
    if (!files || !files.every((f): f is string => typeof f === "string" && RELEASE_FILE.test(f))) {
        return { read: present([]), refused: [{ url: origin === "site" ? "/release-code/releases.json" : raw("main", "deployments/code/releases.json"), problems: ["files: not a list of <commit>.json names"] }] };
    }
    const wanted = named ? files.filter((f) => f === `${named}.json`) : files;
    return readReleaseFiles(wanted.map((f) => (origin === "site" ? `/release-code/${f}` : raw(f.slice(0, 40), `deployments/code/${f}`))));
}

/** Every read of one contract the release builds. */
async function checkContract(args: {
    client: CodeReader;
    key: string;
    address: Address;
    chainId: number;
    candidates: readonly ReleaseCandidate[];
    deployment: DeploymentInput;
    expected: ExpectedValues | null;
}): Promise<Pick<ContractRow, "verdict" | "proxy" | "constants" | "entry">> {
    const { client, key, address, candidates, deployment, expected } = args;
    const entries = entriesFor(key, candidates);
    const { code, proxy } = await readDeployedCode(client, address);
    const verdict = compareCode(code, entries);
    const entry = verdict.state === "match" || verdict.state === "metadata-only" ? verdict.entry : entries[0]?.entry ?? null;
    if (code.status !== "present" || code.value === "0x" || !entry) return { verdict, proxy, constants: null, entry };

    const matched = verdict.state === "match" || verdict.state === "metadata-only";
    const getters: Record<string, NetworkRead<Hex>> = {};
    if (!matched) {
        await Promise.all(gettersOf(entry).map(async (name) => { getters[name] = await readGetterWord(client, address, name); }));
    }
    const words = constantWords(verdict, code.value, entry, getters);
    const wordOf = (name: string): Hex | null => {
        const w = words.find((c) => c.name === name)?.word;
        return w?.status === "present" ? w.value : null;
    };

    const reads: ConstantReads = { ...NO_CONSTANT_READS };
    if ("eip712Domain()" in entry.functions) reads.domain = await readEip712Domain(client, address);
    if ("DOMAIN_SEPARATOR()" in entry.functions) reads.domainSeparator = await readGetterWord(client, address, "DOMAIN_SEPARATOR");
    const verifierWord = wordOf("verifier");
    if (verifierWord && words.some((c) => c.name === "verifierHash")) {
        const verifier = `0x${verifierWord.slice(26)}` as Address;
        reads.verifierHash = await readGetterWord(client, verifier, "VERIFIER_HASH");
        const gateway = expected ? (expected.raw.batchVerifier as { gateway?: unknown } | undefined)?.gateway : undefined;
        const spec = expected ? (expected.raw.batchVerifier as { verifier?: unknown } | undefined)?.verifier : undefined;
        const hash = wordOf("verifierHash");
        if (typeof gateway === "string" && hash) reads.gatewayRoute = await readGatewayRoute(client, gateway as Address, hash.slice(0, 10) as Hex);
        const named = typeof spec === "object" && spec !== null && typeof (spec as { code?: unknown }).code === "string" ? (spec as { code: string }).code : null;
        if (named) reads.verifierCode = compareCode((await readDeployedCode(client, verifier)).code, entriesNamed(named, candidates));
    }
    const constants = constantLines({ key, address, chainId: args.chainId, words, deployment, expected, reads });
    return { verdict, proxy, constants, entry };
}

const hostOf = (url: string | undefined): string | null => {
    if (!url) return null;
    try {
        return new URL(url).host;
    } catch {
        return null;
    }
};

export function useReleaseCheck(client: CodeReader = publicClient): ReleaseCheck {
    const pageDeployment = useMemo(() => pageDeploymentInput(), []);
    const [given, setGiven] = useState<{ deployment: string | null; release: string | null; expected: string | null }>(
        { deployment: null, release: null, expected: null },
    );
    const [origin, setOrigin] = useState<ReleaseOrigin>("site");

    // Each network read is kept beside the inputs it was made for; a read
    // whose inputs have since changed is pending, never shown.
    const givenDeployment = given.deployment?.trim() ?? null;
    const fetchedDeploymentUrl = givenDeployment !== null && !givenDeployment.startsWith("{") ? givenDeployment : null;
    const [fetchedDeployment, setFetchedDeployment] = useState<{ url: string; read: NetworkRead<DeploymentInput> } | null>(null);
    useEffect(() => {
        if (fetchedDeploymentUrl === null) return;
        return applyUntilCleanup(fetchJson(fetchedDeploymentUrl), (read) => {
            const parsed = read.status === "present" ? deploymentInputOf(read.value) : null;
            setFetchedDeployment({
                url: fetchedDeploymentUrl,
                read: read.status === "present" ? (parsed ? present(parsed) : ABSENT) : read.status === "failed" ? FAILED : ABSENT,
            });
        });
    }, [fetchedDeploymentUrl]);
    const deployment: NetworkRead<DeploymentInput> = useMemo(() => {
        if (givenDeployment === null) return pageDeployment ? present(pageDeployment) : ABSENT;
        if (fetchedDeploymentUrl === null) {
            const parsed = deploymentInputOf(safeJsonParse<unknown>(givenDeployment));
            return parsed ? present(parsed) : ABSENT;
        }
        return fetchedDeployment?.url === fetchedDeploymentUrl ? fetchedDeployment.read : PENDING;
    }, [givenDeployment, fetchedDeploymentUrl, fetchedDeployment, pageDeployment]);

    const named = deployment.status === "present" ? deployment.value.releaseCommit : null;
    const releaseInputs = `${origin} ${named ?? ""} ${given.release ?? ""}`;
    const [releaseResult, setReleaseResult] = useState<{ inputs: string } & Pick<ReleaseSourceRead, "read" | "refused"> | null>(null);
    useEffect(() => applyUntilCleanup(
        readReleaseSource(origin, named, given.release),
        (r) => setReleaseResult({ inputs: releaseInputs, ...r }),
    ), [origin, named, given.release, releaseInputs]);
    const release: ReleaseSourceRead = useMemo(() => (releaseResult?.inputs === releaseInputs
        ? { origin, named, read: releaseResult.read, refused: releaseResult.refused }
        : { origin, named, read: PENDING, refused: [] }), [releaseResult, releaseInputs, origin, named]);

    const chainId = deployment.status === "present" ? deployment.value.chainId ?? activeChain.id : activeChain.id;
    const expectedUrl = given.expected ?? `/expected/${chainId}.expected.json`;
    const [expectedResult, setExpectedResult] = useState<{ url: string; read: NetworkRead<ExpectedValues> } | null>(null);
    useEffect(() => applyUntilCleanup(fetchJson(expectedUrl), (read) => {
        const parsed = read.status === "present" ? expectedValuesOf(read.value) : null;
        setExpectedResult({
            url: expectedUrl,
            read: read.status === "present" ? (parsed ? present(parsed) : FAILED) : read.status === "absent" ? ABSENT : FAILED,
        });
    }), [expectedUrl]);
    const expected: NetworkRead<ExpectedValues> = expectedResult?.url === expectedUrl ? expectedResult.read : PENDING;

    const otherChain = deployment.status === "present" && deployment.value.chainId !== null && deployment.value.chainId !== activeChain.id
        ? deployment.value.chainId : null;
    const candidates = useMemo(() => (release.read.status === "present" ? release.read.value : []), [release.read]);

    type Checked = Pick<ContractRow, "verdict" | "proxy" | "constants" | "entry">;
    const checkInputs = useMemo(() => ({ deployment, expected, read: release.read }), [deployment, expected, release.read]);
    const [results, setResults] = useState<{ inputs: typeof checkInputs; rows: Record<string, Checked>; outside: Record<string, NetworkRead<Hex>> } | null>(null);
    useEffect(() => {
        if (deployment.status !== "present" || otherChain !== null) return;
        if (expected.status === "pending" || release.read.status === "pending") return;
        const d = deployment.value;
        const e = expected.status === "present" ? expected.value : null;
        const inputs = checkInputs;
        const add = (part: "rows" | "outside", key: string, value: Checked | NetworkRead<Hex>) => setResults((prev) => {
            const base = prev?.inputs === inputs ? prev : { inputs, rows: {}, outside: {} };
            return { ...base, [part]: { ...base[part], [key]: value } };
        });
        let canceled = false;
        for (const key of releaseKeys(candidates)) {
            const address = d.addresses[key];
            if (!address) continue;
            void checkContract({ client, key, address, chainId: activeChain.id, candidates, deployment: d, expected: e })
                .then((row) => { if (!canceled) add("rows", key, row); });
        }
        for (const key of keysOutsideRelease(d, candidates)) {
            void readDeployedCode(client, d.addresses[key])
                .then(({ code }) => { if (!canceled) add("outside", key, code); });
        }
        return () => { canceled = true; };
    }, [client, checkInputs, deployment, expected, release.read, candidates, otherChain]);
    const checked: Record<string, Checked> = results?.inputs === checkInputs ? results.rows : {};
    const outsideCode: Record<string, NetworkRead<Hex>> = results?.inputs === checkInputs ? results.outside : {};

    const rows: ContractRow[] = useMemo(() => {
        if (deployment.status !== "present") return [];
        return releaseKeys(candidates).map((key) => {
            const address = deployment.value.addresses[key] ?? null;
            const done = checked[key];
            return {
                key,
                name: contractNameOf(key, candidates),
                address,
                noAddress: address ? null : noAddressOf(key, expected.status === "present" ? expected.value : null),
                verdict: done?.verdict ?? { state: "reading" },
                proxy: done?.proxy ?? PENDING,
                constants: done?.constants ?? null,
                entry: done?.entry ?? null,
            };
        });
    }, [deployment, candidates, checked, expected]);

    const outside: OutsideRow[] = useMemo(() => {
        if (deployment.status !== "present" || release.read.status !== "present") return [];
        return keysOutsideRelease(deployment.value, candidates)
            .map((key) => ({ key, address: deployment.value.addresses[key], code: outsideCode[key] ?? PENDING }));
    }, [deployment, release.read, candidates, outsideCode]);

    const readRepository = useCallback(() => { setGiven((g) => ({ ...g, release: null })); setOrigin("repository"); }, []);
    const compareWith = useCallback((url: string) => { setGiven((g) => ({ ...g, release: url })); setOrigin("given"); }, []);
    const giveDeployment = useCallback((text: string) => setGiven((g) => ({ ...g, deployment: text })), []);
    const giveExpected = useCallback((url: string) => setGiven((g) => ({ ...g, expected: url })), []);

    return {
        chain: activeChain,
        rpcHost: hostOf(pageRpcUrl),
        ownEndpoint: Boolean(userRpcOverride),
        deployment,
        deploymentSource: given.deployment === null ? "page" : given.deployment.trim().startsWith("{") ? "pasted" : given.deployment.trim(),
        otherChain,
        release,
        expected,
        expectedSource: expectedUrl,
        rows,
        outside,
        readRepository,
        compareWith,
        giveDeployment,
        giveExpected,
    };
}
