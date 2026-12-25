import { ReactNode, HTMLAttributes } from "react";
import { cn } from "@/lib/shared/utils";

interface CardProps extends HTMLAttributes<HTMLDivElement> {
    children: ReactNode;
    className?: string;
}

// The section-card surface, tokens per lib/shared/designTokenValues.ts.
// Padding and shadow stay caller-owned: call sites run p-4 through p-8.
export function Card({ children, className, ...rest }: CardProps) {
    return (
        <div
            className={cn(
                "bg-paper rounded-section border border-default",
                className
            )}
            {...rest}
        >
            {children}
        </div>
    );
}
