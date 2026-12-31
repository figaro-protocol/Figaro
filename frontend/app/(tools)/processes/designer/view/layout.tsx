import type { Metadata } from "next";
import { withOg } from "@/lib/shared/pageMetadata";

export { PassThroughLayout as default } from "@/components/shared/PassThroughLayout";

export const metadata: Metadata = withOg({
    title: "Process design — Figaro",
    description:
        "Read-only inspection of a process design — a local draft or one published on-chain.",
});
