import type { Metadata } from "next";
import { withOg } from "@/lib/shared/pageMetadata";

export { PassThroughLayout as default } from "@/components/shared/PassThroughLayout";

export const metadata: Metadata = withOg({
    title: "Edit process design — Figaro",
    description:
        "Topology canvas for editing a saved process design draft. Drafts persist in local storage.",
});
