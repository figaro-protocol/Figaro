import { forwardRef } from "react";

/**
 * FilePick — a file picker that hands the chosen file to `onPick` and then
 * empties itself. A picker that keeps its value fires no change when the same
 * file is chosen again, so a pick that failed could not be tried again with
 * the same file. The element is a raw `<input>`: the Input primitive does not
 * model a file picker. Hidden (`className="hidden"`) it is opened through its
 * ref by a button; shown, it is the browser's own control.
 */
export const FilePick = forwardRef<HTMLInputElement, {
    onPick: (file: File) => void;
    accept?: string;
    disabled?: boolean;
    testId?: string;
    className?: string;
}>(function FilePick({ onPick, accept, disabled, testId, className }, ref) {
    return (
        <input
            ref={ref}
            type="file"
            accept={accept}
            disabled={disabled}
            className={className}
            data-testid={testId}
            onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = "";
                if (file) onPick(file);
            }}
        />
    );
});
