import type { Metadata } from "next";
import { withOg } from "@/lib/shared/pageMetadata";
import { ContractsView } from "./_components/ContractsView";

export const metadata: Metadata = withOg({
    title: "The code at these addresses — Figaro",
    description: "Reads the code at each address this page uses and compares it with the code the repository's release builds, with no wallet connected.",
});

/**
 * /contracts — the code at each address of the page's deployment, compared
 * with the release files the repository publishes (`deployments/code/`).
 * Read-only: it renders before any wallet connects, and its reads go through
 * the page's public client.
 */
export default function ContractsPage() {
    return <ContractsView />;
}
