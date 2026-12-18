/**
 * Tests for the SequencerClient — submit ops, status, error handling.
 *
 * Uses a mock fetch to simulate the sequencer HTTP API without
 * needing a running sequencer process. The live pipeline (SDK →
 * sequencer binary → FigaroBatchVerifier on Anvil) is batch-e2e.test.ts.
 */
import { describe, it, expect } from "vitest";
import {
    SequencerClient,
    SequencerError,
    toSequencerCommitment,
    toSequencerSig,
    MAX_SEQUENCER_RESPONSE_BYTES,
    RELAY_WIRE_FORMAT_VERSION,
    batchAttestationTypedData,
    parseSequencerStatus,
} from "../src/agent/sequencer.js";
import { keccak256, recoverTypedDataAddress, stringToHex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { buildDomain, computeCommitmentProcessId, computeOrderHash } from "../src/commitments.js";
import type { Commitment } from "../src/types.js";
import type { SequencerOp } from "../src/agent/sequencer.js";

// ── Test fixtures ───────────────────────────────────────────────────────────

const ZERO_HASH = "0x0000000000000000000000000000000000000000000000000000000000000000" as const;
const DUMMY_SIG = "0x" + "ab".repeat(32) + "cd".repeat(32) + "1b" as `0x${string}`;

const testCommitment: Commitment = {
    processId: ZERO_HASH,
    buyer: "0x0000000000000000000000000000000000000001",
    seller: "0x0000000000000000000000000000000000000002",
    token: "0x0000000000000000000000000000000000000003",
    payment: 100n,
    runningTotal: 100n,
    checkoutHash: ZERO_HASH,
    salt: 42n,
    commitDeadline: 9999n,
};

/** A committed clause's data, whose hash an attestation's witness carries. */
const CLAUSE_DATA = `{"modality":"delivery"}`;

// ── Mock fetch factory ──────────────────────────────────────────────────────

function mockFetch(responses: Map<string, { status: number; body: unknown }>): typeof globalThis.fetch {
    return (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input.toString();
        // Extract the path from the URL
        const urlObj = new URL(url);
        const key = `${init?.method ?? "GET"} ${urlObj.pathname}`;
        const resp = responses.get(key);
        if (!resp) {
            return new Response(JSON.stringify({ error: "not found" }), { status: 404 });
        }
        return new Response(JSON.stringify(resp.body), {
            status: resp.status,
            headers: { "Content-Type": "application/json" },
        });
    }) as typeof globalThis.fetch;
}

// ── Tests ────────────────────────────────────────────────────────────────────

/**
 * Registering never enters a batch. The relay takes the operations of the
 * Rust `KernelOp` (prover/lib/src/types.rs) on `/submit` and usage claims on
 * `/submit-usage`; the client sends each through one `submit*` method. The
 * check calls every `submit*` method the client has and records what reaches
 * the relay, so a new kind of operation, or one that registers anything, fails
 * here until this list is changed on purpose.
 */
