/**
 * What /orders/view's workspace hook answers in a test that hands the page a
 * process model, and the one-order process two of those tests hand it.
 */
import { present } from "@/lib/shared/networkRead";
import type { OrderNodeModel, ProcessModel } from "@/lib/semantic/models";

export const BUYER = "0x00000000000000000000000000000000000000b1" as const;
export const SELLER = "0x00000000000000000000000000000000000000a1" as const;
export const TOKEN = "0x00000000000000000000000000000000000000c1" as const;
export const PROCESS = `0x${"ba".repeat(32)}`;
export const ORDER = `0x${"0b".repeat(32)}`;

/** The workspace of a process already read, with nothing to act on. */
export function workspaceOf(model: unknown, processAttestations: unknown[] = []) {
    return {
        processModelRead: present(model),
        processModel: model,
        processAttestations,
        runtimeCapabilities: [],
        executableCapabilityIds: new Set(),
        executingCapabilityId: null,
        executeCapability: async () => undefined,
        actionError: null,
        relays: { read: present({ relay: null }) },
    };
}

/** A process of one order from `SELLER` to `BUYER`. */
export function oneOrderProcess(
    order: Partial<OrderNodeModel> & Pick<OrderNodeModel, "state" | "currency">,
    onBatchPath = false,
): ProcessModel {
    const full: OrderNodeModel = {
        orderId: ORDER,
        processId: PROCESS,
        buyer: BUYER,
        seller: SELLER,
        payment: 7n,
        follows: [],
        checkoutHash: `0x${"cc".repeat(32)}`,
        path: onBatchPath ? "batch" : "direct",
        capabilities: [],
        ...order,
    };
    return { processId: PROCESS, rootOrderId: ORDER, currency: order.currency, orders: [full], capabilities: [], onBatchPath };
}
