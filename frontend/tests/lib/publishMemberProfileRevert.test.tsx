/**
 * usePublishMemberProfile — a registry revert is reported by the contract's
 * error name: `AlreadyRegistered()` (a wallet registered between the read of
 * `registered` and the send) reads as already registered, and
 * `NotRegistered()` (a wallet that left between the read and an update)
 * reads as not registered.
 */
import { describe, expect, it, vi } from "vitest";
import { renderHook } from "@testing-library/react";
import { MEMBERS_REGISTRY_ABI } from "@figaro-protocol/sdk";
import { revertOf } from "../support/contractRevert";
import { caught } from "../support/readStates";
import { w } from "../support/membersRegistryWrites";

vi.mock("@/lib/registries/catalogPublisher", () => ({
    publishMemberCatalog: async () => ({ uri: "ipfs://bafycatalog" }),
}));
vi.mock("@figaro-protocol/sdk", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@figaro-protocol/sdk")>()),
    parseMemberProfileDocument: (doc: unknown) => doc,
}));

import { usePublishMemberProfile } from "@/lib/registries/usePublishMemberProfile";

/** A MembersRegistry revert, from the registry's own ABI. */
const revert = (errorName: string) => revertOf(MEMBERS_REGISTRY_ABI, errorName, [], "register");

function publishCaught(): Promise<Error | undefined> {
    const { result } = renderHook(() => usePublishMemberProfile());
    return caught(() => result.current.publish({
        profileMetadata: { name: "Seller" } as never,
        items: [{ name: "item" } as never],
        wallet: w.wallet,
    }));
}

describe("usePublishMemberProfile — reverts by error name", () => {
    it("reports AlreadyRegistered() as already registered, and sends nothing", async () => {
        w.registered = false;
        (w.client.simulateContract as ReturnType<typeof vi.fn>).mockRejectedValue(revert("AlreadyRegistered"));
        const caught = await publishCaught();
        expect(caught).toBeInstanceOf(Error);
        expect((caught as Error).message).toMatch(/already registered/i);
        expect((caught as Error).message).not.toMatch(/reverted with the following/i);
        expect(w.write).not.toHaveBeenCalled();
    });

    it("reports NotRegistered() as not registered, and sends nothing", async () => {
        w.registered = true;
        (w.client.simulateContract as ReturnType<typeof vi.fn>).mockRejectedValue(revert("NotRegistered"));
        const caught = await publishCaught();
        expect(caught).toBeInstanceOf(Error);
        expect((caught as Error).message).toMatch(/not registered/i);
        expect((caught as Error).message).not.toMatch(/reverted with the following/i);
        expect(w.write).not.toHaveBeenCalled();
    });
});
