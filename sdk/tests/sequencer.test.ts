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
import { recoverTypedDataAddress } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { buildDomain, computeCommitmentProcessId, computeOrderHash } from "../src/commitments.js";
import type { SequencerOp } from "../src/agent/sequencer.js";
import { labelHash, word } from "./hex.js";
import { CHAIN_ID } from "./parties.js";
import { RELAY_SENDS, RELAY_URL, clientOver, recordingRelay } from "./relayClient.js";
import { MADE_UP_SIG as DUMMY_SIG, RELAY_COMMITMENT as testCommitment } from "./madeUpCommitment.js";

// ── Test fixtures ───────────────────────────────────────────────────────────

const ZERO_HASH = word(0);

/** A committed clause's data, whose hash an attestation's witness carries. */
const CLAUSE_DATA = `{"modality":"delivery"}`;

/** What the relay proves for, as its `/status` answer names it. */
const IDENTITY = {
    wire_format_version: RELAY_WIRE_FORMAT_VERSION,
    chain_id: CHAIN_ID,
    batch_verifier: "0x00000000000000000000000000000000000000b7",
    program_vkey: `0x${"5a".repeat(32)}`,
    browser_submit_origins: ["http://localhost:3100"],
} as const;

/** A client whose requests are kept, each answered with the receipt `id`. */
function capturingClient(id: number) {
    const { client, sent } = recordingRelay(() => ({ body: { id, pending: 1 } }));
    /** The body of the latest request, parsed. */
    const posted = () => JSON.parse(sent.at(-1)!.body);
    return { client, sent, posted };
}

// ── Mock fetch factory ──────────────────────────────────────────────────────

/** A client whose relay answers `route`, a method and a path, with `body` under
 *  `status`, and any other route with a 404. */
const clientFor = (route: string, status: number, body: unknown) => clientOver(async (input, init) => {
    if (`${init?.method ?? "GET"} ${new URL(String(input)).pathname}` !== route) {
        return new Response(JSON.stringify({ error: "not found" }), { status: 404 });
    }
    return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
});

// ── Tests ────────────────────────────────────────────────────────────────────

/**
 * Registering never enters a batch. The relay takes the operations of the
 * Rust `KernelOp` (prover/lib/src/types.rs) on `/submit`; the client sends
 * each through one `submit*` method. The
 * check calls every `submit*` method the client has and records what reaches
 * the relay, so a new kind of operation, or one that registers anything, fails
 * here until this list is changed on purpose.
 */
