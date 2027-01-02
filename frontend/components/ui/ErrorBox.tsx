import type { HTMLAttributes } from "react";
import { cn } from "@/lib/shared/utils";

/** The red box a refusal or a failure stands in: a document that does not
 *  parse, an order the page refuses, a transaction that failed. A caller
 *  passes its own padding or text size where its place needs another. */
export function ErrorBox({ className, ...rest }: HTMLAttributes<HTMLDivElement>) {
    return <div className={cn("rounded border border-error/30 bg-error/10 p-4 text-xs text-error-fg", className)} {...rest} />;
}