describe("registering never enters a batch: the operations the SDK sends the relay", () => {
    const KERNEL_OPS = ["AttestAsBuyer", "AttestAsSeller", "AttestByWalletCode", "Commit", "Resolve", "ResolveByWalletCode"];
    const witness = { clauseDataHash: ZERO_HASH, inclusionProof: [] as `0x${string}`[] };
    const calls: Record<string, (c: SequencerClient) => Promise<unknown>> = {
        submit: (c) => c.submit({ type: "Resolve", process_id: ZERO_HASH, running_total: "100", commitments: [], buyer_sig: toSequencerSig(DUMMY_SIG) }),
        submitCommit: (c) => c.submitCommit(testCommitment, DUMMY_SIG, DUMMY_SIG),
        submitResolve: (c) => c.submitResolve(ZERO_HASH, 100n, [testCommitment], DUMMY_SIG),
        submitResolveByWalletCode: (c) => c.submitResolveByWalletCode(ZERO_HASH, 100n, [testCommitment], "0x01"),
        submitAttestAsSeller: (c) => c.submitAttestAsSeller({ target: testCommitment, clauseId: ZERO_HASH, stage: 1, contentRef: ZERO_HASH, sellerSig: DUMMY_SIG, ...witness }),
        submitAttestAsBuyer: (c) => c.submitAttestAsBuyer({ target: testCommitment, clauseId: ZERO_HASH, stage: 1, contentRef: ZERO_HASH, buyerSig: DUMMY_SIG, ...witness }),
        submitSignedAttestation: (c) => c.submitSignedAttestation("buyer", { target: testCommitment, clauseId: ZERO_HASH, stage: 1, contentRef: ZERO_HASH, clauseDataHash: ZERO_HASH, proof: [] }, DUMMY_SIG),
        submitAttestByWalletCode: (c) => c.submitAttestByWalletCode({ role: "Seller", target: testCommitment, clauseId: ZERO_HASH, stage: 1, contentRef: ZERO_HASH, authorization: "0x01", ...witness }),
        submitUsageClaim: (c) => c.submitUsageClaim({
            order: toSequencerCommitment(testCommitment),
            provenance: { agreement_hash: ZERO_HASH, process_design_hash: ZERO_HASH, inclusion_proof: [] },
        }),
    };

    /** What each `submit*` method sends: the path and the operation's tag, or whether the claim carries a provenance. */
    async function sent(): Promise<string[]> {
        const seen: string[] = [];
        const client = new SequencerClient({
            url: "http://localhost:3001",
            fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
                const body = JSON.parse(String(init?.body)) as { operation?: Record<string, unknown>; claim?: { provenance: unknown } };
                const pathname = new URL(String(input)).pathname;
                const tag = body.operation ? Object.keys(body.operation)[0] : `claim:${body.claim!.provenance === null ? "plain" : "provenance"}`;
                seen.push(`${pathname} ${tag}`);
                return new Response(JSON.stringify({ id: 1, pending: 1 }), { status: 200 });
            }) as typeof globalThis.fetch,
        });
        for (const call of Object.values(calls)) await call(client);
        return seen;
    }

    it("the client's submitting methods are exactly the known ones", () => {
        const methods = Object.getOwnPropertyNames(SequencerClient.prototype).filter((n) => n.startsWith("submit")).sort();
        expect(methods).toEqual(Object.keys(calls).sort());
    });

    it("every operation it sends is a Core operation or an attestation, and a claim goes to its own door", async () => {
        const seen = await sent();
        expect([...new Set(seen.filter((s) => s.startsWith("/submit ")).map((s) => s.slice("/submit ".length)))].sort()).toEqual(KERNEL_OPS);
        expect(seen.filter((s) => !s.startsWith("/submit "))).toEqual(["/submit-usage claim:provenance"]);
    });
});

describe("toSequencerCommitment", () => {
    it("converts SDK Commitment to wire format", () => {
        const sc = toSequencerCommitment(testCommitment);
        expect(sc.process_id).toBe(ZERO_HASH);
        expect(sc.buyer).toBe("0x0000000000000000000000000000000000000001");
        expect(sc.payment).toBe("100");
        expect(sc.running_total).toBe("100");
        expect(sc.salt).toBe("42");
        expect(sc.commit_deadline).toBe("9999");
    });
});

describe("toSequencerSig", () => {
    it("splits a 65-byte hex signature into {v, r, s}", () => {
        const sig = toSequencerSig(DUMMY_SIG);
        expect(sig.r).toBe("0x" + "ab".repeat(32));
        expect(sig.s).toBe("0x" + "cd".repeat(32));
        expect(sig.v).toBe(0x1b);
    });

    it("throws on invalid length", () => {
        expect(() => toSequencerSig("0xdead")).toThrow("Invalid signature length");
        expect(() => toSequencerSig(`0x${"zz".repeat(65)}`)).toThrow("Invalid signature: not hex");
    });
});

