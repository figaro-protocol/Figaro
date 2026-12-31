/**
 * A member's catalog as discovery reads it: one service at `price`, and a
 * binding of each process design hash in `boundTo`. `over` names what else the
 * profile publishes.
 */
import type { Hex } from "@figaro-protocol/sdk";
import type { MemberCatalog } from "@/lib/registries/types";

/** A cart's line of "Sample", at the price and quantity given. */
export const sampleLine = (price: string, quantity: number) => ({ catalogItemId: "i1", name: "Sample", price, quantity });

export function memberCatalog(address: string, price: string, boundTo: Hex[], over: Partial<MemberCatalog> = {}): MemberCatalog {
    return {
        name: address.slice(0, 8),
        address,
        description: "",
        specialty: "",
        items: [{ id: "service", name: "Service", description: "Service", price, available: true }],
        processDesignBindings: boundTo.map((processDesignHash, i) => ({ bindingId: `b-${i}`, subjectAddress: address, processDesignHash })),
        ...over,
    } as MemberCatalog;
}
