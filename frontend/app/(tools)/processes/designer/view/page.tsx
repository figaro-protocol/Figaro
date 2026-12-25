"use client";

import { QueryParamPage, slugParam } from "@/components/shared/QueryParamPage";
import { ViewAssemblyClient } from "./ViewAssemblyClient";

/**
 * /processes/designer/view?slug=<slug> — read-only inspect of an assembly.
 *
 * The slug resolves at the client to either a localStorage draft or an
 * on-chain published assembly (via Registered events + IPFS). It is
 * an open-world id, so it rides in a query param (`QueryParamPage`); a
 * missing slug names no assembly, and the page says so in one line.
 */
export default function Page() {
    return (
        <QueryParamPage param="slug" validate={slugParam} shows="one process design, read only" title="Process design">
            {(slug) => <ViewAssemblyClient slug={slug} />}
        </QueryParamPage>
    );
}