describe("SequencerClient.toRustEnum", () => {
    it("converts a Commit op to Rust tagged enum format", () => {
        const op: SequencerOp = {
            type: "Commit",
            commitment: toSequencerCommitment(testCommitment),
            buyer_sig: toSequencerSig(DUMMY_SIG),
            seller_sig: toSequencerSig(DUMMY_SIG),
        };
        // The tag becomes the one key, and every other field moves under it
        // unchanged.
        expect(SequencerClient.toRustEnum(op)).toEqual({
            Commit: {
                commitment: toSequencerCommitment(testCommitment),
                buyer_sig: toSequencerSig(DUMMY_SIG),
                seller_sig: toSequencerSig(DUMMY_SIG),
            },
        });
    });

    it("converts a Resolve op to Rust tagged enum format", () => {
        const op: SequencerOp = {
            type: "Resolve",
            process_id: ZERO_HASH,
            running_total: testCommitment.runningTotal.toString(),
            commitments: [toSequencerCommitment(testCommitment)],
            buyer_sig: toSequencerSig(DUMMY_SIG),
        };
        expect(SequencerClient.toRustEnum(op)).toEqual({
            Resolve: {
                process_id: ZERO_HASH,
                running_total: testCommitment.runningTotal.toString(),
                commitments: [toSequencerCommitment(testCommitment)],
                buyer_sig: toSequencerSig(DUMMY_SIG),
            },
        });
    });

    it("converts an AttestAsSeller op with its witness, the coordinator's two arguments", () => {
        const op: SequencerOp = {
            type: "AttestAsSeller",
            target: toSequencerCommitment(testCommitment),
            clause_id: ZERO_HASH,
            stage: 0,
            content_ref: ZERO_HASH,
            seller_sig: toSequencerSig(DUMMY_SIG),
            proof: { clause_data_hash: ZERO_HASH, inclusion_proof: [] },
        };
        expect(SequencerClient.toRustEnum(op)).toEqual({
            AttestAsSeller: {
                target: toSequencerCommitment(testCommitment),
                clause_id: ZERO_HASH,
                stage: 0,
                content_ref: ZERO_HASH,
                seller_sig: toSequencerSig(DUMMY_SIG),
                proof: { clause_data_hash: ZERO_HASH, inclusion_proof: [] },
            },
        });
    });
});

