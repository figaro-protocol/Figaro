import { InputHTMLAttributes, forwardRef } from "react";
import { formControlAttributes } from "@/components/ui/FormField";

interface InputProps extends InputHTMLAttributes<HTMLInputElement> {
    hasError?: boolean;
    errorId?: string;
}

// The form-input shape shared with Select and Textarea (`formControlAttributes`).
const Input = forwardRef<HTMLInputElement, InputProps>(
    ({ className, type, hasError, errorId, ...props }, ref) => {
        return (
            <input
                type={type}
                {...formControlAttributes({ hasError, errorId, className }, "placeholder:text-ink-muted")}
                ref={ref}
                {...props}
            />
        );
    }
);
Input.displayName = "Input";

export { Input };
