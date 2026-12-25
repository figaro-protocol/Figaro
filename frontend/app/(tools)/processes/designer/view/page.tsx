"use client";

import { QueryParamPage, slugParam } from "@/components/shared/QueryParamPage";
import { ViewProcessDesignClient } from "./ViewProcessDesignClient";

/**
 * /processes/designer/view?slug=<slug> — read-only inspect of a process design.
 *
 * The slug resolves at the client to either a localStorage draft or an
 * on-chain published process design (via Registered events + IPFS). It is
 * an open-world id, so it rides in a query param (`QueryParamPage`); a
 * missing slug names no process design, and the page says so in one line.
 */
export default function Page() {
    return (
        <QueryParamPage param="slug" validate={slugParam} shows="one process design, read only" title="Process design">
            {(slug) => <ViewProcessDesignClient slug={slug} />}
        </QueryParamPage>
    );
}
