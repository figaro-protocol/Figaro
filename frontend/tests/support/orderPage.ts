/**
 * What /orders/view's workspace hook answers in a test that hands the page a
 * process model, and the one-order process two of those tests hand it.
 */
import { present } from "@/lib/shared/networkRead";
import type { OrderNodeModel, ProcessModel } from "@/lib/semantic/models";
import { BUYER, ORDER, PROCESS, SELLER } from "./parties";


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

/**
 * The whole of a `vi.mock("@/hooks/useSemanticProcessWorkspace", …)` factory:
 * the hook answers `workspaceOf` the model the test holds when the page reads.
 *
 *     vi.mock("@/hooks/useSemanticProcessWorkspace", async () => (await import("../support/orderPage")).workspaceMock(() => m.model));
 */
export function workspaceMock(model: () => unknown) {
    return { useSemanticProcessWorkspace: () => workspaceOf(model()) };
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