describe("registering never enters a batch: the operations the SDK sends the relay", () => {
    const KERNEL_OPS = ["AttestAsBuyer", "AttestAsSeller", "AttestByWalletCode", "Commit", "Resolve", "ResolveByWalletCode"];
    /** What each `submit*` method sends: the path and the operation's tag. */
    async function sent(): Promise<string[]> {
        const { client, sent: requests } = capturingClient(1);
        const at = { clauseId: ZERO_HASH, stage: 1, contentRef: ZERO_HASH, clauseDataHash: ZERO_HASH, inclusionProof: [] };
        for (const send of Object.values(RELAY_SENDS)) await send(client, testCommitment, at);
        return requests.map((r) => `${new URL(r.url).pathname} ${Object.keys((JSON.parse(r.body) as { operation: Record<string, unknown> }).operation)[0]}`);
    }

    it("the client's submitting methods are exactly the known ones", () => {
        const methods = Object.getOwnPropertyNames(SequencerClient.prototype).filter((n) => n.startsWith("submit")).sort();
        expect(methods).toEqual(Object.keys(RELAY_SENDS).sort());
    });

    it("every operation it sends is a Core operation or an attestation, through the one door", async () => {
        const seen = await sent();
        expect([...new Set(seen.filter((s) => s.startsWith("/submit ")).map((s) => s.slice("/submit ".length)))].sort()).toEqual(KERNEL_OPS);
        expect(seen.filter((s) => !s.startsWith("/submit "))).toEqual([]);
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
        const result = await clientFor("POST /submit", 200, { id: 7 }).submitCommit(testCommitment, DUMMY_SIG, DUMMY_SIG);
        expect(result.id).toBe(7);
    });

    it("submitResolveByWalletCode posts the wallet-code form with its authorization bytes", async () => {
        const { client, posted } = capturingClient(4);
        const authorization = "0x677561726469616e2d617070726f76616c" as const;
        const result = await client.submitResolveByWalletCode(
            ZERO_HASH,
            testCommitment.payment,
            [testCommitment],
            authorization,
        );
        expect(result.id).toBe(4);
        const body = posted() as { operation: Record<string, Record<string, unknown>> };
        expect(Object.keys(body.operation)).toEqual(["ResolveByWalletCode"]);
        expect(body.operation.ResolveByWalletCode).toEqual({
            process_id: ZERO_HASH,
            running_total: testCommitment.payment.toString(),
            commitments: [toSequencerCommitment(testCommitment)],
            authorization,
        });
    });

    it("submitAttestByWalletCode posts the wallet-code form with its role and authorization bytes", async () => {
        const { client, posted } = capturingClient(6);
        const authorization = "0x73657373696f6e2d6b6579" as const;
        const clauseDataHash = labelHash(CLAUSE_DATA);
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
        const body = posted() as { operation: Record<string, Record<string, unknown>> };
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
        const { client, sent: requests } = capturingClient(5);
        const clauseDataHash = labelHash(CLAUSE_DATA);
        const sibling = labelHash("a sibling leaf");
        await client.submitAttestAsSeller({
            target: testCommitment,
            clauseId: ZERO_HASH,
            stage: 0,
            contentRef: ZERO_HASH,
            sellerSig: DUMMY_SIG,
            clauseDataHash,
            inclusionProof: [sibling],
        });
        const raw = requests[0]!.body;
        const body = JSON.parse(raw) as { operation: { AttestAsSeller: { proof: unknown } } };
        expect(body.operation.AttestAsSeller.proof).toEqual({
            clause_data_hash: clauseDataHash,
            inclusion_proof: [sibling],
        });
        expect(raw).not.toContain(CLAUSE_DATA);
    });

    it("submitAttestAsSeller posts the target order alone, the seller's own order", async () => {
        const { client, posted } = capturingClient(4);
        await client.submitAttestAsSeller({
            target: testCommitment,
            clauseId: ZERO_HASH,
            stage: 0,
            contentRef: ZERO_HASH,
            sellerSig: DUMMY_SIG,
            clauseDataHash: labelHash(CLAUSE_DATA),
            inclusionProof: [],
        });
        const body = posted() as { operation: { AttestAsSeller: Record<string, unknown> } };
        expect(body.operation.AttestAsSeller).toHaveProperty("target");
        expect(body.operation.AttestAsSeller).not.toHaveProperty("role");
    });

    it("batchAttestationTypedData signs each role under the verifier's domain, and submitSignedAttestation posts that role's operation", async () => {
        const party = privateKeyToAccount(`0x${"11".repeat(32)}`);
        const verifier = IDENTITY.batch_verifier;
        const chainId = CHAIN_ID;
        const at = {
            target: testCommitment,
            clauseId: labelHash("a clause"),
            stage: 2,
            contentRef: labelHash("some content"),
            clauseDataHash: labelHash(CLAUSE_DATA),
            proof: [labelHash("a sibling leaf")] as const,
        };
        const { client, sent: requests } = recordingRelay();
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
            expect(id).toBe(requests.length);
        }
        const [sellerOp, buyerOp] = requests.map((r) => JSON.parse(r.body).operation as Record<string, Record<string, unknown>>);
        expect(Object.keys(sellerOp!)).toEqual(["AttestAsSeller"]);
        expect(Object.keys(buyerOp!)).toEqual(["AttestAsBuyer"]);
        for (const op of [sellerOp!.AttestAsSeller!, buyerOp!.AttestAsBuyer!]) {
            expect(op).toMatchObject({ clause_id: at.clauseId, stage: at.stage, content_ref: at.contentRef });
            expect(op.proof).toEqual({ clause_data_hash: at.clauseDataHash, inclusion_proof: [...at.proof] });
        }
    });

    it("submit throws SequencerError on 400", async () => {
        const client = clientFor("POST /submit", 400, { error: "bad signature" });

        await expect(
            client.submitCommit(testCommitment, DUMMY_SIG, DUMMY_SIG),
        ).rejects.toThrow(SequencerError);
        await expect(
            client.submitCommit(testCommitment, DUMMY_SIG, DUMMY_SIG),
        ).rejects.toThrow("bad signature");
    });

    const statusClient = (body: unknown) => clientFor("GET /status", 200, body);

    it("status returns the relay's state and what it proves for", async () => {
        const status = await statusClient({
            ...IDENTITY,
            state_root: "0xabc",
            pending_ops: 3,
            batches_settled: 5,
            dead_lettered_ops: 1,
        }).status();
        expect(status.state_root).toBe("0xabc");
        expect(status.pending_ops).toBe(3);
        expect(status.batches_settled).toBe(5);
        expect(status.dead_lettered_ops).toBe(1);
        // What the relay proves for, compared with the chain before anything is sent.
        expect(status.wire_format_version).toBe(RELAY_WIRE_FORMAT_VERSION);
        expect(status.chain_id).toBe(CHAIN_ID);
        expect(status.batch_verifier).toBe(IDENTITY.batch_verifier);
        expect(status.program_vkey).toBe(IDENTITY.program_vkey);
        expect(status.browser_submit_origins).toEqual(["http://localhost:3100"]);
    });

    it("status gives each dropped operation by its id with its own reason", async () => {
        const status = await statusClient({
            ...IDENTITY,
            state_root: "0xabc",
            pending_ops: 0,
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
        const body = { ...identity, state_root: "0xabc", pending_ops: 0, batches_settled: 0 };
        await expect(statusClient(body).status()).rejects.toThrow(SequencerError);
    });

    it("isAvailable returns true when sequencer responds", async () => {
        expect(await statusClient({}).isAvailable()).toBe(true);
    });

    it("isAvailable returns false when the relay answers with an error status", async () => {
        for (const status of [500, 503, 404]) {
            expect(await clientFor("GET /status", status, {}).isAvailable(), String(status)).toBe(false);
        }
    });

    it("isAvailable returns false when sequencer is unreachable", async () => {
        const client = clientOver(async () => {
            throw new Error("connection refused");
        });
        expect(await client.isAvailable()).toBe(false);
    });

    it("strips trailing slashes from URL", async () => {
        const urls: string[] = [];
        const client = clientOver(async (input) => {
            urls.push(String(input));
            return new Response(JSON.stringify({ id: 1 }), { status: 200 });
        }, `${RELAY_URL}///`);
        await client.submitCommit(testCommitment, DUMMY_SIG, DUMMY_SIG);
        expect(urls).toEqual([`${RELAY_URL}/submit`]);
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
        { name: "status", status: 200, call: (c) => c.status() },
    ];

    for (const { name, status, call } of cases) {
        it(`${name}: refuses a body streaming past the cap and stops reading it`, async () => {
            const stream = overCapStream();
            const client = clientOver(async () => new Response(stream.body, { status }));
            await expect(call(client)).rejects.toThrow(/exceeds the \d+-byte cap/);
            expect(stream.pulled()).toBeLessThan(2 * MAX_SEQUENCER_RESPONSE_BYTES);
        });

        it(`${name}: refuses a declared Content-Length over the cap`, async () => {
            const client = clientOver(async () => new Response("{}", {
                status,
                headers: { "content-length": String(MAX_SEQUENCER_RESPONSE_BYTES + 1) },
            }));
            await expect(call(client)).rejects.toThrow(SequencerError);
            await expect(call(client)).rejects.toThrow(/exceeds the \d+-byte cap/);
        });
    }

    it("still reads a refusal's error text under the cap", async () => {
        const client = clientOver(async () => new Response(JSON.stringify({ error: "bad signature" }), { status: 400 }));
        await expect(client.submitCommit(testCommitment, DUMMY_SIG, DUMMY_SIG)).rejects.toThrow("bad signature");
    });
});

describe("the relay client — the edges of each check", () => {
    const GOOD = {
        ...IDENTITY,
        chain_id: 1,
        browser_submit_origins: [],
        state_root: "0xabc",
        pending_ops: 0,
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
    const answering = (res: Response | Record<string, unknown>) => clientOver(async () => res);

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
        for (const count of ["pending_ops", "batches_settled"]) {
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
            return answering(res).submitCommit(testCommitment, DUMMY_SIG, DUMMY_SIG).catch((e: SequencerError) => e);
        };
        for (const [body, message] of [["not json", "Relay Down"], ["", "Relay Down"], ["7", "Sequencer returned 500"], ['{"error":""}', ""], ['{"error":"full"}', "full"]]) {
            const error = await refused(body) as SequencerError;
            expect(error).toBeInstanceOf(SequencerError);
            expect([error.name, error.message, error.statusCode]).toEqual(["SequencerError", message, 500]);
        }
    });

    it("status and quote refuse as a submission does: with the reason the relay states, its status beside it", async () => {
        for (const ask of [(c: SequencerClient) => c.status(), (c: SequencerClient) => c.quote()]) {
            const res = new Response('{"error":"the state store cannot be read"}', { status: 503, statusText: "Service Unavailable" });
            const error = await ask(answering(res)).catch((e: SequencerError) => e) as SequencerError;
            expect(error).toBeInstanceOf(SequencerError);
            expect([error.message, error.statusCode]).toEqual(["the state store cannot be read", 503]);
        }
    });
});
