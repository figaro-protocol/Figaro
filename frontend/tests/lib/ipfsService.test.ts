import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { witnessContentCid, witnessContentCidBase32 } from "@figaro-protocol/sdk/derive";
import { DEFAULT_IPFS_SERVICE, MAX_IPFS_DOCUMENT_BYTES, NO_PUBLISH_TARGET_LINE, NoPublishTargetError, activePublishTarget, contentRetryDelayMs, extractIpfsCid, fetchCappedContent, ipfsTimeoutForBytes, parseIpfsUri, resolveContentUri, resolveMemberDocumentUri } from "@/lib/shared/ipfsService";
import { checkContentAddress } from "@/lib/shared/contentAddress";

/** Every source file a build compiles or configures from: the app's own tree
 *  and the two configs. A test or a seeding script is not a build. */
function buildSources(): string[] {
    const root = resolve(__dirname, "../..");
    const out: string[] = [];
    const walk = (dir: string) => {
        for (const name of readdirSync(dir)) {
            const p = join(dir, name);
            if (statSync(p).isDirectory()) walk(p);
            else if (/\.(ts|tsx|mjs|js)$/.test(name)) out.push(p);
        }
    };
    for (const dir of ["app", "components", "hooks", "lib"]) walk(join(root, dir));
    out.push(join(root, "next.config.mjs"), join(root, "playwright.config.ts"));
    return out;
}

