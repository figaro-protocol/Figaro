import type { ReactNode } from "react";
import { Button } from "@/components/ui/Button";

/**
 * ConfirmInline: an act a party confirms where it stands, with no dialog. The
 * explanation of what the act does, then the confirm button (its in-flight
 * label while the act runs) beside a quiet Cancel that is disabled meanwhile,
 * then whatever the caller adds (a gas cost line) and the act's failure line.
 *
 * The caller owns the closed state (the link or row that opens this) and the
 * act itself: `busy` and `error` are its in-flight flag and failure line
 * (`useBusyAction`, or a write hook's own).
 */
export function ConfirmInline({
    as: Element = "div",
    className,
    explanation,
    confirmLabel,
    busyLabel,
    confirmClassName,
    busy,
    disabled = false,
    onConfirm,
    onCancel,
    error,
    children,
}: {
    as?: "div" | "li";
    className?: string;
    explanation: ReactNode;
    confirmLabel: string;
    /** The confirm button's label while the act runs. */
    busyLabel: string;
    confirmClassName?: string;
    busy: boolean;
    /** Something else holds the confirm back (another save in flight). */
    disabled?: boolean;
    onConfirm: () => void;
    onCancel: () => void;
    error?: string | null;
    children?: ReactNode;
}) {
    return (
        <Element className={className}>
            <p className="text-xs">{explanation}</p>
            <div className="flex items-center gap-3">
                <Button type="button" variant="outline" size="sm" onClick={onConfirm} disabled={busy || disabled} className={confirmClassName}>
                    {busy ? busyLabel : confirmLabel}
                </Button>
                <Button type="button" variant="quiet" size="sm" onClick={onCancel} disabled={busy}>
                    Cancel
                </Button>
            </div>
            {children}
            {error && (
                <p className="text-xs text-error-fg" role="alert">{error}</p>
            )}
        </Element>
    );
}
