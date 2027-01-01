/**
 * The process graph (`components/runtime/TopologyCanvas.tsx`) and its node
 * (`components/runtime/topology/OrderNode.tsx`).
 *
 * The canvas lays the orders out by depth, draws an edge only for a parent it
 * was given, and in designer mode gives each node its authoring controls. The
 * node shows a live order's figures and parties, or a draft order's composed
 * terms; it never shows an amount before the token's decimals are read.
 *
 * React Flow needs a measured layout the test browser does not have, so a
 * stand-in renders each node through the canvas's own node type at the
 * position the canvas gave it, and each edge as an element that carries it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import type { ComponentType, ReactNode } from "react";
import { TopologyCanvas } from "@/components/runtime/TopologyCanvas";
import { OrderState, type Order } from "@/lib/core/store";
import { colorVar } from "@/lib/shared/designTokenValues";

type FlowNode = { id: string; type: string; position: { x: number; y: number }; data: unknown };
type FlowEdge = { id: string; source: string; target: string; animated: boolean; style: { stroke: string } };

const m = vi.hoisted(() => ({
    fitBounds: vi.fn(),
    fitView: vi.fn(),
    agreements: new Map<string, unknown>(),
    agreementsAskedFor: [] as unknown[],
    specs: new Map<string, { clauseId: string; version: number }>(),
    describe: vi.fn(),
}));

vi.mock("@xyflow/react", async () => {
    const { useState } = await import("react");
    const useListState = <T,>(initial: T) => {
        const [value, set] = useState(initial);
        return [value, set, () => undefined] as const;
    };
    return {
        ReactFlow: (props: {
            nodes: FlowNode[];
            edges: FlowEdge[];
            nodeTypes: Record<string, ComponentType<{ data: unknown }>>;
            onNodeClick?: (e: unknown, node: FlowNode) => void;
            onNodeDoubleClick?: (e: unknown, node: FlowNode) => void;
            children?: ReactNode;
        }) => (
            <div data-testid="flow">
                {props.nodes.map((node) => {
                    const NodeView = props.nodeTypes[node.type];
                    return (
                        <div
                            key={node.id}
                            data-testid={`placed-${node.id}`}
                            data-at={`${node.position.x},${node.position.y}`}
                            onClick={(e) => props.onNodeClick?.(e, node)}
                            onDoubleClick={(e) => props.onNodeDoubleClick?.(e, node)}
                        >
                            <NodeView data={node.data} />
                        </div>
                    );
                })}
                {props.edges.map((edge) => (
                    <i key={edge.id} data-testid="edge" data-edge={`${edge.source}>${edge.target}`} data-animated={String(edge.animated)} data-stroke={edge.style.stroke} />
                ))}
                {props.children}
            </div>
        ),
        useNodesState: useListState,
        useEdgesState: useListState,
        useReactFlow: () => ({ fitBounds: m.fitBounds, fitView: m.fitView }),
        Handle: () => null,
        Controls: () => null,
        Background: () => null,
        MiniMap: () => <div data-testid="minimap" />,
        Position: { Top: "top", Bottom: "bottom" },
        MarkerType: { ArrowClosed: "arrowclosed" },
    };
});
vi.mock("@/hooks/useProcessAgreements", () => ({
    useAgreementsOfOrders: (orders: unknown) => {
        m.agreementsAskedFor.push(orders);
        return m.agreements;
    },
}));
vi.mock("@/lib/shared/clauseSpecSource", () => ({
    getClauseSpec: (key: string) => m.specs.get(key),
    describeClause: m.describe,
}));

const BUYER = "0x00000000000000000000000000000000000000B1";
const SELLER = "0x00000000000000000000000000000000000000C2";
const id = (n: number) => `0x${String(n).repeat(64)}`;
const [A, B, C, D] = [id(1), id(2), id(3), id(4)];

function order(orderHash: string, follows: string[] | undefined, over: Partial<Order> = {}): Order {
    return {
        orderHash,
        processId: id(9),
        buyer: BUYER,
        seller: SELLER,
        payment: 1_500_000n,
        runningTotal: 4_000_000n,
        state: OrderState.Active,
        sellerBond: 8_000_000n,
        buyerBond: 3_000_000n,
        ...(follows ? { follows } : {}),
        ...over,
    } as Order;
}

const at = (orderHash: string) => screen.getByTestId(`placed-${orderHash}`).getAttribute("data-at");
const node = (orderHash: string) => within(screen.getByTestId(`order-node-${orderHash}`));
const edges = () => screen.queryAllByTestId("edge").map((e) => e.getAttribute("data-edge"));

beforeEach(() => {
    vi.clearAllMocks();
    m.agreements = new Map();
    m.agreementsAskedFor = [];
    m.specs = new Map();
    m.describe.mockImplementation((key: string) => ({ clauseKey: key, title: `title of ${key}`, fields: [], blinded: false }));
});

afterEach(() => {
    vi.useRealTimers();
});

describe("TopologyCanvas, its header and empty state", () => {
    it("with no order says so under its default title and subtitle, and draws no graph", () => {
        render(<TopologyCanvas orders={[]} />);
        expect(screen.getByRole("heading", { name: "Process Topology" })).toBeInTheDocument();
        expect(screen.getByText("Visual representation of the value-added process")).toBeInTheDocument();
        expect(screen.getByTestId("no-orders")).toHaveTextContent("No orders yet");
        expect(screen.queryByTestId("flow")).toBeNull();
    });

    it("shows the title and the empty subtitle it is given", () => {
        render(<TopologyCanvas orders={[]} title="This process" emptySubtitle="Nothing committed yet" />);
        expect(screen.getByRole("heading", { name: "This process" })).toBeInTheDocument();
        expect(screen.getByText("Nothing committed yet")).toBeInTheDocument();
    });

    it("counts one order in the singular, and no empty state", () => {
        render(<TopologyCanvas orders={[order(A, [])]} />);
        expect(screen.getByText("1 order")).toBeInTheDocument();
        expect(screen.queryByTestId("no-orders")).toBeNull();
    });

    it("counts several orders and names the viewed process by the start of its id", () => {
        render(<TopologyCanvas orders={[order(A, []), order(B, [A])]} viewedProcessId={id(9)} />);
        expect(screen.getByText(`2 orders · ${id(9).slice(0, 10)}…`)).toBeInTheDocument();
    });

    it("has no header in designer mode", () => {
        render(<TopologyCanvas orders={[order(A, [])]} designerMode />);
        expect(screen.queryByRole("heading")).toBeNull();
        expect(screen.queryByText("1 order")).toBeNull();
    });

    it("reads the agreements of the orders it is given", () => {
        const orders = [order(A, [])];
        render(<TopologyCanvas orders={orders} />);
        expect(m.agreementsAskedFor).toContain(orders);
    });

    it("shows a minimap only for more than four orders", () => {
        const four = [order(A, []), order(B, [A]), order(C, [A]), order(D, [A])];
        const { unmount } = render(<TopologyCanvas orders={four} />);
        expect(screen.queryByTestId("minimap")).toBeNull();
        unmount();
        render(<TopologyCanvas orders={[...four, order(id(5), [A])]} />);
        expect(screen.getByTestId("minimap")).toBeInTheDocument();
    });
});

describe("TopologyCanvas, the layout and the edges", () => {
    it("puts a root at the top left, and its children side by side one row down", () => {
        render(<TopologyCanvas orders={[order(A, []), order(B, [A]), order(C, [A])]} />);
        expect(at(A)).toBe("40,40");
        expect(at(B)).toBe("40,206");
        expect(at(C)).toBe("236,206");
    });

    it("steps a lone order of each row to the right, by no more than three steps", () => {
        const chain = [order(A, []), order(B, [A]), order(C, [B]), order(D, [C]), order(id(5), [D])];
        render(<TopologyCanvas orders={chain} />);
        expect([A, B, C, D, id(5)].map(at)).toEqual(["40,40", "64,206", "88,372", "112,538", "112,704"]);
    });

    it("places an order under the deepest of its parents", () => {
        render(<TopologyCanvas orders={[order(A, []), order(B, [A]), order(C, [A, B])]} />);
        expect(at(C)).toBe("88,372");
    });

    it("draws one edge from each parent to its child, and none to a root", () => {
        render(<TopologyCanvas orders={[order(A, []), order(B, [A]), order(C, [A, B])]} />);
        expect(edges()).toEqual([`${A}>${B}`, `${A}>${C}`, `${B}>${C}`]);
    });

    it("draws no edge from a parent it was not given, nor from an order to itself", () => {
        render(<TopologyCanvas orders={[order(A, [A, id(8)]), order(B, [A])]} />);
        expect(edges()).toEqual([`${A}>${B}`]);
    });

    it("invents no edge for a committed order whose agreement is not read", () => {
        render(<TopologyCanvas orders={[order(A, undefined), order(B, undefined)]} />);
        expect(edges()).toEqual([]);
        expect(at(A)).toBe("40,40");
        expect(at(B)).toBe("236,40");
    });

    it.each<[string, Partial<Order>]>([
        ["a resolved one", { state: OrderState.Resolved }],
        ["one of a resolved process whose own event was not read", { processResolved: true }],
    ])("animates the edge into an active order in the success color, and stills the edge into %s in ink", (_name, resolved) => {
        render(<TopologyCanvas orders={[order(A, []), order(B, [A]), order(C, [A], resolved)]} />);
        const [toActive, toResolved] = screen.getAllByTestId("edge");
        expect(toActive).toHaveAttribute("data-animated", "true");
        expect(toActive).toHaveAttribute("data-stroke", colorVar.success);
        expect(toResolved).toHaveAttribute("data-animated", "false");
        expect(toResolved).toHaveAttribute("data-stroke", colorVar.ink.body);
    });
});

describe("TopologyCanvas, acting on a node", () => {
    it("a click selects the order", () => {
        const onSelectNode = vi.fn();
        render(<TopologyCanvas orders={[order(A, []), order(B, [A])]} onSelectNode={onSelectNode} />);
        fireEvent.click(screen.getByTestId(`placed-${B}`));
        expect(onSelectNode).toHaveBeenCalledTimes(1);
        expect(onSelectNode).toHaveBeenCalledWith(B);
    });

    it("a double click zooms to that node's box, once per double click", () => {
        render(<TopologyCanvas orders={[order(A, []), order(B, [A]), order(C, [A])]} />);
        fireEvent.doubleClick(screen.getByTestId(`placed-${C}`));
        expect(m.fitBounds).toHaveBeenCalledTimes(1);
        expect(m.fitBounds).toHaveBeenCalledWith({ x: 236, y: 206, width: 156, height: 96 }, { duration: 400, padding: 0.15 });
        fireEvent.doubleClick(screen.getByTestId(`placed-${C}`));
        expect(m.fitBounds).toHaveBeenCalledTimes(2);
    });

    it("fits the view shortly after the number of orders changes, and not while it stays the same", () => {
        vi.useFakeTimers();
        const orders = [order(A, [])];
        const { rerender } = render(<TopologyCanvas orders={orders} />);
        expect(m.fitView).not.toHaveBeenCalled();
        act(() => { vi.advanceTimersByTime(100); });
        expect(m.fitView).toHaveBeenCalledTimes(1);
        expect(m.fitView).toHaveBeenCalledWith({ padding: 0.15 });
        rerender(<TopologyCanvas orders={orders} decimals={6} />);
        act(() => { vi.advanceTimersByTime(500); });
        expect(m.fitView).toHaveBeenCalledTimes(1);
        rerender(<TopologyCanvas orders={[...orders, order(B, [A])]} decimals={6} />);
        act(() => { vi.advanceTimersByTime(100); });
        expect(m.fitView).toHaveBeenCalledTimes(2);
    });
});

describe("a live order's node", () => {
    it("shows the start of its id, its payment and running total in the token's decimals, and both parties shortened", () => {
        render(<TopologyCanvas orders={[order(A, [])]} decimals={6} />);
        const n = node(A);
        expect(n.getByText(`Order #${A.slice(0, 8)}`)).toHaveAttribute("title", A);
        expect(n.getByText("Pay").nextElementSibling).toHaveTextContent("1.5");
        expect(n.getByText("Total").nextElementSibling).toHaveTextContent("4");
        expect(n.getByTitle(BUYER)).toHaveTextContent(`${BUYER.slice(0, 6)}…${BUYER.slice(-4)}`);
        expect(n.getByTitle(SELLER)).toHaveTextContent(`${SELLER.slice(0, 6)}…${SELLER.slice(-4)}`);
    });

    it("shows no figure before the token's decimals are read", () => {
        render(<TopologyCanvas orders={[order(A, [])]} />);
        expect(node(A).getByText("Pay").nextElementSibling).toHaveTextContent("");
        expect(node(A).getByText("Total").nextElementSibling).toHaveTextContent("");
    });

    it("shows a dash for a party it does not have", () => {
        render(<TopologyCanvas orders={[order(A, [], { buyer: "", seller: "" })]} decimals={6} />);
        expect(node(A).getAllByText("—")).toHaveLength(2);
    });

    it.each([
        [{ state: OrderState.Active }, "Active", "active"],
        [{ state: OrderState.Resolved }, "Resolved", "resolved"],
        [{ state: OrderState.Active, processResolved: true }, "Resolved", "resolved"],
    ])("names its state: %o is %s", (read, label, attribute) => {
        render(<TopologyCanvas orders={[order(A, [], read)]} />);
        expect(node(A).getByRole("img", { name: label })).toBeInTheDocument();
        expect(screen.getByTestId(`order-node-${A}`)).toHaveAttribute("data-order-state", attribute);
    });

    it("marks the orders the connected wallet buys, whatever the case of the address", () => {
        render(<TopologyCanvas orders={[order(A, [])]} walletAddress={BUYER.toLowerCase()} />);
        expect(node(A).getByRole("img", { name: "You are the buyer" })).toBeInTheDocument();
        expect(node(A).queryByRole("img", { name: "You are the seller" })).toBeNull();
    });

    it("marks the orders the connected wallet sells", () => {
        render(<TopologyCanvas orders={[order(A, [])]} walletAddress={SELLER} />);
        expect(node(A).getByRole("img", { name: "You are the seller" })).toBeInTheDocument();
    });

    it("marks no role for another wallet, or with no wallet", () => {
        const { unmount } = render(<TopologyCanvas orders={[order(A, [])]} walletAddress={id(7).slice(0, 42)} />);
        expect(node(A).queryByRole("img", { name: /You are/ })).toBeNull();
        unmount();
        render(<TopologyCanvas orders={[order(A, [])]} />);
        expect(node(A).queryByRole("img", { name: /You are/ })).toBeNull();
    });

    it("has no authoring control and no terms line, even when the canvas is given the handlers", () => {
        render(<TopologyCanvas orders={[order(A, []), order(B, [A])]} onAddSubOrder={vi.fn()} onAddParent={vi.fn()} />);
        expect(screen.queryByTestId(`btn-add-suborder-${B}`)).toBeNull();
        expect(screen.queryByTestId(`select-add-parent-${B}`)).toBeNull();
        expect(screen.queryByTestId(`node-clauses-empty-${B}`)).toBeNull();
        expect(screen.getByTestId(`order-node-${B}`)).not.toHaveAttribute("title");
    });
});

describe("a draft order's node, in designer mode", () => {
    const draft = [order(A, []), order(B, []), order(C, [A])];

    it("is numbered by its place in the list, says it can be edited, and shows no amount, party or state", () => {
        render(<TopologyCanvas orders={draft} designerMode decimals={6} />);
        expect(node(C).getByText("Order 3")).toBeInTheDocument();
        expect(screen.getByTestId(`order-node-${C}`)).toHaveAttribute("title", "Click to edit this order's clauses");
        expect(node(C).queryByText("Pay")).toBeNull();
        expect(node(C).queryByTitle(BUYER)).toBeNull();
        expect(node(C).queryByRole("img")).toBeNull();
    });

    it("says it has no terms yet when no clause is composed on it", () => {
        render(<TopologyCanvas orders={draft} designerMode />);
        expect(screen.getByTestId(`node-clauses-empty-${A}`)).toHaveTextContent("No terms yet — click to compose");
    });

    it("shows a chip per composed clause: its salient values, or its title when it has none", () => {
        m.describe.mockImplementation((key: string, values: Record<string, unknown>) => ({
            clauseKey: key,
            title: `title of ${key}`,
            fields: key === "0xk1" ? [{ values: [String(values.regime), "sealed"] }, { values: ["not shown"] }] : [{ values: [] }],
            blinded: false,
        }));
        m.specs.set("0xk1", { clauseId: "disclosure", version: 2 });
        render(<TopologyCanvas orders={draft} designerMode clauseValuesByOrderId={{ [A]: { "0xk1": { regime: "each-own" }, "0xk2": {} } }} />);
        expect(m.describe).toHaveBeenCalledWith("0xk1", { regime: "each-own" });
        const known = screen.getByTestId(`node-clause-${A}-0xk1`);
        expect(known).toHaveTextContent("each-own / sealedv2");
        expect(known).toHaveAttribute("title", "disclosure v2 · 0xk1");
        const unknown = screen.getByTestId(`node-clause-${A}-0xk2`);
        expect(unknown).toHaveTextContent("title of 0xk2");
        expect(unknown.textContent).toBe("title of 0xk2");
        expect(unknown).toHaveAttribute("title", "0xk2");
        expect(screen.queryByTestId(`node-clauses-empty-${A}`)).toBeNull();
        expect(screen.getByTestId(`node-clauses-empty-${B}`)).toBeInTheDocument();
    });

    it("the + button adds a sub-order under that order, and does not select it", () => {
        const onAddSubOrder = vi.fn();
        const onSelectNode = vi.fn();
        render(<TopologyCanvas orders={draft} designerMode onAddSubOrder={onAddSubOrder} onSelectNode={onSelectNode} />);
        fireEvent.click(screen.getByTestId(`btn-add-suborder-${C}`));
        expect(onAddSubOrder).toHaveBeenCalledWith(C);
        expect(onSelectNode).not.toHaveBeenCalled();
    });

    it("offers no + button when the canvas cannot add a sub-order", () => {
        render(<TopologyCanvas orders={draft} designerMode />);
        expect(screen.queryByTestId(`btn-add-suborder-${C}`)).toBeNull();
    });

    it("an order with a parent can be deleted, a root cannot, and deleting does not select", () => {
        const onDeleteNode = vi.fn();
        const onSelectNode = vi.fn();
        render(<TopologyCanvas orders={draft} designerMode onDeleteNode={onDeleteNode} onSelectNode={onSelectNode} />);
        expect(screen.queryByTestId(`order-node-${A}-delete`)).toBeNull();
        expect(screen.queryByTestId(`order-node-${B}-delete`)).toBeNull();
        fireEvent.click(screen.getByTestId(`order-node-${C}-delete`));
        expect(onDeleteNode).toHaveBeenCalledWith(C);
        expect(onSelectNode).not.toHaveBeenCalled();
    });

    it("offers as a new parent every other order that is not one already, by its number", () => {
        render(<TopologyCanvas orders={draft} designerMode onAddParent={vi.fn()} />);
        const options = (hash: string) => within(screen.getByTestId(`select-add-parent-${hash}`)).getAllByRole("option").map((o) => [o.textContent, (o as HTMLOptionElement).value]);
        expect(options(C)).toEqual([["+ add parent…", ""], ["Order 2", B]]);
        expect(options(A)).toEqual([["+ add parent…", ""], ["Order 2", B], ["Order 3", C]]);
    });

    it("picking one adds it as a parent of that order, returns the picker to its prompt, and does not select the node", () => {
        const onAddParent = vi.fn();
        const onSelectNode = vi.fn();
        render(<TopologyCanvas orders={draft} designerMode onAddParent={onAddParent} onSelectNode={onSelectNode} />);
        const picker = screen.getByTestId(`select-add-parent-${C}`) as HTMLSelectElement;
        fireEvent.click(picker);
        fireEvent.change(picker, { target: { value: B } });
        expect(onAddParent).toHaveBeenCalledTimes(1);
        expect(onAddParent).toHaveBeenCalledWith(C, B);
        expect(picker.value).toBe("");
        expect(onSelectNode).not.toHaveBeenCalled();
    });

    it("a changed add-sub-order handler is the one the + button calls, with nothing else changed", () => {
        const [first, second] = [vi.fn(), vi.fn()];
        const { rerender } = render(<TopologyCanvas orders={draft} designerMode onAddSubOrder={first} />);
        rerender(<TopologyCanvas orders={draft} designerMode onAddSubOrder={second} />);
        fireEvent.click(screen.getByTestId(`btn-add-suborder-${C}`));
        expect(second).toHaveBeenCalledWith(C);
        expect(first).not.toHaveBeenCalled();
    });

    it("a changed add-parent handler is the one the picker calls, with nothing else changed", () => {
        const [first, second] = [vi.fn(), vi.fn()];
        const { rerender } = render(<TopologyCanvas orders={draft} designerMode onAddParent={first} />);
        rerender(<TopologyCanvas orders={draft} designerMode onAddParent={second} />);
        fireEvent.change(screen.getByTestId(`select-add-parent-${C}`), { target: { value: B } });
        expect(second).toHaveBeenCalledWith(C, B);
        expect(first).not.toHaveBeenCalled();
    });

    it("the controls come and go with their handlers, with nothing else changed", () => {
        const { rerender } = render(<TopologyCanvas orders={draft} designerMode />);
        expect(screen.queryByTestId(`btn-add-suborder-${C}`)).toBeNull();
        expect(screen.queryByTestId(`select-add-parent-${C}`)).toBeNull();
        rerender(<TopologyCanvas orders={draft} designerMode onAddSubOrder={vi.fn()} onAddParent={vi.fn()} />);
        expect(screen.getByTestId(`btn-add-suborder-${C}`)).toBeInTheDocument();
        expect(screen.getByTestId(`select-add-parent-${C}`)).toBeInTheDocument();
        rerender(<TopologyCanvas orders={draft} designerMode />);
        expect(screen.queryByTestId(`btn-add-suborder-${C}`)).toBeNull();
        expect(screen.queryByTestId(`select-add-parent-${C}`)).toBeNull();
    });

    it("offers no parent picker on a design of one order", () => {
        render(<TopologyCanvas orders={[order(A, [])]} designerMode onAddParent={vi.fn()} />);
        expect(screen.queryByTestId(`select-add-parent-${A}`)).toBeNull();
    });
});
