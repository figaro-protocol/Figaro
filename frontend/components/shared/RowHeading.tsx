import type { ReactNode } from "react";

/** The first line of an explorer's row: its name and its identifier, one
 *  under the other on a narrow screen and side by side on a wide one. */
export function RowHeading({ children }: { children: ReactNode }) {
    return <div className="flex flex-col sm:flex-row sm:items-baseline sm:gap-3">{children}</div>;
}
