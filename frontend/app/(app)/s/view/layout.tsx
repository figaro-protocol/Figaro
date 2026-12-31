import type { Metadata } from "next";
import { withOg } from "@/lib/shared/pageMetadata";

export { PassThroughLayout as default } from "@/components/shared/PassThroughLayout";

export const metadata: Metadata = withOg({
    title: "Member catalog — Figaro",
    description:
        "Browse a member's published catalog and place a bonded order.",
});
