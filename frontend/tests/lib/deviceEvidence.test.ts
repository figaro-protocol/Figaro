/**
 * deviceEvidence — the public artifact a device capture pins.
 *
 * Proves: each identifier the public artifact carries (a tag's serial, a
 * Bluetooth device id) is a fingerprint over the capture's own blinding
 * value. The same serial captured for two orders gives two fingerprints, so
 * an outsider links no two orders by it. The holder of the raw capture, the
 * blinding value inside it, recomputes each fingerprint and the raw
 * capture's hash, as a forum does when the holder discloses it. An outsider
 * who holds the serial and the public artifact matches neither.
 *
 * And: the raw capture is the capturing wallet's own. It is kept under that
 * wallet on its chain, so a second wallet in the same browser reads none of
 * it; a capture left under the store's earlier key, which names no wallet, is
 * read as no one's; and the holder's export, import and removal of its private
 * entries carry its captures.
 */
import { describe, expect, it, vi } from "vitest";
import { keccak256, toHex, type Hex } from "viem";
import { canonicalContentHash } from "@figaro-protocol/sdk";
import { SELLER_2 } from "../support/parties";

vi.mock("@/lib/shared/deviceLocation", () => ({
    getDeviceLocation: async () => ({ lat: 52.3702, lon: 4.8952, accuracyM: 12 }),
}));

import {
    blindedIdentifierFingerprint,
    captureEvidence,
    findRetainedRawCapture,
    forgetRetainedRawCapture,
    heldRawCaptures,
    retainRawCapture,
    toPublicEvidence,
    type DeviceEvidence,
    type RetainedRawCapture,
} from "@/lib/shared/deviceEvidence";
import {
    countHeldWitnessContent,
    exportKeptWitnessContent,
    forgetHeldWitnessContent,
    importKeptWitnessContent,
} from "@/lib/core/witnessContent";

const SERIAL = "04:a2:2b:1a:6f:5d:80";
const DEVICE_ID = "Xq3vK0mB2c1yLx9w+Q==";
const CAPTURED_AT = "2025-01-01T10:00:00.000Z";

/** One tag read, as a capture for one order holds it. */
function nfcCapture(blinding: Hex): DeviceEvidence {
    return {
        kind: "nfc-tap",
        capturedAt: CAPTURED_AT,
        tagSerialNumber: SERIAL,
        tagRecords: [{ recordType: "text", text: "locker 12" }],
        blinding,
    };
}

/** The blinding value each order's capture drew (`captureEvidence` draws
 *  one through `freshBlindingHex`; fixed here so the test is repeatable). */
const VALUE_FOR_ORDER_ONE =`0x${"a1".repeat(32)}` as Hex;
const VALUE_FOR_ORDER_TWO = `0x${"b2".repeat(32)}` as Hex;