describe("SequencerClient", () => {
    it("submit sends POST /submit and returns operation ID", async () => {
        const client = new SequencerClient({
            url: "http://localhost:3001",
            fetch: mockFetch(
                new Map([["POST /submit", { status: 200, body: { id: 7 } }]]),
            ),
        });

        const result = await client.submitCommit(testCommitment, DUMMY_SIG, DUMMY_SIG);
        expect(result.id).toBe(7);
    });

    it("submitResolveByWalletCode posts the wallet-code form with its authorization bytes", async () => {
        let captured: unknown;
        const client = new SequencerClient({
            url: "http://localhost:3001",
            fetch: (async (_input: RequestInfo | URL, init?: RequestInit) => {
                captured = JSON.parse(init?.body as string);
                return new Response(JSON.stringify({ id: 4 }), { status: 200 });
            }) as typeof globalThis.fetch,
        });
        const authorization = "0x677561726469616e2d617070726f76616c" as const;
        const result = await client.submitResolveByWalletCode(
            ZERO_HASH,
            testCommitment.payment,
            [testCommitment],
            authorization,
        );
        expect(result.id).toBe(4);
        const body = captured as { operation: Record<string, Record<string, unknown>> };
        expect(Object.keys(body.operation)).toEqual(["ResolveByWalletCode"]);
        expect(body.operation.ResolveByWalletCode).toEqual({
            process_id: ZERO_HASH,
            running_total: testCommitment.payment.toString(),
            commitments: [toSequencerCommitment(testCommitment)],
            authorization,
        });
    });

    it("submitAttestByWalletCode posts the wallet-code form with its role and authorization bytes", async () => {
        let captured: unknown;
        const client = new SequencerClient({
            url: "http://localhost:3001",
            fetch: (async (_input: RequestInfo | URL, init?: RequestInit) => {
                captured = JSON.parse(init?.body as string);
                return new Response(JSON.stringify({ id: 6 }), { status: 200 });
            }) as typeof globalThis.fetch,
        });
        const authorization = "0x73657373696f6e2d6b6579" as const;
        const clauseDataHash = keccak256(stringToHex(CLAUSE_DATA));
        const result = await client.submitAttestByWalletCode({
            role: "Seller",
            target: testCommitment,
            clauseId: ZERO_HASH,
            stage: 1,
            contentRef: ZERO_HASH,
            authorization,
            clauseDataHash,
            inclusionProof: [],
        });
        expect(result.id).toBe(6);
        const body = captured as { operation: Record<string, Record<string, unknown>> };
        expect(Object.keys(body.operation)).toEqual(["AttestByWalletCode"]);
        expect(body.operation.AttestByWalletCode).toEqual({
            role: "Seller",
            target: toSequencerCommitment(testCommitment),
            clause_id: ZERO_HASH,
            stage: 1,
            content_ref: ZERO_HASH,
            authorization,
            proof: { clause_data_hash: clauseDataHash, inclusion_proof: [] },
        });
    });

    it("an attestation submission carries the coordinator's arguments and no field for content", async () => {
        let raw = "";
        const client = new SequencerClient({
            url: "http://localhost:3001",
            fetch: (async (_input: RequestInfo | URL, init?: RequestInit) => {
                raw = init?.body as string;
                return new Response(JSON.stringify({ id: 5 }), { status: 200 });
            }) as typeof globalThis.fetch,
        });
        const clauseDataHash = keccak256(stringToHex(CLAUSE_DATA));
        const sibling = keccak256(stringToHex("a sibling leaf"));
        await client.submitAttestAsSeller({
            target: testCommitment,
            clauseId: ZERO_HASH,
            stage: 0,
            contentRef: ZERO_HASH,
            sellerSig: DUMMY_SIG,
            clauseDataHash,
            inclusionProof: [sibling],
        });
        const body = JSON.parse(raw) as { operation: { AttestAsSeller: { proof: unknown } } };
        expect(body.operation.AttestAsSeller.proof).toEqual({
            clause_data_hash: clauseDataHash,
            inclusion_proof: [sibling],
        });
        expect(raw).not.toContain(CLAUSE_DATA);
    });

    it("submitAttestAsSeller posts the target order alone, the seller's own order", async () => {
        let captured: unknown;
        const client = new SequencerClient({
            url: "http://localhost:3001",
            fetch: (async (_input: RequestInfo | URL, init?: RequestInit) => {
                captured = JSON.parse(init?.body as string);
                return new Response(JSON.stringify({ id: 4 }), { status: 200 });
            }) as typeof globalThis.fetch,
        });
        await client.submitAttestAsSeller({
            target: testCommitment,
            clauseId: ZERO_HASH,
            stage: 0,
            contentRef: ZERO_HASH,
            sellerSig: DUMMY_SIG,
            clauseDataHash: keccak256(stringToHex(CLAUSE_DATA)),
            inclusionProof: [],
        });
        const body = captured as { operation: { AttestAsSeller: Record<string, unknown> } };
        expect(body.operation.AttestAsSeller).toHaveProperty("target");
        expect(body.operation.AttestAsSeller).not.toHaveProperty("role");
    });

    it("batchAttestationTypedData signs each role under the verifier's domain, and submitSignedAttestation posts that role's operation", async () => {
        const party = privateKeyToAccount(`0x${"11".repeat(32)}`);
        const verifier = "0x00000000000000000000000000000000000000b7" as const;
        const chainId = 31337;
        const at = {
            target: testCommitment,
            clauseId: keccak256(stringToHex("a clause")),
            stage: 2,
            contentRef: keccak256(stringToHex("some content")),
            clauseDataHash: keccak256(stringToHex(CLAUSE_DATA)),
            proof: [keccak256(stringToHex("a sibling leaf"))] as const,
        };
        const posted: Record<string, Record<string, unknown>>[] = [];
        const client = new SequencerClient({
            url: "http://localhost:3001",
            fetch: (async (_input: RequestInfo | URL, init?: RequestInit) => {
                posted.push(JSON.parse(init?.body as string).operation);
                return new Response(JSON.stringify({ id: posted.length }), { status: 200 });
            }) as typeof globalThis.fetch,
        });
        const orderHash = computeOrderHash(at.target, chainId, verifier);
        // The buyer's typed data also names the process.
        expect(batchAttestationTypedData("buyer", at, chainId, verifier).message)
            .toMatchObject({ processId: computeCommitmentProcessId(at.target, chainId, verifier) });
        for (const role of ["seller", "buyer"] as const) {
            const typed = batchAttestationTypedData(role, at, chainId, verifier);
            expect(typed.domain).toEqual(buildDomain(chainId, verifier));
            expect(typed.message).toMatchObject({ orderHash, clauseId: at.clauseId, stage: at.stage, contentRef: at.contentRef });
            const signature = await party.signTypedData(typed);
            expect(await recoverTypedDataAddress({ ...typed, signature })).toBe(party.address);
            const { id } = await client.submitSignedAttestation(role, at, signature);
            expect(id).toBe(posted.length);
        }
        const [sellerOp, buyerOp] = posted;
        expect(Object.keys(sellerOp!)).toEqual(["AttestAsSeller"]);
        expect(Object.keys(buyerOp!)).toEqual(["AttestAsBuyer"]);
        for (const op of [sellerOp!.AttestAsSeller!, buyerOp!.AttestAsBuyer!]) {
            expect(op).toMatchObject({ clause_id: at.clauseId, stage: at.stage, content_ref: at.contentRef });
            expect(op.proof).toEqual({ clause_data_hash: at.clauseDataHash, inclusion_proof: [...at.proof] });
        }
    });

    it("submit throws SequencerError on 400", async () => {
        const client = new SequencerClient({
            url: "http://localhost:3001",
            fetch: mockFetch(
                new Map([["POST /submit", { status: 400, body: { error: "bad signature" } }]]),
            ),
        });

        await expect(
            client.submitCommit(testCommitment, DUMMY_SIG, DUMMY_SIG),
        ).rejects.toThrow(SequencerError);
        await expect(
            client.submitCommit(testCommitment, DUMMY_SIG, DUMMY_SIG),
        ).rejects.toThrow("bad signature");
    });

    const IDENTITY = {
        wire_format_version: RELAY_WIRE_FORMAT_VERSION,
        chain_id: 31337,
        batch_verifier: "0x00000000000000000000000000000000000000b7",
        program_vkey: `0x${"5a".repeat(32)}`,
        browser_submit_origins: ["http://localhost:3100"],
    };
    const statusClient = (body: unknown) => new SequencerClient({
        url: "http://localhost:3001/",
        fetch: mockFetch(new Map([["GET /status", { status: 200, body }]])),
    });

    it("status returns the relay's state and what it proves for", async () => {
        const status = await statusClient({
            ...IDENTITY,
            state_root: "0xabc",
            pending_ops: 3,
            pending_usage_claims: 0,
            batches_settled: 5,
            dead_lettered_ops: 1,
            dropped_usage_claims: 2,
            last_dropped_claim_error: "dropped at batch formation: UsageOrderNotResolved",
        }).status();
        expect(status.state_root).toBe("0xabc");
        expect(status.pending_ops).toBe(3);
        expect(status.batches_settled).toBe(5);
        // Claims are counted apart from the operations.
        expect(status.dead_lettered_ops).toBe(1);
        expect(status.dropped_usage_claims).toBe(2);
        expect(status.last_dropped_claim_error).toContain("UsageOrderNotResolved");
        // What the relay proves for, compared with the chain before anything is sent.
        expect(status.wire_format_version).toBe(RELAY_WIRE_FORMAT_VERSION);
        expect(status.chain_id).toBe(31337);
        expect(status.batch_verifier).toBe(IDENTITY.batch_verifier);
        expect(status.program_vkey).toBe(IDENTITY.program_vkey);
        expect(status.browser_submit_origins).toEqual(["http://localhost:3100"]);
    });

    it("status gives each dropped operation by its id with its own reason", async () => {
        const status = await statusClient({
            ...IDENTITY,
            state_root: "0xabc",
            pending_ops: 0,
            pending_usage_claims: 0,
            batches_settled: 0,
            dead_lettered_ops: 2,
            last_settle_error: "prove failed: divergence",
            dropped_ops: [
                { id: 4, reason: "dropped at batch formation: a shortfall" },
                { id: 9, reason: "prove failed: divergence" },
            ],
        }).status();
        // A party finds its own operation by the id /submit answered.
        expect(status.dropped_ops?.find((d) => d.id === 4)?.reason).toBe("dropped at batch formation: a shortfall");
        expect(status.dropped_ops?.map((d) => d.id)).toEqual([4, 9]);
    });

    it.each([
        ["no wire format version", { ...IDENTITY, wire_format_version: undefined }],
        ["another wire format version", { ...IDENTITY, wire_format_version: RELAY_WIRE_FORMAT_VERSION + 1 }],
        ["no chain id", { ...IDENTITY, chain_id: undefined }],
        ["no batch verifier", { ...IDENTITY, batch_verifier: undefined }],
        ["a batch verifier that is not an address", { ...IDENTITY, batch_verifier: "0xabc" }],
        ["no program key", { ...IDENTITY, program_vkey: undefined }],
        ["a program key that is not 32 bytes", { ...IDENTITY, program_vkey: "0x5a" }],
        ["no list of browser origins", { ...IDENTITY, browser_submit_origins: undefined }],
        ["a browser origin that is not a string", { ...IDENTITY, browser_submit_origins: [7] }],
        ["a dropped_ops that is not a list", { ...IDENTITY, dropped_ops: { id: 4, reason: "r" } }],
        ["a dropped operation with no id", { ...IDENTITY, dropped_ops: [{ reason: "r" }] }],
        ["a dropped operation whose id is negative", { ...IDENTITY, dropped_ops: [{ id: -1, reason: "r" }] }],
        ["a dropped operation with no reason", { ...IDENTITY, dropped_ops: [{ id: 4 }] }],
    ])("status refuses an answer with %s", async (_name, identity) => {
        const body = { ...identity, state_root: "0xabc", pending_ops: 0, pending_usage_claims: 0, batches_settled: 0 };
        await expect(statusClient(body).status()).rejects.toThrow(SequencerError);
    });

    it("isAvailable returns true when sequencer responds", async () => {
        const client = new SequencerClient({
            url: "http://localhost:3001",
            fetch: mockFetch(
                new Map([
                    ["GET /status", { status: 200, body: {} }],
                ]),
            ),
        });
        expect(await client.isAvailable()).toBe(true);
    });

    it("isAvailable returns false when the relay answers with an error status", async () => {
        for (const status of [500, 503, 404]) {
            const client = new SequencerClient({
                url: "http://localhost:3001",
                fetch: mockFetch(new Map([["GET /status", { status, body: {} }]])),
            });
            expect(await client.isAvailable(), String(status)).toBe(false);
        }
    });

    it("isAvailable returns false when sequencer is unreachable", async () => {
        const client = new SequencerClient({
            url: "http://localhost:3001",
            fetch: (async () => {
                throw new Error("connection refused");
            }) as typeof globalThis.fetch,
        });
        expect(await client.isAvailable()).toBe(false);
    });

    it("strips trailing slashes from URL", async () => {
        let capturedUrl = "";
        const client = new SequencerClient({
            url: "http://localhost:3001///",
            fetch: (async (input: RequestInfo | URL) => {
                capturedUrl = typeof input === "string" ? input : input.toString();
                return new Response(JSON.stringify({ id: 1 }), { status: 200 });
            }) as typeof globalThis.fetch,
        });
        await client.submitCommit(testCommitment, DUMMY_SIG, DUMMY_SIG);
        expect(capturedUrl).toBe("http://localhost:3001/submit");
    });
});

