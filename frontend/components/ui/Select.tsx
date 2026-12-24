import { SelectHTMLAttributes, forwardRef } from "react";
import { formControlAttributes } from "@/components/ui/FormField";

interface SelectProps extends SelectHTMLAttributes<HTMLSelectElement> {
    hasError?: boolean;
    errorId?: string;
}

// The §7 form-input shape, identical to Input and Textarea
// (`formControlAttributes`) — a select that reads as a different control than
// the text field beside it is the drift this primitive exists to prevent. A
// pointer click draws no ring (the click is not `:focus-visible`); the
// keyboard does.
const Select = forwardRef<HTMLSelectElement, SelectProps>(
    ({ className, hasError, errorId, children, ...props }, ref) => {
        return (
            <select
                {...formControlAttributes({ hasError, errorId, className })}
                ref={ref}
                {...props}
            >
                {children}
            </select>
        );
    }
);
Select.displayName = "Select";

export { Select };
