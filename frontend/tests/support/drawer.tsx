/**
 * The designer's agreement drawer over a new design's root order, opened at
 * one of its tabs. Import it where the drawer itself would be imported, below
 * the test's `vi.mock` calls.
 */
import React from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { AgreementDrawer } from "@/app/(tools)/processes/designer/_components/AgreementDrawer";
import { createSyntheticRootOrder, startSyntheticSession } from "@/lib/designer/syntheticProcess";

export function renderDrawer(props: Partial<React.ComponentProps<typeof AgreementDrawer>> = {}, tab: "registry" | "agreements" = "registry") {
    const order = createSyntheticRootOrder(startSyntheticSession()).order;
    render(<AgreementDrawer embedded order={order} onClose={() => {}} {...props} />);
    fireEvent.click(screen.getByTestId(`drawer-tab-${tab}`));
}
