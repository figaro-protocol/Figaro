import { TextareaHTMLAttributes, forwardRef } from "react";
import { formControlAttributes } from "@/components/ui/FormField";

interface TextareaProps extends TextareaHTMLAttributes<HTMLTextAreaElement> {
    hasError?: boolean;
    errorId?: string;
}

// The §7 form-input shape, identical to Input and Select
// (`formControlAttributes`). `min-h-11` (44px) is the WCAG 2.5.5 Target Size
// floor for a rows={1} caller; every current caller passes rows>=2, where the
// row box already exceeds it.
const Textarea = forwardRef<HTMLTextAreaElement, TextareaProps>(
    ({ className, hasError, errorId, ...props }, ref) => {
        return (
            <textarea
                {...formControlAttributes({ hasError, errorId, className }, "placeholder:text-ink-muted")}
                ref={ref}
                {...props}
            />
        );
    }
);
Textarea.displayName = "Textarea";

export { Textarea };