describe("the public artifact of a device capture", () => {
    it("one serial captured for two orders gives two different public fingerprints", () => {
        const one = toPublicEvidence(nfcCapture(VALUE_FOR_ORDER_ONE));
        const two = toPublicEvidence(nfcCapture(VALUE_FOR_ORDER_TWO));
        expect(one.tagSerialHash).toMatch(/^0x[0-9a-f]{64}$/);
        expect(one.tagSerialHash).not.toBe(two.tagSerialHash);
        expect(one.rawCaptureHash).not.toBe(two.rawCaptureHash);
    });

    it("the holder of the raw capture recomputes each fingerprint from it, blinding value included", () => {
        for (const raw of [nfcCapture(VALUE_FOR_ORDER_ONE), nfcCapture(VALUE_FOR_ORDER_TWO)]) {
            const pinned = toPublicEvidence(raw);
            expect(blindedIdentifierFingerprint(raw.blinding, raw.tagSerialNumber!)).toBe(pinned.tagSerialHash);
            expect(canonicalContentHash(raw)).toBe(pinned.rawCaptureHash);
        }
    });

    it("an outsider with the serial and the pinned artifact matches neither fingerprint", () => {
        const pinned = toPublicEvidence(nfcCapture(VALUE_FOR_ORDER_ONE));
        const guess = keccak256(toHex(SERIAL));
        expect(pinned.tagSerialHash).not.toBe(guess);
        // Rebuilding the raw capture from the public fields and the guessed
        // serial, without the blinding value, misses the raw capture's hash.
        const { blinding: _withheld, ...unblinded } = nfcCapture(VALUE_FOR_ORDER_ONE);
        expect(canonicalContentHash(unblinded)).not.toBe(pinned.rawCaptureHash);
        // The pinned artifact carries neither the serial nor the value.
        const published = JSON.stringify(pinned);
        expect(published).not.toContain(SERIAL);
        expect(published).not.toContain(VALUE_FOR_ORDER_ONE.slice(2));
    });

    // A revelation is checked against the pinned hash. Two captures equal as
    // data hash alike whatever order their keys were written in, since the
    // hash is over the canonical form; a changed value hashes otherwise.
    it("the raw capture's hash is canonical: key order does not change it, a value does", () => {
        const raw = nfcCapture(VALUE_FOR_ORDER_ONE);
        const reordered: DeviceEvidence = {
            blinding: raw.blinding,
            tagRecords: [{ text: "locker 12", recordType: "text" }],
            tagSerialNumber: raw.tagSerialNumber,
            capturedAt: raw.capturedAt,
            kind: raw.kind,
        };
        expect(JSON.stringify(reordered)).not.toBe(JSON.stringify(raw));
        expect(toPublicEvidence(reordered).rawCaptureHash).toBe(toPublicEvidence(raw).rawCaptureHash);
        const changed: DeviceEvidence = { ...raw, tagRecords: [{ recordType: "text", text: "locker 13" }] };
        expect(toPublicEvidence(changed).rawCaptureHash).not.toBe(toPublicEvidence(raw).rawCaptureHash);
    });

    it("a Bluetooth device id is held to the same rule", () => {
        const sighting = (blinding: Hex): DeviceEvidence => ({ kind: "ble-sighting", capturedAt: CAPTURED_AT, deviceName: "lock", deviceId: DEVICE_ID, blinding });
        const one = toPublicEvidence(sighting(VALUE_FOR_ORDER_ONE));
        const two = toPublicEvidence(sighting(VALUE_FOR_ORDER_TWO));
        expect(one.deviceIdHash).not.toBe(two.deviceIdHash);
        expect(one.deviceIdHash).toBe(blindedIdentifierFingerprint(VALUE_FOR_ORDER_ONE, DEVICE_ID));
        expect(one.deviceIdHash).not.toBe(keccak256(toHex(DEVICE_ID)));
    });

    it("each capture draws its own blinding value", async () => {
        const first = await captureEvidence("geolocation-cross-check");
        const second = await captureEvidence("geolocation-cross-check");
        expect(first.blinding).toMatch(/^0x[0-9a-f]{64}$/);
        expect(first.blinding).not.toBe(second.blinding);
        expect(toPublicEvidence(first).rawCaptureHash).not.toBe(toPublicEvidence(second).rawCaptureHash);
    });

    it("refuses a capture whose blinding value is missing or zero", () => {
        expect(() => toPublicEvidence(nfcCapture(`0x${"00".repeat(32)}`))).toThrow(/blinding/);
        expect(() => toPublicEvidence({ ...nfcCapture(VALUE_FOR_ORDER_ONE), blinding: undefined as unknown as Hex })).toThrow(/blinding/);
    });
});

