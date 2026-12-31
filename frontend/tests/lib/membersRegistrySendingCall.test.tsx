/**
 * The members registry's `register` and `updateProfile` take the profile's
 * URI, which exists only once the profile is pinned. So their gas cost is
 * shown from that moment, while the wallet asks: each write hook holds the
 * call it is sending (`sendingCall`), built by the registry's one builder
 * (`membersRegistryCall`), and holds it only while the send is in flight.
 *
 * The call held encodes to the calldata the wallet is sent, decoded here to
 * the profile's URI; `register` carries the stake read from the chain, and
 * `updateProfile` carries none.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import { decodeFunctionData, encodeFunctionData, type Abi } from "viem";
import { MEMBERS_REGISTRY_ABI } from "@figaro-protocol/sdk";
import { TX, CONFIGURED_MEMBERS_REGISTRY as REGISTRY } from "../support/writeSiteMock";
import { STAKE, w } from "../support/membersRegistryWrites";
import { usePublishMemberProfile } from "@/lib/registries/usePublishMemberProfile";
import { useUpdateProfile } from "@/lib/registries/useMembersRegistry";
import type { ContractCall } from "@/lib/shared/contractWrite";

const calldata = (call: Pick<ContractCall, "abi" | "functionName" | "args">) =>
    encodeFunctionData({ abi: call.abi, functionName: call.functionName, args: call.args });

/** What the wallet was asked to send, and the answer it holds until released. */
let sent: Array<Record<string, unknown>>;
let release: undefined | (() => void);
beforeEach(() => {
    sent = [];
    release = undefined;
    w.write.mockImplementation((call) => {
        sent.push(call);
        return new Promise((resolve) => { release = () => resolve(TX); });
    });
});

/** Start `send` and wait until it reaches the wallet; return the send, to
 *  await once the wallet answers (wrapped, so returning it awaits nothing). */
async function inFlight(send: () => Promise<unknown>): Promise<{ sending: Promise<unknown> }> {
    let sending!: Promise<unknown>;
    act(() => { sending = send(); });
    await waitFor(() => expect(sent).toHaveLength(1));
    return { sending };
}

async function answered({ sending }: { sending: Promise<unknown> }) {
    await act(async () => {
        release?.();
        await sending;
    });
}

describe("usePublishMemberProfile — the register call held while it is sent", () => {
    it("holds register(profileURI) with the stake while the wallet asks, as sent, and nothing after", async () => {
        const { result } = renderHook(() => usePublishMemberProfile());
        expect(result.current.sendingCall).toBeNull();
        const sending = await inFlight(() => result.current.publish({
            profileMetadata: { subjectAddress: w.wallet, name: "Member" },
            items: [],
            wallet: w.wallet,
        }));
        expect(sent).toHaveLength(1);
        const held = result.current.sendingCall;
        expect(held).toMatchObject({ address: REGISTRY, account: w.wallet, functionName: "register", value: STAKE });
        expect(calldata(held!)).toBe(calldata(sent[0] as unknown as ContractCall));
        expect(sent[0].value).toBe(STAKE);
        expect(decodeFunctionData({ abi: MEMBERS_REGISTRY_ABI as Abi, data: calldata(held!) }).args).toEqual(["ipfs://bafyprofile"]);
        await answered(sending);
        expect(result.current.sendingCall).toBeNull();
    });

    it("holds updateProfile(profileURI) with no value for a wallet already registered", async () => {
        w.registered = true;
        const { result } = renderHook(() => usePublishMemberProfile());
        const sending = await inFlight(() => result.current.publish({
            profileMetadata: { subjectAddress: w.wallet, name: "Member" },
            items: [],
            wallet: w.wallet,
        }));
        expect(result.current.sendingCall).toMatchObject({ functionName: "updateProfile", value: undefined });
        expect(calldata(result.current.sendingCall!)).toBe(calldata(sent[0] as unknown as ContractCall));
        await answered(sending);
        expect(result.current.sendingCall).toBeNull();
    });
});

describe("useUpdateProfile — the updateProfile call held while it is sent", () => {
    it("holds updateProfile(uri) while the wallet asks, as sent, and nothing after", async () => {
        const { result } = renderHook(() => useUpdateProfile());
        expect(result.current.sendingCall).toBeNull();
        const sending = await inFlight(() => result.current.updateProfile("ipfs://bafynext"));
        const held = result.current.sendingCall;
        expect(held).toMatchObject({ address: REGISTRY, account: w.wallet, functionName: "updateProfile", value: undefined });
        expect(calldata(held!)).toBe(calldata(sent[0] as unknown as ContractCall));
        expect(decodeFunctionData({ abi: MEMBERS_REGISTRY_ABI as Abi, data: calldata(held!) }).args).toEqual(["ipfs://bafynext"]);
        await answered(sending);
        expect(result.current.sendingCall).toBeNull();
    });

    it("holds nothing once a refused simulation ends the send", async () => {
        (w.client.simulateContract as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error("execution reverted"));
        const { result } = renderHook(() => useUpdateProfile());
        await act(async () => {
            await result.current.updateProfile("ipfs://bafynext").catch(() => undefined);
        });
        expect(sent).toHaveLength(0);
        expect(result.current.sendingCall).toBeNull();
    });
});
