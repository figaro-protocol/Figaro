import type { Metadata } from "next";
import { withOg } from "@/lib/shared/pageMetadata";

export { PassThroughLayout as default } from "@/components/shared/PassThroughLayout";

export const metadata: Metadata = withOg({
    title: "Checkout — Figaro",
    description:
        "Review the cart, sign the commitment, and bond the order.",
});
