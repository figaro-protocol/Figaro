import type { Metadata } from "next";
import { withOg } from "@/lib/shared/pageMetadata";

export { PassThroughLayout as default } from "@/components/shared/PassThroughLayout";

export const metadata: Metadata = withOg({
    title: "Counter-sign — Figaro",
    description:
        "Paste a shared commitment payload, review its terms, counter-sign with your wallet, and broadcast the fully-signed commitment.",
});
