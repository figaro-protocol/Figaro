import type { ReactNode } from "react";

/** One line of an order's figures: what it is at the left, its value at the
 *  right. The value's own element carries its font and its test id. */
export function DetailRow({ label, children }: { label: ReactNode; children: ReactNode }) {
    return (
        <div className="flex justify-between gap-2">
            <span>{label}</span>
            {children}
        </div>
    );
}
