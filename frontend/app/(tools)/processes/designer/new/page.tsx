import type { Metadata } from "next";
import { withOg } from "@/lib/shared/pageMetadata";
import { SearchParamsBoundary } from "@/components/shared/QueryParamPage";
import { NewProcessDesignClient } from "./NewProcessDesignClient";

/**
 * /processes/designer/new — topology-canvas designer for fresh process designs.
 *
 * Server component — exports static metadata; renders the client
 * NewProcessDesignClient (which carries all the React state, autosave,
 * and TopologyCanvas wiring). `NewProcessDesignClient` reads `useSearchParams`
 * (the optional `?draft=` and `?fresh=` seeds), so it mounts behind the shared
 * `SearchParamsBoundary` — required for the static export prerender.
 */

export const metadata: Metadata = withOg({
    title: "New process design — Figaro",
    description: "Compose a Figaro process design on the topology canvas. Drafts persist in local storage.",
});

export default function Page() {
    return (
        <SearchParamsBoundary title="New process design">
            <NewProcessDesignClient />
        </SearchParamsBoundary>
    );
}
