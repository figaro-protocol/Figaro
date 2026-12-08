#!/usr/bin/env node
// The arithmetic and the source reads of scripts/gamma-point.mjs.
//
//   node --test scripts/test-gamma-point.mjs
//
// Cases: the relay's gas constants and the stream widths read as their source
// files declare them; the stream bytes of a first count and of a further one
// by the grammar; g1 and gn as the sums of what each count adds to a batch,
// gn below g1; the stakes and the least time each is held; a missing input
// refused; the expectations files carrying D, T, K and S, with S equal to the
// deploy script's SEASONING.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
    GAS_PLAN_FILE,
    GAS_PLAN_NAMES,
    LEFT_OUT,
    STREAM_FILE,
    countGas,
    countStreamBytes,
    readExpectations,
    readGasInputs,
    seasoningFromDeployScript,
    stakesHeld,
} from "./gamma-point.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DAY = 86_400n;

test("the gas constants are the ones their source files declare", () => {
    const { plan, stream } = readGasInputs();
    const rs = fs.readFileSync(path.join(root, GAS_PLAN_FILE), "utf8");
    for (const name of GAS_PLAN_NAMES) {
        const line = rs.split("\n").find((l) => l.includes(`const ${name}:`));
        assert.ok(line, `${GAS_PLAN_FILE} declares ${name}`);
        const literal = line.split("=")[1].replace(";", "").trim().replace(/_/g, "");
        assert.equal(plan[name], BigInt(literal), name);
    }
    const os = fs.readFileSync(path.join(root, STREAM_FILE), "utf8");
    for (const name of ["COMMITMENT_BYTES", "SIGNATURE_BYTES"]) {
        const line = os.split("\n").find((l) => l.includes(`const ${name}:`));
        const sum = line.split("=")[1].replace(";", "").split("+").reduce((a, t) => a + Number(t.trim()), 0);
        assert.equal(stream[name], BigInt(sum), name);
    }
});

test("the stream bytes of a first count and of a further one follow the grammar", () => {
    const { stream } = readGasInputs();
    const c = stream.COMMITMENT_BYTES;
    const s = stream.SIGNATURE_BYTES;
    const b = countStreamBytes(stream, 0n);
    assert.equal(b.first.commit, 1n + c + 2n * s);
    assert.equal(b.first.resolve, 35n + s + c);
    assert.equal(b.first.claim, 68n + c);
    assert.equal(countStreamBytes(stream, 3n).first.claim - b.first.claim, 96n);
    assert.equal(b.further.commit, b.first.commit);
    assert.equal(b.further.resolve, c);
    assert.equal(b.further.claim, 2n + c);
    assert.equal(b.first.total, b.first.commit + b.first.resolve + b.first.claim);
});

test("g1 and gn are the sums of what each count adds to a batch, and gn is below g1", () => {
    const inputs = readGasInputs();
    const { plan } = inputs;
    const g = countGas(inputs, 0n);
    const linear = (bytes) => bytes * plan.CALLDATA_NONZERO_BYTE_GAS + (bytes * plan.SETTLE_GAS_PER_STREAM_WORD + 31n) / 32n;
    assert.equal(
        g.first.gas,
        linear(g.bytes.first.total) +
            plan.SETTLE_GAS_PER_STREAM_COMMIT +
            plan.SETTLE_GAS_PER_STREAM_RESOLVED_ORDER +
            plan.SETTLE_GAS_PER_STREAM_RESOLUTION +
            plan.SETTLE_GAS_PER_STREAM_CLAIM +
            plan.SETTLE_GAS_PER_USE,
    );
    assert.equal(
        g.further.gas,
        linear(g.bytes.further.total) +
            plan.SETTLE_GAS_PER_STREAM_COMMIT +
            plan.SETTLE_GAS_PER_STREAM_RESOLVED_ORDER +
            plan.SETTLE_GAS_PER_STREAM_CLAIM +
            plan.SETTLE_GAS_PER_USE,
    );
    assert.ok(g.further.gas < g.first.gas);
});

test("the member stake is held at least S + T, the design stake at least S", () => {
    const h = stakesHeld({ D: 5n, T: 28n * DAY, K: 7n, S: 90n * DAY });
    assert.equal(h.member.wei, 5n);
    assert.equal(h.member.seconds, 118n * DAY);
    assert.equal(h.design.wei, 7n);
    assert.equal(h.design.seconds, 90n * DAY);
});

test("a missing input is refused, never guessed", () => {
    assert.throws(() => stakesHeld({ D: 1n, T: 1n, K: 1n }), /missing input: S/);
    assert.throws(() => stakesHeld({ D: 1n, T: -1n, K: 1n, S: 1n }), /T must not be negative/);
    const dir = fs.mkdtempSync(path.join(fs.realpathSync(process.env.TMPDIR ?? "/tmp"), "gamma-"));
    const file = path.join(dir, "1.expected.json");
    fs.writeFileSync(file, JSON.stringify({ chainId: 1, registries: { membersRegistrationDeposit: "1" }, usageCounter: {} }));
    assert.throws(() => readExpectations(file), /missing input: T, K, S/);
    fs.rmSync(dir, { recursive: true });
});

test("the expectations files carry D, T, K and S, with S the deploy script's SEASONING", () => {
    const S = seasoningFromDeployScript();
    assert.ok(S > 0n);
    for (const id of [1, 11155111, 560048]) {
        const file = path.join(root, `deployments/${id}.expected.json`);
        const e = readExpectations(file);
        const plan = JSON.parse(fs.readFileSync(file, "utf8"));
        assert.equal(e.D, BigInt(plan.registries.membersRegistrationDeposit));
        assert.equal(e.T, BigInt(plan.registries.membersWithdrawalCooldown));
        assert.equal(e.K, BigInt(plan.registries.keyRegistrationDeposit));
        assert.equal(e.S, S, `${id}: usageCounter.seasoning`);
    }
});

test("what is left out is stated", () => {
    assert.ok(LEFT_OUT.some((l) => l.includes("rate of return")));
});
