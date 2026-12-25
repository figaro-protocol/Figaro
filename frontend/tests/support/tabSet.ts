/**
 * The checks of a WAI-ARIA tab set whose selection is carried in the page's
 * query, for the pages that draw one: run them once the page is rendered.
 * Checks only: importing it registers no stand-in.
 */
import { fireEvent, screen } from "@testing-library/react";
import { expect } from "vitest";

/** Each tab controls the one tabpanel, which is labelled by the one selected
 *  tab. Answers the panel, for what the test expects inside it. */
export function expectTabsControlOnePanel(): HTMLElement {
    const tabs = screen.getAllByRole("tab");
    const panel = screen.getByRole("tabpanel");
    for (const tab of tabs) expect(tab.getAttribute("aria-controls")).toBe(panel.id);
    const selected = tabs.filter((t) => t.getAttribute("aria-selected") === "true");
    expect(selected).toHaveLength(1);
    expect(selected[0].id).toBeTruthy();
    expect(panel.getAttribute("aria-labelledby")).toBe(selected[0].id);
    return panel;
}

/** Roving tabindex: only the selected tab is in the tab order. */
export function expectRovingTabIndex(): void {
    for (const tab of screen.getAllByRole("tab")) {
        expect(tab.getAttribute("tabindex")).toBe(tab.getAttribute("aria-selected") === "true" ? "0" : "-1");
    }
}

/**
 * With the first tab selected, ArrowRight, ArrowLeft, Home and End each
 * replace the route with the query `param` naming the tab they move to. A
 * tab's test id is `testIdPrefix` and the value the query carries for it.
 */
export function expectKeysMoveSelection(replaced: { mock: { calls: unknown[][] } }, param: string, testIdPrefix: string): void {
    const tabs = screen.getAllByRole("tab");
    const valueOf = (t: HTMLElement) => t.dataset.testid!.replace(testIdPrefix, "");
    const first = tabs[0];
    expect(first.getAttribute("aria-selected")).toBe("true");
    for (const [key, target] of [["ArrowRight", tabs[1]], ["ArrowLeft", tabs.at(-1)!], ["Home", tabs[0]], ["End", tabs.at(-1)!]] as const) {
        fireEvent.keyDown(first, { key });
        expect(replaced.mock.calls.at(-1)?.[0]).toContain(`${param}=${valueOf(target)}`);
    }
}

/** Every tab carries the class tokens of a 44px target (WCAG 2.5.5) on the tile radius. */
export function expectTabsAre44pxTargets(): void {
    for (const tab of screen.getAllByRole("tab")) {
        const cls = tab.getAttribute("class") ?? "";
        expect(cls).toContain("min-h-11");
        expect(cls).toContain("rounded-tile");
        expect(cls).not.toMatch(/(^|\s)rounded(\s|$)/);
    }
}
