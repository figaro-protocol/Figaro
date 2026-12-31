import type { Metadata } from "next";
import { withOg } from "@/lib/shared/pageMetadata";

export { PassThroughLayout as default } from "@/components/shared/PassThroughLayout";

export const metadata: Metadata = withOg({
    title: "Process evidence — Figaro",
    description:
        "A forum-agnostic reader of a Figaro process's on-chain evidence timeline — embeddable by any arbitration forum, standalone by URL.",
});
