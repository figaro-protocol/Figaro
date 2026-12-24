/**
 * What a financial statement of /audit/view shows, read from the page.
 */
import { within } from "@testing-library/react";

/** The figure a statement shows beside `label`. */
export function shownEntry(statement: HTMLElement, label: string): string | undefined {
    const row = within(statement).getAllByText(label, { exact: true })[0]?.parentElement;
    return row?.querySelectorAll("span")[1]?.textContent ?? undefined;
}

/** The cash-flow row of `kind` for one order, read from the statement's table. */
export function shownLine(statement: HTMLElement, kind: string, orderHash: string): string | undefined {
    const row = Array.from(statement.querySelectorAll("tbody tr")).find((tr) => {
        const cells = tr.querySelectorAll("td");
        return cells[0]?.textContent === kind && cells[1]?.textContent === orderHash;
    });
    return row?.querySelectorAll("td")[3]?.textContent ?? undefined;
}
