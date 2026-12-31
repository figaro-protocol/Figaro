import type { Metadata } from "next";
import { withOg } from "@/lib/shared/pageMetadata";

export { PassThroughLayout as default } from "@/components/shared/PassThroughLayout";

export const metadata: Metadata = withOg({
    title: "Order status — Figaro",
    description:
        "Live status of one bonded process: the lifecycle timeline read from chain and IPFS.",
});