describe("SequencerClient reads every response under MAX_SEQUENCER_RESPONSE_BYTES", () => {
    /** A body that streams past the cap with no Content-Length — the case the
     *  header's fast reject cannot catch: 16 MiB, closed so a whole read
     *  ends. Counts the bytes it was asked for. */
    function overCapStream(): { body: ReadableStream<Uint8Array>; pulled: () => number } {
        const piece = new TextEncoder().encode(`{"id":1,"pad":"${"x".repeat(64 * 1024)}`);
        let pulled = 0;
        const body = new ReadableStream<Uint8Array>({
            pull(controller) {
                pulled += piece.byteLength;
                controller.enqueue(piece);
                if (pulled > 16 * 1024 * 1024) controller.close();
            },
        });
        return { body, pulled: () => pulled };
    }

    const cases: Array<{ name: string; status: number; call: (c: SequencerClient) => Promise<unknown> }> = [
        { name: "submit (accepted)", status: 200, call: (c) => c.submitCommit(testCommitment, DUMMY_SIG, DUMMY_SIG) },
        { name: "submit (refused)", status: 400, call: (c) => c.submitCommit(testCommitment, DUMMY_SIG, DUMMY_SIG) },
        { name: "submitUsageClaim (accepted)", status: 200, call: (c) => c.submitUsageClaim({} as never) },
        { name: "submitUsageClaim (refused)", status: 400, call: (c) => c.submitUsageClaim({} as never) },
        { name: "status", status: 200, call: (c) => c.status() },
    ];

    for (const { name, status, call } of cases) {
        it(`${name}: refuses a body streaming past the cap and stops reading it`, async () => {
            const stream = overCapStream();
            const client = new SequencerClient({
                url: "http://localhost:3001",
                fetch: (async () => new Response(stream.body, { status })) as typeof globalThis.fetch,
            });
            await expect(call(client)).rejects.toThrow(/exceeds the \d+-byte cap/);
            expect(stream.pulled()).toBeLessThan(2 * MAX_SEQUENCER_RESPONSE_BYTES);
        });

        it(`${name}: refuses a declared Content-Length over the cap`, async () => {
            const client = new SequencerClient({
                url: "http://localhost:3001",
                fetch: (async () => new Response("{}", {
                    status,
                    headers: { "content-length": String(MAX_SEQUENCER_RESPONSE_BYTES + 1) },
                })) as typeof globalThis.fetch,
            });
            await expect(call(client)).rejects.toThrow(SequencerError);
            await expect(call(client)).rejects.toThrow(/exceeds the \d+-byte cap/);
        });
    }

    it("still reads a refusal's error text under the cap", async () => {
        const client = new SequencerClient({
            url: "http://localhost:3001",
            fetch: (async () => new Response(JSON.stringify({ error: "bad signature" }), { status: 400 })) as typeof globalThis.fetch,
        });
        await expect(client.submitCommit(testCommitment, DUMMY_SIG, DUMMY_SIG)).rejects.toThrow("bad signature");
    });
});

