/**
 * Tabs — the shared WAI-ARIA tab set (`components/ui/Tabs.tsx`), on the
 * component itself: a row of tabs over one tabpanel.
 *
 * - every tab controls the one tabpanel, which is labeled by the selected tab
 *   and holds the caller's children;
 * - roving tabindex: only the selected tab is in the tab order;
 * - ArrowRight and ArrowLeft (wrapping at either end), Home and End hand the
 *   caller the tab to select and move the focus to it; any other key does
 *   neither.
 *
 * The pages that draw the row (`DataExplorer`, `RegistryExplorer`) each keep
 * one case that a key press reaches the page's own query key.
 */
import React, { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { Tabs } from "@/components/ui/Tabs";

/** A made-up row of three tabs. */
const TABS = [
    { value: "one", label: "One", testId: "tab-one" },
    { value: "two", label: "Two", testId: "tab-two" },
    { value: "three", label: "Three", testId: "tab-three" },
] as const;
type Key = (typeof TABS)[number]["value"];

/** The row with the selection held by its caller, as a page holds it. */
function Row({ start = "one", onSelect }: { start?: Key; onSelect?: (value: Key) => void }) {
    const [selected, setSelected] = useState<Key>(start);
    return (
        <Tabs label="Made-up row" tabs={TABS} selected={selected} onSelect={(value) => { onSelect?.(value); setSelected(value); }}>
            <p data-testid="panel-content">{selected}</p>
        </Tabs>
    );
}

/** The row with the selection fixed, so each key press starts from the same tab. */
function fixedRow(selected: Key) {
    const onSelect = vi.fn<(value: Key) => void>();
    render(<Tabs label="Made-up row" tabs={TABS} selected={selected} onSelect={onSelect}><p>content</p></Tabs>);
    return onSelect;
}

const tab = (key: Key) => screen.getByTestId(`tab-${key}`);

describe("Tabs — a WAI-ARIA tab set over one tabpanel", () => {
    it("each tab controls the one tabpanel, which is labeled by the selected tab and holds the children", () => {
        render(<Row />);
        expect(screen.getByRole("tablist").getAttribute("aria-label")).toBe("Made-up row");
        const tabs = screen.getAllByRole("tab");
        expect(tabs).toHaveLength(3);
        const panel = screen.getByRole("tabpanel");
        expect(panel.id).toBeTruthy();
        for (const t of tabs) expect(t.getAttribute("aria-controls")).toBe(panel.id);
        const selected = tabs.filter((t) => t.getAttribute("aria-selected") === "true");
        expect(selected).toHaveLength(1);
        expect(selected[0]).toBe(tab("one"));
        expect(selected[0].id).toBeTruthy();
        expect(new Set(tabs.map((t) => t.id)).size).toBe(3);
        expect(panel.getAttribute("aria-labelledby")).toBe(selected[0].id);
        expect(panel).toContainElement(screen.getByTestId("panel-content"));

        // The label follows the selection.
        fireEvent.click(tab("two"));
        const reselected = tabs.filter((t) => t.getAttribute("aria-selected") === "true");
        expect(reselected).toHaveLength(1);
        expect(reselected[0]).toBe(tab("two"));
        expect(screen.getByRole("tabpanel").getAttribute("aria-labelledby")).toBe(tab("two").id);
        expect(screen.getByTestId("panel-content").textContent).toBe("two");
    });

    it("roving tabindex: only the selected tab is in the tab order", () => {
        render(<Row />);
        const inOrder = () => screen.getAllByRole("tab").map((t) => t.getAttribute("tabindex"));
        for (const t of screen.getAllByRole("tab")) {
            expect(t.getAttribute("tabindex")).toBe(t.getAttribute("aria-selected") === "true" ? "0" : "-1");
        }
        expect(inOrder()).toEqual(["0", "-1", "-1"]);
        fireEvent.click(tab("three"));
        expect(inOrder()).toEqual(["-1", "-1", "0"]);
    });

    it("arrow keys, Home and End move the selection along the row", () => {
        const onSelect = fixedRow("one");
        fireEvent.keyDown(tab("one"), { key: "ArrowRight" });
        expect(onSelect.mock.calls.at(-1)).toEqual(["two"]);
        // From the first tab, ArrowLeft wraps to the last.
        fireEvent.keyDown(tab("one"), { key: "ArrowLeft" });
        expect(onSelect.mock.calls.at(-1)).toEqual(["three"]);
        fireEvent.keyDown(tab("one"), { key: "Home" });
        expect(onSelect.mock.calls.at(-1)).toEqual(["one"]);
        fireEvent.keyDown(tab("one"), { key: "End" });
        expect(onSelect.mock.calls.at(-1)).toEqual(["three"]);
        expect(onSelect).toHaveBeenCalledTimes(4);
    });

    it("from the last tab, ArrowRight wraps to the first and ArrowLeft steps back", () => {
        const onSelect = fixedRow("three");
        fireEvent.keyDown(tab("three"), { key: "ArrowRight" });
        expect(onSelect.mock.calls.at(-1)).toEqual(["one"]);
        fireEvent.keyDown(tab("three"), { key: "ArrowLeft" });
        expect(onSelect.mock.calls.at(-1)).toEqual(["two"]);
    });

    it("a key press moves the focus with the selection; a key that is none of the four moves neither", () => {
        const onSelect = vi.fn<(value: Key) => void>();
        render(<Row onSelect={onSelect} />);
        tab("one").focus();
        fireEvent.keyDown(tab("one"), { key: "ArrowRight" });
        expect(tab("two")).toHaveFocus();
        expect(tab("two").getAttribute("aria-selected")).toBe("true");
        fireEvent.keyDown(tab("two"), { key: "End" });
        expect(tab("three")).toHaveFocus();
        expect(tab("three").getAttribute("aria-selected")).toBe("true");

        onSelect.mockClear();
        fireEvent.keyDown(tab("three"), { key: "ArrowDown" });
        fireEvent.keyDown(tab("three"), { key: "a" });
        expect(onSelect).not.toHaveBeenCalled();
        expect(tab("three")).toHaveFocus();
    });
});
