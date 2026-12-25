/**
 * readRegistrationDeposit: the one read of the stake a registration sends,
 * for the members' registry and the list of keys alike. A read that fails,
 * or answers with anything but an amount, throws and names the registry, so
 * the caller sends nothing; there is no default stake.
 */
import { describe, expect, it, vi } from "vitest";
import type { Abi } from "viem";
import { KEY_REGISTRY_ABI, MEMBERS_REGISTRY_ABI } from "@figaro-protocol/sdk";
import { KEY_REGISTRY_NAME, MEMBERS_REGISTRY_NAME, readRegistrationDeposit } from "@/lib/registries/registrationDeposit";

const REGISTRY = "0x00000000000000000000000000000000000000aa" as const;

describe.each([
    ["the list of keys", KEY_REGISTRY_ABI as Abi, KEY_REGISTRY_NAME],
    ["the members' registry", MEMBERS_REGISTRY_ABI as Abi, MEMBERS_REGISTRY_NAME],
])("readRegistrationDeposit for %s", (_label, abi, name) => {
    it("returns the amount the registry holds, read with the registry's own interface", async () => {
        const readContract = vi.fn(async () => 5n);
        await expect(readRegistrationDeposit({ readContract }, REGISTRY, abi, name)).resolves.toBe(5n);
        expect(readContract).toHaveBeenCalledWith({ address: REGISTRY, abi, functionName: "registrationDeposit" });
    });

    it("a zero stake is an amount", async () => {
        await expect(readRegistrationDeposit({ readContract: async () => 0n }, REGISTRY, abi, name)).resolves.toBe(0n);
    });

    it("a read that fails throws, names the registry and says nothing was sent", async () => {
        const readContract = async () => { throw new Error("endpoint down"); };
        await expect(readRegistrationDeposit({ readContract }, REGISTRY, abi, name)).rejects.toThrow(
            `The registration stake could not be read from ${name}, so nothing was sent: endpoint down`,
        );
    });

    it.each([undefined, null, 5, "5", "0x05"])("an answer that is no amount (%s) throws", async (answer) => {
        await expect(readRegistrationDeposit({ readContract: async () => answer }, REGISTRY, abi, name)).rejects.toThrow(
            `${name} returned no registration stake, so nothing was sent.`,
        );
    });
});