describe("the relay client — the edges of each check", () => {
    const GOOD = {
        wire_format_version: RELAY_WIRE_FORMAT_VERSION,
        chain_id: 1,
        batch_verifier: "0x00000000000000000000000000000000000000b7",
        program_vkey: `0x${"5a".repeat(32)}`,
        browser_submit_origins: [],
        state_root: "0xabc",
        pending_ops: 0,
        pending_usage_claims: 0,
        batches_settled: 0,
    };
    const refusal = (body: unknown): string => {
        try {
            parseSequencerStatus(body, 200);
        } catch (e) {
            expect(e).toBeInstanceOf(SequencerError);
            return (e as Error).message;
        }
        return "accepted";
    };
    const said = (what: string) => `the relay's /status answer ${what}`;
    const answering = (res: Response | Record<string, unknown>) =>
        new SequencerClient({ url: "http://relay.test", fetch: (async () => res) as unknown as typeof globalThis.fetch });

    it("takes the smallest answer the format allows, a chain id of 1 and every count at 0", () => {
        expect(parseSequencerStatus(GOOD)).toEqual(GOOD);
        expect(refusal({ ...GOOD, dropped_ops: [{ id: 0, reason: "r" }] })).toBe("accepted");
    });

    it("refuses by name a body that is no object", () => {
        for (const body of [null, 7, "text", [], undefined]) expect(refusal(body)).toBe(said("is not an object"));
    });

    it("refuses a chain id that is zero, negative, a fraction or a string", () => {
        for (const chain_id of [0, -1, 1.5, "1"]) expect(refusal({ ...GOOD, chain_id })).toBe(said("names no chain id"));
    });

    it("refuses a browser origin that is no string, a number or an absent value alike", () => {
        for (const origin of [7, undefined, null]) {
            expect(refusal({ ...GOOD, browser_submit_origins: ["http://a.example", origin] })).toBe(said("names no list of browser origins"));
        }
    });

    it("refuses a state root that is absent or a number", () => {
        for (const state_root of [undefined, 7]) expect(refusal({ ...GOOD, state_root })).toBe(said("names no state root"));
    });

    it("refuses each count that is absent, negative, a fraction or a string, by the count's name", () => {
        for (const count of ["pending_ops", "pending_usage_claims", "batches_settled"]) {
            for (const value of [undefined, -1, 1.5, "3"]) {
                expect(refusal({ ...GOOD, [count]: value })).toBe(said(`carries no ${count} count`));
            }
        }
    });

    it("refuses a dropped operation that is null, a list or a number, and one whose reason is a number", () => {
        for (const entry of [null, [], 7, { id: 4, reason: 7 }]) {
            expect(refusal({ ...GOOD, dropped_ops: [{ id: 1, reason: "r" }, entry] })).toBe(said("carries a dropped_ops that is not a list of ids with reasons"));
        }
    });

    it("refuses a dropped_ops of null: null is not absent", () => {
        expect(refusal({ ...GOOD, dropped_ops: null })).toBe(said("carries a dropped_ops that is not a list of ids with reasons"));
    });

    it("refuses a signature longer than 65 bytes", () => {
        expect(() => toSequencerSig(`${DUMMY_SIG}00`)).toThrow("Invalid signature length: expected 130 hex chars, got 132");
    });

    it("names a refusal after the response: the status text for a body that is no JSON, the error field as it is, the status otherwise", async () => {
        const refused = async (body: string) => {
            const res = new Response(body, { status: 500, statusText: "Relay Down" });
            return answering(res).submitUsageClaim({ order: toSequencerCommitment(testCommitment), provenance: null }).catch((e: SequencerError) => e);
        };
        for (const [body, message] of [["not json", "Relay Down"], ["", "Relay Down"], ["7", "Sequencer returned 500"], ['{"error":""}', ""], ['{"error":"full"}', "full"]]) {
            const error = await refused(body) as SequencerError;
            expect(error).toBeInstanceOf(SequencerError);
            expect([error.name, error.message, error.statusCode]).toEqual(["SequencerError", message, 500]);
        }
    });

    it("status waits for the refused body to be let go before it throws, and names the status", async () => {
        let released = false;
        const res = {
            ok: false, status: 503, statusText: "Busy",
            body: { cancel: () => new Promise<void>((resolve) => setTimeout(() => { released = true; resolve(); }, 10)) },
        };
        const error = await answering(res).status().catch((e: SequencerError) => e) as SequencerError;
        expect([error.message, error.statusCode]).toEqual(["Status request failed: Busy", 503]);
        expect(released).toBe(true);
    });
});
