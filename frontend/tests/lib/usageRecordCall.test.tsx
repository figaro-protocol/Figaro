/**
 * usageRecordCall — `UsageCounter.recordUse` of one usage write, the call
 * `useUsageRecorder` simulates and sends, and the call whose gas cost the
 * process page shows while it is sent (`usageSendingCall`).
 *
 * The calldata the builder encodes is decoded back to the write's own
 * arguments; the call the hook sends encodes to the same bytes; and the hook
 * holds that call only while the send is in flight. A count exists only once
 * the resolve has landed (the counter refuses an order not yet resolved), so
 * no figure is read before the send.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { decodeFunctionData, encodeFunctionData, type Abi } from "viem";
import { USAGE_COUNTER_ABI, type Commitment } from "@figaro-protocol/sdk";

const COUNTER = "0x00000000000000000000000000000000000c0c01" as const;
const ACCOUNT = "0x70997970c51812dc3a010c7d01b50e0d17dc79c8" as const;
const TX = `0x${"77".repeat(32)}` as const;

const u = vi.hoisted(() => ({
    sent: [] as Array<Record<string, unknown>>,
    /** Holds the wallet's answer until the test releases it. */
    release: undefined as undefined | (() => void),
}));

vi.mock("wagmi", async () => (await import("../support/wagmiMock")).wagmiMock({
    address: () => ACCOUNT,
    client: () => ({
        chain: { id: 31337 },
        simulateContract: async () => ({}),
        waitForTransactionReceipt: async () => ({ status: "success" }),
    }),
}, {
    useWriteContract: () => ({
        writeContractAsync: (config: Record<string, unknown>) => {
            u.sent.push(config);
            return new Promise((resolve) => { u.release = () => resolve(TX); });
        },
    }),
}));
vi.mock("@/lib/rewards/contracts", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/rewards/contracts")>()),
    getUsageCounter: () => COUNTER,
}));

import { usageRecordCall, useUsageRecorder, type UsageWrite } from "@/lib/rewards/useUsageRecorder";

const ORDER: Commitment = {
    processId: `0x${"00".repeat(32)}`,
    buyer: "0x1111111111111111111111111111111111111111",
    seller: "0x2222222222222222222222222222222222222222",
    token: "0x3333333333333333333333333333333333333333",
    payment: 100n,
    runningTotal: 100n,
    checkoutHash: `0x${"cc".repeat(32)}`,
    salt: 1n,
    commitDeadline: 9_999_999_999n,
};
const FIRST: UsageWrite = { order: ORDER, agreementHash: `0x${"a1".repeat(32)}`, processDesignHash: `0x${"d1".repeat(32)}`, proof: [`0x${"e1".repeat(32)}`] };

const calldata = (call: { abi: Abi; functionName: string; args: readonly unknown[] }) =>
    encodeFunctionData({ abi: call.abi, functionName: call.functionName, args: call.args });

beforeEach(() => {
    u.sent = [];
    u.release = undefined;
});

describe("usageRecordCall — the call a usage count sends", () => {
    it("encodes recordUse over the order, the agreement, the process design and the proof, to the counter, from the account", () => {
        const call = usageRecordCall(COUNTER, ACCOUNT, FIRST);
        expect(call).toMatchObject({ address: COUNTER, account: ACCOUNT, functionName: "recordUse" });
        const decoded = decodeFunctionData({ abi: USAGE_COUNTER_ABI as Abi, data: calldata(call) });
        expect(decoded.functionName).toBe("recordUse");
        expect(decoded.args).toEqual([ORDER, FIRST.agreementHash, FIRST.processDesignHash, FIRST.proof]);
    });
});

describe("useUsageRecorder.recordUsage — the call held while it is sent", () => {
    it("sends exactly the builder's calldata, and holds that call only while the send is in flight", async () => {
        const { result } = renderHook(() => useUsageRecorder());
        expect(result.current.sendingCall).toBeNull();
        let sending!: Promise<unknown>;
        await act(async () => {
            sending = result.current.recordUsage(FIRST);
            await new Promise((r) => setTimeout(r, 0));
        });
        expect(u.sent).toHaveLength(1);
        const built = usageRecordCall(COUNTER, ACCOUNT, FIRST);
        expect(calldata(u.sent[0] as unknown as typeof built)).toBe(calldata(built));
        expect(u.sent[0]).toMatchObject({ address: COUNTER, account: ACCOUNT });
        expect(result.current.sendingCall && calldata(result.current.sendingCall)).toBe(calldata(built));
        await act(async () => {
            u.release?.();
            await sending;
        });
        expect(result.current.sendingCall).toBeNull();
    });
});