describe("a raw capture belongs to the wallet that made it, on its chain", () => {
    const FIRST = { address: "0x00000000000000000000000000000000000000a1", chainId: 31337 };
    const SECOND = { address: SELLER_2, chainId: 31337 };
    const FIRST_ON_OTHER_CHAIN = { address: FIRST.address, chainId: 11155111 };
    const URI = "ipfs://bafkreiaaaacapture";

    function retained(blinding: Hex = VALUE_FOR_ORDER_ONE, uri = URI): RetainedRawCapture {
        const raw = nfcCapture(blinding);
        return { uri, cid: uri.slice("ipfs://".length), rawCaptureHash: toPublicEvidence(raw).rawCaptureHash, raw };
    }

    it("two wallets in one browser: the second reads nothing of the first's captures", () => {
        window.localStorage.clear();
        expect(retainRawCapture(FIRST, retained())).toBe(true);
        expect(findRetainedRawCapture(FIRST, URI)?.raw.tagSerialNumber).toBe(SERIAL);
        expect(heldRawCaptures(FIRST)).toHaveLength(1);
        for (const other of [SECOND, FIRST_ON_OTHER_CHAIN, null, undefined]) {
            expect(findRetainedRawCapture(other, URI)).toBeNull();
            expect(heldRawCaptures(other)).toEqual([]);
            expect(countHeldWitnessContent(other)).toBe(0);
            expect(exportKeptWitnessContent(other)).toBeNull();
        }
        // The second wallet's removal leaves the first wallet's capture where it is.
        forgetRetainedRawCapture(SECOND, URI);
        expect(forgetHeldWitnessContent(SECOND)).toBe(0);
        expect(findRetainedRawCapture(FIRST, URI)).not.toBeNull();
    });

    it("with no wallet connected a capture is not kept", () => {
        window.localStorage.clear();
        expect(retainRawCapture(null, retained())).toBe(false);
        expect(window.localStorage.length).toBe(0);
    });

    it("a capture whose raw does not hash to the hash it names is neither kept nor read", () => {
        window.localStorage.clear();
        const forged = { ...retained(), rawCaptureHash: toPublicEvidence(nfcCapture(VALUE_FOR_ORDER_TWO)).rawCaptureHash };
        expect(retainRawCapture(FIRST, forged)).toBe(false);
        expect(findRetainedRawCapture(FIRST, URI)).toBeNull();
    });

    it("captures left under the earlier key, which names no wallet, are read as no one's and left where they are", () => {
        window.localStorage.clear();
        window.localStorage.setItem("figaro-evidence-raw-captures", JSON.stringify([retained()]));
        for (const holder of [FIRST, SECOND]) {
            expect(findRetainedRawCapture(holder, URI)).toBeNull();
            expect(heldRawCaptures(holder)).toEqual([]);
            expect(exportKeptWitnessContent(holder)).toBeNull();
            expect(forgetHeldWitnessContent(holder)).toBe(0);
        }
        expect(window.localStorage.getItem("figaro-evidence-raw-captures")).not.toBeNull();
    });

    it("the holder's export carries its captures, and its import brings them back under the same wallet only", () => {
        window.localStorage.clear();
        retainRawCapture(FIRST, retained(VALUE_FOR_ORDER_ONE, URI));
        retainRawCapture(FIRST, retained(VALUE_FOR_ORDER_TWO, `${URI}2`));
        expect(countHeldWitnessContent(FIRST)).toBe(2);
        const file = exportKeptWitnessContent(FIRST)!;
        expect((JSON.parse(file) as { captures: unknown[] }).captures).toHaveLength(2);

        expect(forgetHeldWitnessContent(FIRST)).toBe(2);
        expect(heldRawCaptures(FIRST)).toEqual([]);

        expect(importKeptWitnessContent(SECOND, file).refusal).toMatch(/another wallet/);
        expect(heldRawCaptures(SECOND)).toEqual([]);

        expect(importKeptWitnessContent(FIRST, file)).toEqual({ kept: 2, dropped: 0, refusal: null });
        expect(findRetainedRawCapture(FIRST, URI)?.raw.blinding).toBe(VALUE_FOR_ORDER_ONE);
        expect(findRetainedRawCapture(FIRST, `${URI}2`)?.raw.blinding).toBe(VALUE_FOR_ORDER_TWO);
    });

    it("an imported capture that fails its hash is dropped", () => {
        window.localStorage.clear();
        retainRawCapture(FIRST, retained());
        const parsed = JSON.parse(exportKeptWitnessContent(FIRST)!) as { captures: RetainedRawCapture[] };
        parsed.captures[0] = { ...parsed.captures[0], raw: { ...parsed.captures[0].raw, tagSerialNumber: "00:00" } };
        forgetHeldWitnessContent(FIRST);
        expect(importKeptWitnessContent(FIRST, JSON.stringify(parsed))).toEqual({ kept: 0, dropped: 1, refusal: null });
        expect(heldRawCaptures(FIRST)).toEqual([]);
    });
});
