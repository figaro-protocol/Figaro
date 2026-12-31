import type { ReactNode } from "react";
import { AlertTriangle } from "lucide-react";
import { cn } from "@/lib/shared/utils";

/** The head of the two error pages' card: the sign, the title, what happened
 *  and the error's id. It needs no provider: `app/global-error.tsx` stands
 *  outside all of them. */
export function PageErrorHead({ title, titleClassName, digest, children }: { title: string; titleClassName?: string; digest?: string; children: ReactNode }) {
    return (
        <>
            <div className="inline-flex items-center justify-center w-16 h-16 bg-subtle rounded-full mb-6">
                <AlertTriangle className="w-8 h-8 text-ink-primary" aria-hidden="true" />
            </div>

            <h2 className={cn("text-2xl font-bold", titleClassName, "mb-3")}>
                {title}
            </h2>

            <p className="text-ink-body mb-6">
                {children}
                {digest && (
                    <span className="block text-xs text-ink-muted mt-2">
                        Error ID: {digest}
                    </span>
                )}
            </p>
        </>
    );
}