describe("ipfsService", () => {
    // The node the build names, as the devnet and e2e builds name their local
    // Kubo; a test of the publish target below sets its own.
    beforeEach(() => {
        vi.stubEnv("NEXT_PUBLIC_IPFS_API_URL", "http://127.0.0.1:5001");
    });
    afterEach(() => {
        vi.unstubAllEnvs();
        localStorage.removeItem("figaro.user-endpoints");
    });

    describe("the publish target: the wallet's own node or a pinning service it chose, never a site account", () => {
        const okService = (key: "Hash" | "IpfsHash", cid: string) =>
            vi.fn().mockResolvedValue({
                ok: true,
                status: 200,
                statusText: "OK",
                json: async () => ({ [key]: cid }),
                text: async () => JSON.stringify({ [key]: cid }),
            });

        it("no build reads a site pinning token", () => {
            const readers = buildSources().filter((f) => readFileSync(f, "utf8").includes("IPFS_PIN_SERVICE"));
            expect(readers).toEqual([]);
        });

        it("with no node and no service set, a publish shows the line and pins nothing, whatever token the build env holds", async () => {
            vi.stubEnv("NEXT_PUBLIC_IPFS_API_URL", "");
            vi.stubEnv("NEXT_PUBLIC_IPFS_PIN_SERVICE_JWT", "site-jwt");
            const fetchMock = okService("IpfsHash", "QmService1111111111111111111111111111111111111");
            globalThis.fetch = fetchMock;

            expect(activePublishTarget()).toBeNull();
            await expect(DEFAULT_IPFS_SERVICE.publishJSON({ hello: "world" })).rejects.toThrow(NO_PUBLISH_TARGET_LINE);
            await expect(DEFAULT_IPFS_SERVICE.pinBlob(new Blob(["x"]))).rejects.toBeInstanceOf(NoPublishTargetError);
            await expect(DEFAULT_IPFS_SERVICE.pinKeccakRawBlock(new Uint8Array([1]))).rejects.toBeInstanceOf(NoPublishTargetError);
            await expect(DEFAULT_IPFS_SERVICE.unpin("QmGone1111111111111111111111111111111111111111")).rejects.toBeInstanceOf(NoPublishTargetError);
            expect(fetchMock).not.toHaveBeenCalled();
        });

        it("routes add to the user's own pinning service with the user's own token and maps IpfsHash", async () => {
            vi.stubEnv("NEXT_PUBLIC_IPFS_API_URL", "");
            localStorage.setItem(
                "figaro.user-endpoints",
                JSON.stringify({ pinServiceUrl: "https://pins.example.com/", pinServiceToken: "user-token" }),
            );
            const fetchMock = okService("IpfsHash", "QmService1111111111111111111111111111111111111");
            globalThis.fetch = fetchMock;

            const result = await DEFAULT_IPFS_SERVICE.publishJSON({ hello: "world" });

            expect(result.cid).toBe("QmService1111111111111111111111111111111111111");
            const [url, init] = fetchMock.mock.calls[0];
            expect(url).toBe("https://pins.example.com/pinning/pinFileToIPFS");
            expect(init.headers).toEqual({ Authorization: "Bearer user-token" });
        });

        it("a service with no token is not a target", () => {
            vi.stubEnv("NEXT_PUBLIC_IPFS_API_URL", "");
            localStorage.setItem("figaro.user-endpoints", JSON.stringify({ pinServiceUrl: "https://pins.example.com" }));
            expect(activePublishTarget()).toBeNull();
        });

        it("a user's own node beats the user's service and the build's node", async () => {
            localStorage.setItem(
                "figaro.user-endpoints",
                JSON.stringify({ ipfsApiUrl: "http://my-node:5001", pinServiceUrl: "https://pins.example.com", pinServiceToken: "user-token" }),
            );
            const fetchMock = okService("Hash", "QmMyNode11111111111111111111111111111111111111");
            globalThis.fetch = fetchMock;

            const result = await DEFAULT_IPFS_SERVICE.publishJSON({ hello: "world" });

            expect(result.cid).toBe("QmMyNode11111111111111111111111111111111111111");
            expect(String(fetchMock.mock.calls[0][0])).toBe("http://my-node:5001/api/v0/add?pin=true");
        });

        it("the user's service beats the node the build names", () => {
            localStorage.setItem(
                "figaro.user-endpoints",
                JSON.stringify({ pinServiceUrl: "https://pins.example.com", pinServiceToken: "user-token" }),
            );
            expect(activePublishTarget()).toEqual({ kind: "service", api: "https://pins.example.com", token: "user-token" });
        });

        it("reports a 403 on unpin as a refusal carrying the service's answer", async () => {
            localStorage.setItem(
                "figaro.user-endpoints",
                JSON.stringify({ pinServiceUrl: "https://pins.example.com", pinServiceToken: "user-token" }),
            );
            globalThis.fetch = vi.fn().mockResolvedValue({
                ok: false,
                status: 403,
                statusText: "Forbidden",
                json: async () => ({}),
                text: async () => '{"error":{"reason":"NO_SCOPES_FOUND"}}',
            });

            const unpin = DEFAULT_IPFS_SERVICE.unpin("QmGone1111111111111111111111111111111111111111");
            await expect(unpin).rejects.toThrow(/refused to unpin QmGone1+: 403 Forbidden — \{"error":\{"reason":"NO_SCOPES_FOUND"\}\}\. The content stays pinned\./);
        });

        it("a 404 on unpin is absence — the state unpin exists to reach", async () => {
            localStorage.setItem(
                "figaro.user-endpoints",
                JSON.stringify({ pinServiceUrl: "https://pins.example.com", pinServiceToken: "user-token" }),
            );
            globalThis.fetch = vi.fn().mockResolvedValue({
                ok: false,
                status: 404,
                statusText: "Not Found",
                json: async () => ({}),
                text: async () => "",
            });

            await expect(DEFAULT_IPFS_SERVICE.unpin("QmGone1111111111111111111111111111111111111111")).resolves.toBeUndefined();
        });
    });

    const originalFetch = globalThis.fetch;

    afterEach(() => {
        globalThis.fetch = originalFetch;
        vi.restoreAllMocks();
    });

    function makeFile(name: string, type: string, sizeBytes: number): File {
        const buf = new ArrayBuffer(sizeBytes);
        return new File([buf], name, { type });
    }

    it("publishes JSON and returns CID plus URI variants", async () => {
        globalThis.fetch = vi.fn().mockResolvedValue({
            ok: true,
            status: 200,
            statusText: "OK",
            json: async () => ({ Hash: "QmJson1231111111111111111111111111111111111111" }),
            text: async () => JSON.stringify({ Hash: "QmJson1231111111111111111111111111111111111111" }),
        });

        const result = await DEFAULT_IPFS_SERVICE.publishJSON({ hello: "world" });

        expect(result).toEqual({
            cid: "QmJson1231111111111111111111111111111111111111",
            uri: "ipfs://QmJson1231111111111111111111111111111111111111",
            path: "/ipfs/QmJson1231111111111111111111111111111111111111",
            gatewayUrl: "http://127.0.0.1:8080/ipfs/QmJson1231111111111111111111111111111111111111",
        });
    });

    it("pins an arbitrary blob (e.g. a PDF) and returns the CID", async () => {
        globalThis.fetch = vi.fn().mockResolvedValue({
            ok: true,
            status: 200,
            statusText: "OK",
            json: async () => ({ Hash: "QmPdf12311111111111111111111111111111111111111" }),
            text: async () => JSON.stringify({ Hash: "QmPdf12311111111111111111111111111111111111111" }),
        });

        const blob = new Blob([new Uint8Array([0x25, 0x50, 0x44, 0x46])], {
            type: "application/pdf",
        });
        const cid = await DEFAULT_IPFS_SERVICE.pinBlob(blob);

        expect(cid).toBe("QmPdf12311111111111111111111111111111111111111");
        // pinBlob skips the image-only allowlist that uploadFile enforces.
        expect(globalThis.fetch).toHaveBeenCalledTimes(1);
    });

    it("uploads a valid file and returns CID plus URI variants", async () => {
        globalThis.fetch = vi.fn().mockResolvedValue({
            ok: true,
            status: 200,
            statusText: "OK",
            json: async () => ({ Hash: "QmFike1231111111111111111111111111111111111111" }),
            text: async () => JSON.stringify({ Hash: "QmFike1231111111111111111111111111111111111111" }),
        });

        const result = await DEFAULT_IPFS_SERVICE.uploadFile(
            makeFile("photo.jpg", "image/jpeg", 1024),
        );

        expect(result.cid).toBe("QmFike1231111111111111111111111111111111111111");
        expect(result.uri).toBe("ipfs://QmFike1231111111111111111111111111111111111111");
        expect(result.path).toBe("/ipfs/QmFike1231111111111111111111111111111111111111");
    });

    it("resolves ipfs, gateway-path, and http URIs for retrieval", () => {
        expect(DEFAULT_IPFS_SERVICE.resolveFetchUrl("ipfs://bafy123")).toBe(
            "http://127.0.0.1:8080/ipfs/bafy123",
        );
        expect(DEFAULT_IPFS_SERVICE.resolveFetchUrl("/ipfs/bafy123")).toBe(
            "http://127.0.0.1:8080/ipfs/bafy123",
        );
        expect(DEFAULT_IPFS_SERVICE.resolveFetchUrl("https://example.com/file.json")).toBe(
            "https://example.com/file.json",
        );
        expect(DEFAULT_IPFS_SERVICE.resolveFetchUrl("not-a-uri")).toBeNull();
    });

    describe("resolveContentUri (the canonical resolver)", () => {
        it("resolves ipfs://, /ipfs/, and http(s):// the same as the service method", () => {
            expect(resolveContentUri("ipfs://QmXyz12311111111111111111111111111111111111111/logo.png")).toBe("http://127.0.0.1:8080/ipfs/QmXyz12311111111111111111111111111111111111111/logo.png");
            expect(resolveContentUri("/ipfs/bafy123")).toBe("http://127.0.0.1:8080/ipfs/bafy123");
            expect(resolveContentUri("http://example.com/logo.png")).toBe("http://example.com/logo.png");
            expect(resolveContentUri("https://cdn.example.com/logo.png")).toBe("https://cdn.example.com/logo.png");
        });

        it("resolves bare CIDv0 / CIDv1 strings", () => {
            const cid = "QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbdG";
            expect(resolveContentUri(cid)).toBe(`http://127.0.0.1:8080/ipfs/${cid}`);
            expect(resolveContentUri("bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi")).toMatch(
                /^http:\/\/127\.0\.0\.1:8080\/ipfs\/bafy/,
            );
        });

        it("accepts every real CID form the recognizer must know — the SDK's canonical derivations, not hard-coded strings", () => {
            // The CID recognizer once knew base 32 only and rejected the base-16 witness
            // CID the SDK derives from a keccak fingerprint. This drives the
            // recognizer from the SDK's own derivation so a narrowing cannot pass unseen.
            const contentRef = "0x11223344556677889900aabbccddeeff11223344556677889900aabbccddeeff" as const;
            const forms = [
                witnessContentCid(contentRef), // f01551b20… — CIDv1, multibase base 16
                witnessContentCidBase32(contentRef), // bafkrwi… — CIDv1, multibase base 32
                "QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbdG", // a real base-58 CIDv0
            ];
            for (const cid of forms) {
                expect(resolveContentUri(`ipfs://${cid}`)).toBe(`http://127.0.0.1:8080/ipfs/${cid}`);
                expect(extractIpfsCid(`ipfs://${cid}`)).toBe(cid);
            }
            // A path that is no encoding at all is absence, never a gateway request.
            expect(resolveContentUri("ipfs://not-a-cid")).toBeNull();
        });

        // One parser (`parseIpfsUri`) serves the resolver, the unpin path and
        // the content-address check, each by what it needs of the path.
        it("one parser: base 58 keeps its capitals, the unpin path takes no word, the address check takes no path", () => {
            const z = "zb2rhe5P4gXftAwvA4eXQ5HJwsER2owDyS9sKaQRRVQPn93bA";
            expect(parseIpfsUri(`ipfs://${z}`)).toEqual({ cid: z, path: "" });
            expect(resolveContentUri(`ipfs://${z}`)).toBe(`http://127.0.0.1:8080/ipfs/${z}`);
            expect(parseIpfsUri("/ipfs/QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbdG/a/b.json"))
                .toEqual({ cid: "QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbdG", path: "/a/b.json" });
            expect(extractIpfsCid("ipfs://not a cid")).toBeNull();
            expect(extractIpfsCid("ipfs://")).toBeNull();
            expect(checkContentAddress("ipfs://QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbdG/a.json", new Uint8Array([1]))).toBe("unverifiable");
        });

        describe("with an explicit gateway, a permissionless registry can anchor any string as a URI", () => {
        const gw = "http://127.0.0.1:8080";
        const cid = "QmakNHXQng43h94f8TjiTmCk7vQ2remNPrWW4QGR3vESxL";
        it("resolves a CID path, with or without a sub-path", () => {
            expect(resolveContentUri(`ipfs://${cid}`, gw)).toBe(`${gw}/ipfs/${cid}`);
            expect(resolveContentUri(`ipfs://${cid}/profile.json`, gw)).toBe(`${gw}/ipfs/${cid}/profile.json`);
            expect(resolveContentUri(`/ipfs/${cid}`, gw)).toBe(`${gw}/ipfs/${cid}`);
            expect(resolveContentUri(cid, gw)).toBe(`${gw}/ipfs/${cid}`);
            expect(resolveContentUri("bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi", gw)).toBe(
                `${gw}/ipfs/bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi`,
            );
            // The witness-content CID the SDK derives is a base-16 CIDv1: content too.
            expect(resolveContentUri("ipfs://f01551b20abababababababababababababababababababababababababababababababab", gw)).toBe(
                `${gw}/ipfs/f01551b20abababababababababababababababababababababababababababababababab`,
            );
            // A raw block's CIDv1 (`bafk…`), the form a JSON pin returns, is content too.
            expect(resolveContentUri("ipfs://bafkreigh2akiscaildcqabsyg3dfr6chu3fgpregiymsck7e7aqa4s52zy", gw)).toBe(
                `${gw}/ipfs/bafkreigh2akiscaildcqabsyg3dfr6chu3fgpregiymsck7e7aqa4s52zy`,
            );
        });
        it("treats an IPFS path that is not a CID as absence — no gateway request, no 400", () => {
            expect(resolveContentUri("ipfs://rpgf-e2e-trade-seller", gw)).toBeNull();
            expect(resolveContentUri("/ipfs/not-a-cid", gw)).toBeNull();
            expect(resolveContentUri("Qm-too-short", gw)).toBeNull();
            // The erasure path reads the same parser: a path that names no CID
            // was never pinned, so there is nothing to unpin.
            expect(extractIpfsCid("ipfs://rpgf-e2e-trade-seller")).toBeNull();
        });
        });

        it("returns null for empty and unknown/dangerous schemes (RA-2)", () => {
            expect(resolveContentUri("")).toBeNull();
            expect(resolveContentUri("data:image/png;base64,abc")).toBeNull();
            expect(resolveContentUri("javascript:alert(1)")).toBeNull();
            expect(resolveContentUri("blob:http://evil.com/abc")).toBeNull();
        });
    });

    describe("resolveMemberDocumentUri — IPFS-only (finding 3)", () => {
        it("resolves ipfs:// and bare CIDs through the gateway", () => {
            const cid = "QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbdG";
            expect(resolveMemberDocumentUri(`ipfs://${cid}`)).toBe(`http://127.0.0.1:8080/ipfs/${cid}`);
            expect(resolveMemberDocumentUri(cid)).toBe(`http://127.0.0.1:8080/ipfs/${cid}`);
            expect(resolveMemberDocumentUri(`/ipfs/${cid}`)).toBe(`http://127.0.0.1:8080/ipfs/${cid}`);
        });

        it("REJECTS raw http(s) locators — no hotlink to an attacker-chosen host", () => {
            // The deanonymization vector: an attacker-authored branding/catalog
            // image pointing at their own server. Must never become an <img src>.
            expect(resolveMemberDocumentUri("https://tracker.evil/px.png?v=victim")).toBeNull();
            expect(resolveMemberDocumentUri("http://tracker.evil/px.png")).toBeNull();
        });

        it("rejects dangerous schemes and empty just like resolveContentUri", () => {
            expect(resolveMemberDocumentUri("")).toBeNull();
            expect(resolveMemberDocumentUri("javascript:alert(1)")).toBeNull();
            expect(resolveMemberDocumentUri("data:image/png;base64,abc")).toBeNull();
        });
    });

    it("rejects uploads over the 5 MB size limit", async () => {
        const big = makeFile("large.png", "image/png", 6 * 1024 * 1024);
        await expect(DEFAULT_IPFS_SERVICE.uploadFile(big)).rejects.toThrow("File too large");
    });

    it("rejects uploads of disallowed MIME types", async () => {
        // text/plain and application/pdf are ALLOWED (affixable documents);
        // an archive is not.
        const zip = makeFile("payload.zip", "application/zip", 100);
        await expect(DEFAULT_IPFS_SERVICE.uploadFile(zip)).rejects.toThrow("Unsupported file type");
    });

    it("throws when the IPFS API returns a non-2xx response", async () => {
        const file = makeFile("ok.png", "image/png", 500);
        globalThis.fetch = vi.fn().mockResolvedValue({
            ok: false,
            status: 500,
            statusText: "Internal Server Error",
        });

        await expect(DEFAULT_IPFS_SERVICE.uploadFile(file)).rejects.toThrow("IPFS upload failed: 500");
    });

    it("throws when the IPFS API returns an empty CID", async () => {
        const file = makeFile("ok.png", "image/png", 500);
        globalThis.fetch = vi.fn().mockResolvedValue({
            ok: true,
            json: async () => ({ Hash: "" }),
            text: async () => JSON.stringify({ Hash: "" }),
        });

        await expect(DEFAULT_IPFS_SERVICE.uploadFile(file)).rejects.toThrow("IPFS upload returned no CID");
    });

    describe("ipfsTimeoutForBytes (size-aware request timeout)", () => {
        const MB = 1024 * 1024;

        it("keeps the 8s floor for a tiny agreement-JSON pin", () => {
            // A few KB adds a sub-millisecond allowance — effectively the floor.
            expect(ipfsTimeoutForBytes(2 * 1024)).toBeGreaterThanOrEqual(8000);
            expect(ipfsTimeoutForBytes(2 * 1024)).toBeLessThan(8100);
        });

        it("scales the budget for a multi-MB media upload", () => {
            // 5 MB (MAX_FILE_SIZE) gets the floor plus 5× the per-MB allowance.
            expect(ipfsTimeoutForBytes(5 * MB)).toBe(8000 + 5 * 8000);
            // Strictly more headroom than the floor that was aborting it before.
            expect(ipfsTimeoutForBytes(5 * MB)).toBeGreaterThan(ipfsTimeoutForBytes(0));
        });

        it("is monotonic in payload size", () => {
            expect(ipfsTimeoutForBytes(MB)).toBeGreaterThan(ipfsTimeoutForBytes(0));
            expect(ipfsTimeoutForBytes(4 * MB)).toBeGreaterThan(ipfsTimeoutForBytes(MB));
        });

        it("clamps at the MAX_FILE_SIZE budget so an uncapped blob can't hang forever", () => {
            const capped = ipfsTimeoutForBytes(5 * MB); // MAX_FILE_SIZE
            expect(capped).toBe(8000 + 5 * 8000);
            // pinBlob has no size cap — anything past the ceiling stays clamped.
            expect(ipfsTimeoutForBytes(50 * MB)).toBe(capped);
            expect(ipfsTimeoutForBytes(500 * MB)).toBe(capped);
        });
    });

    describe("unpin (the erasure half of pin)", () => {
        it("POSTs pin/rm for the CID", async () => {
            globalThis.fetch = vi.fn().mockResolvedValue({
                ok: true,
                status: 200,
                statusText: "OK",
                json: async () => ({ Pins: ["QmGone1111111111111111111111111111111111111111"] }),
                text: async () => JSON.stringify({ Pins: ["QmGone1111111111111111111111111111111111111111"] }),
            });

            await DEFAULT_IPFS_SERVICE.unpin("QmGone1111111111111111111111111111111111111111");

            const [url, init] = (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls[0] as [string, RequestInit];
            expect(url).toBe("http://127.0.0.1:5001/api/v0/pin/rm?arg=QmGone1111111111111111111111111111111111111111");
            expect(init.method).toBe("POST");
        });

        it("treats an already-absent pin as success (erasing an absence is absence)", async () => {
            globalThis.fetch = vi.fn().mockResolvedValue({
                ok: false,
                status: 500,
                statusText: "Internal Server Error",
                json: async () => ({ Message: "not pinned or pinned indirectly" }),
                text: async () => JSON.stringify({ Message: "not pinned or pinned indirectly" }),
            });

            await expect(DEFAULT_IPFS_SERVICE.unpin("QmAbsent11111111111111111111111111111111111111")).resolves.toBeUndefined();
        });

        it("throws on any other node failure", async () => {
            globalThis.fetch = vi.fn().mockResolvedValue({
                ok: false,
                status: 500,
                statusText: "Internal Server Error",
                json: async () => ({ Message: "some other failure" }),
                text: async () => JSON.stringify({ Message: "some other failure" }),
            });

            await expect(DEFAULT_IPFS_SERVICE.unpin("QmBroken11111111111111111111111111111111111111")).rejects.toThrow("IPFS unpin failed");
        });
    });

    describe("extractIpfsCid (the erasure path's admission check)", () => {
        it("extracts the bare CID from every IPFS URI shape", () => {
            expect(extractIpfsCid("ipfs://QmAbc12311111111111111111111111111111111111111")).toBe("QmAbc12311111111111111111111111111111111111111");
            expect(extractIpfsCid("ipfs://QmAbc12311111111111111111111111111111111111111/logo.png")).toBe("QmAbc12311111111111111111111111111111111111111");
            expect(extractIpfsCid("/ipfs/bafyabc123")).toBe("bafyabc123");
            expect(extractIpfsCid("QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbdG")).toBe(
                "QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbdG",
            );
        });

        it("returns null for http(s) and unrecognized schemes — only IPFS content is unpinnable", () => {
            expect(extractIpfsCid("https://example.com/file.json")).toBeNull();
            expect(extractIpfsCid("data:image/png;base64,abc")).toBeNull();
            expect(extractIpfsCid("")).toBeNull();
            expect(extractIpfsCid("not-a-uri")).toBeNull();
        });
    });

    it("accepts every allowed image MIME type", async () => {
        const types = ["image/jpeg", "image/png", "image/webp", "image/gif", "image/svg+xml"];
        globalThis.fetch = vi.fn().mockResolvedValue({
            ok: true,
            json: async () => ({ Hash: "QmVakid111111111111111111111111111111111111111" }),
            text: async () => JSON.stringify({ Hash: "QmVakid111111111111111111111111111111111111111" }),
        });

        for (const type of types) {
            const file = makeFile("test", type, 100);
            const result = await DEFAULT_IPFS_SERVICE.uploadFile(file);
            expect(result.cid).toBe("QmVakid111111111111111111111111111111111111111");
        }
    });

    describe("fetchCappedContent (the download byte cap — F4 hardening)", () => {
        // Build a Response-like stub with a controllable body stream so a test
        // can prove bytes are counted (and the read aborted) OFF THE STREAM,
        // never merely trusting the declared Content-Length.
        function streamOf(
            chunks: Uint8Array[],
            onPull?: (i: number) => void,
            onCancel?: () => void,
        ): ReadableStream<Uint8Array> {
            let i = 0;
            return new ReadableStream<Uint8Array>({
                pull(controller) {
                    if (i >= chunks.length) {
                        controller.close();
                        return;
                    }
                    onPull?.(i);
                    controller.enqueue(chunks[i++]);
                },
                cancel() {
                    onCancel?.();
                },
            });
        }

        function stubResponse(opts: {
            contentLength?: number | null;
            body: ReadableStream<Uint8Array>;
            fallbackText?: string;
        }): Response {
            return {
                ok: true,
                status: 200,
                statusText: "OK",
                headers: {
                    get: (k: string) =>
                        k.toLowerCase() === "content-length" && opts.contentLength != null
                            ? String(opts.contentLength)
                            : null,
                },
                body: opts.body,
                text: async () => opts.fallbackText ?? "",
            } as unknown as Response;
        }

        it("passes a normal-size document through unchanged", async () => {
            const doc = { hello: "world", n: 42 };
            const bytes = new TextEncoder().encode(JSON.stringify(doc));
            let canceled = false;
            const res = await fetchCappedContent("ipfs://ok", {
                fetch: async () =>
                    stubResponse({
                        contentLength: bytes.length,
                        body: streamOf([bytes], undefined, () => {
                            canceled = true;
                        }),
                    }),
            });

            expect(res.ok).toBe(true);
            expect(JSON.parse(await res.text())).toEqual(doc);
            // A well-sized body is read to completion, never aborted.
            expect(canceled).toBe(false);
        });

        it("rejects early on a Content-Length over the cap WITHOUT draining the body", async () => {
            let pulled = 0;
            const chunks = Array.from({ length: 4 }, () => new Uint8Array(16));
            await expect(
                fetchCappedContent("ipfs://huge", {
                    fetch: async () =>
                        stubResponse({
                            contentLength: MAX_IPFS_DOCUMENT_BYTES + 1,
                            body: streamOf(chunks, () => {
                                pulled++;
                            }),
                        }),
                }),
            ).rejects.toThrow(/exceeds the maximum size of 8 MB/);
            // Fast-reject path: our code never iterates the reader, so the body
            // is not drained. (A ReadableStream eagerly pre-buffers at most one
            // chunk on its own; anything beyond that would mean we read it.)
            expect(pulled).toBeLessThanOrEqual(1);
        });

        const MB = 1024 * 1024;

        it("aborts mid-stream once the running byte total crosses the cap", async () => {
            const chunks = Array.from({ length: 6 }, () => new Uint8Array(300 * 1024)); // 1.75 MB
            let canceled = false;
            await expect(
                fetchCappedContent("ipfs://oversized", {
                    cap: MB, // 1 MB
                    fetch: async () =>
                        stubResponse({
                            contentLength: null, // no header at all — must count off the stream
                            body: streamOf(chunks, undefined, () => {
                                canceled = true;
                            }),
                        }),
                }),
            ).rejects.toThrow(/exceeds the maximum size of 1 MB/);
            // The reader was canceled — the download stopped at the ceiling
            // rather than buffering all 1.75 MB.
            expect(canceled).toBe(true);
        });

        it("never trusts a lying Content-Length — a small header with an oversized body is still aborted", async () => {
            const chunks = Array.from({ length: 6 }, () => new Uint8Array(300 * 1024)); // 1.75 MB
            let canceled = false;
            await expect(
                fetchCappedContent("ipfs://liar", {
                    cap: MB, // 1 MB
                    fetch: async () =>
                        stubResponse({
                            contentLength: 10, // claims 10 bytes, delivers 1.75 MB
                            body: streamOf(chunks, undefined, () => {
                                canceled = true;
                            }),
                        }),
                }),
            ).rejects.toThrow(/exceeds the maximum size of 1 MB/);
            expect(canceled).toBe(true);
        });

        it("returns a non-OK response as { ok: false } with an empty body", async () => {
            const res = await fetchCappedContent("ipfs://missing", {
                fetch: async () =>
                    ({
                        ok: false,
                        status: 404,
                        statusText: "Not Found",
                        headers: { get: () => null },
                        text: async () => "nope",
                    }) as unknown as Response,
            });

            expect(res.ok).toBe(false);
            expect(res.status).toBe(404);
            expect(await res.text()).toBe("");
        });
    });

    describe("the gateway chain (primary, then the build's fallback gateway)", () => {
        afterEach(() => {
            vi.unstubAllEnvs();
            localStorage.removeItem("figaro.user-endpoints");
        });

        const okResponse = (text: string) =>
            ({
                ok: true,
                status: 200,
                statusText: "OK",
                headers: { get: () => null },
                text: async () => text,
            }) as unknown as Response;
        const failedResponse = (status: number) =>
            ({ ok: false, status, statusText: "Gateway Time-out", headers: { get: () => null }, text: async () => "" }) as unknown as Response;

        it("re-reads the same /ipfs/ path on the fallback gateway when the primary read fails", async () => {
            vi.stubEnv("NEXT_PUBLIC_IPFS_FALLBACK_GATEWAY_URL", "https://public.example");
            const seen: string[] = [];
            const res = await fetchCappedContent("http://127.0.0.1:8080/ipfs/QmFresh111111111111111111111111111111111111111/spec.json", {
                fetch: async (u) => {
                    seen.push(u);
                    return new URL(u).origin === "https://public.example" ? okResponse("{}") : failedResponse(504);
                },
            });
            expect(res.ok).toBe(true);
            expect(seen).toEqual(["http://127.0.0.1:8080/ipfs/QmFresh111111111111111111111111111111111111111/spec.json", "https://public.example/ipfs/QmFresh111111111111111111111111111111111111111/spec.json"]);
        });

        it("a thrown network error on the primary also walks to the fallback", async () => {
            vi.stubEnv("NEXT_PUBLIC_IPFS_FALLBACK_GATEWAY_URL", "https://public.example");
            const res = await fetchCappedContent("http://127.0.0.1:8080/ipfs/QmFresh111111111111111111111111111111111111111", {
                fetch: async (u) => {
                    if (u.startsWith("http://127.0.0.1:8080")) throw new TypeError("Failed to fetch");
                    return okResponse("{}");
                },
            });
            expect(res.ok).toBe(true);
        });

        it("returns the LAST outcome when every gateway fails — callers' !ok branch is unchanged", async () => {
            vi.stubEnv("NEXT_PUBLIC_IPFS_FALLBACK_GATEWAY_URL", "https://public.example");
            const res = await fetchCappedContent("http://127.0.0.1:8080/ipfs/QmMissing1111111111111111111111111111111111111", {
                fetch: async (u) => failedResponse(new URL(u).origin === "https://public.example" ? 404 : 504),
            });
            expect(res.ok).toBe(false);
            expect(res.status).toBe(404);
        });

        it("no fallback configured → exactly one read", async () => {
            const seen: string[] = [];
            await fetchCappedContent("http://127.0.0.1:8080/ipfs/QmX1111111111111111111111111111111111111111111", {
                fetch: async (u) => {
                    seen.push(u);
                    return failedResponse(504);
                },
            });
            expect(seen).toHaveLength(1);
        });

        it("a user's own gateway override is the whole chain — no read leaks past it", async () => {
            vi.stubEnv("NEXT_PUBLIC_IPFS_FALLBACK_GATEWAY_URL", "https://public.example");
            localStorage.setItem("figaro.user-endpoints", JSON.stringify({ ipfsGatewayUrl: "http://my-node:8080" }));
            const seen: string[] = [];
            await fetchCappedContent("http://my-node:8080/ipfs/QmX1111111111111111111111111111111111111111111", {
                fetch: async (u) => {
                    seen.push(u);
                    return failedResponse(504);
                },
            });
            expect(seen).toEqual(["http://my-node:8080/ipfs/QmX1111111111111111111111111111111111111111111"]);
        });

        it("an http(s) passthrough locator names its own host — no alternate", async () => {
            vi.stubEnv("NEXT_PUBLIC_IPFS_FALLBACK_GATEWAY_URL", "https://public.example");
            const seen: string[] = [];
            await fetchCappedContent("https://cdn.example.com/doc.json", {
                fetch: async (u) => {
                    seen.push(u);
                    return failedResponse(500);
                },
            });
            expect(seen).toEqual(["https://cdn.example.com/doc.json"]);
        });

        it("the size-cap rejection propagates at once — the content is the same on every gateway", async () => {
            vi.stubEnv("NEXT_PUBLIC_IPFS_FALLBACK_GATEWAY_URL", "https://public.example");
            const seen: string[] = [];
            await expect(
                fetchCappedContent("http://127.0.0.1:8080/ipfs/QmHuge1111111111111111111111111111111111111111", {
                    fetch: async (u) => {
                        seen.push(u);
                        return {
                            ok: true,
                            status: 200,
                            statusText: "OK",
                            headers: { get: (k: string) => (k.toLowerCase() === "content-length" ? String(MAX_IPFS_DOCUMENT_BYTES + 1) : null) },
                            body: new ReadableStream<Uint8Array>({ pull(c) { c.close(); } }),
                            text: async () => "",
                        } as unknown as Response;
                    },
                }),
            ).rejects.toThrow(/exceeds the maximum size/);
            expect(seen).toHaveLength(1);
        });

        it("contentRetryDelayMs: 10 s, 20 s, 40 s, then a 60 s ceiling", () => {
            expect([0, 1, 2, 3, 4, 9].map(contentRetryDelayMs)).toEqual([10_000, 20_000, 40_000, 60_000, 60_000, 60_000]);
        });
    });
});
