/**
 * The designer canvas with `TopologyCanvas` stood in as a component that
 * keeps its props: a test adds, selects and reads orders through the
 * handlers the real canvas is handed, as a click on a node does. Import it
 * above the route's client:
 *
 *     import { addOrderUnderRoot, canvasProps, mountCanvas } from "../support/designerCanvasKept";
 *     const canvas = () => canvasProps<Canvas>();
 *
 * A test that needs the canvas to render something else stands
 * `TopologyCanvas` in itself and does not import this.
 */
import React from "react";
import { vi } from "vitest";
import { act, render, screen } from "@testing-library/react";

type Kept = { orders: { orderHash: string }[]; onAddSubOrder: (id: string) => void };

const kept = { canvas: null as unknown };

vi.mock("@/components/runtime/TopologyCanvas", () => ({
    TopologyCanvas: (props: Kept) => {
        kept.canvas = props;
        return <div data-testid="topology-canvas" data-orders={props.orders.length} />;
    },
}));

/** The props of the last render of the canvas, in the shape the test reads. */
export function canvasProps<C extends Kept = Kept>(): C {
    return kept.canvas as C;
}

/** Mount a route's client as a page load does, and wait for the canvas. */
export async function mountCanvas(route: React.ReactElement) {
    kept.canvas = null;
    const view = render(route);
    await screen.findByTestId("topology-canvas");
    // The seed is applied in a mount effect; let it and the first autosave run.
    await act(async () => {});
    return view;
}

/** Add one order under the root, as the root node's add button does; answers the root's hash. */
export async function addOrderUnderRoot() {
    const root = canvasProps().orders[0].orderHash;
    await act(async () => { canvasProps().onAddSubOrder(root); });
    return root;
}
