/** The audit view's route for a process: the one spelling of
 *  `/audit/view?process=<processId>`, the query param `QueryParamPage` reads. */
export function processAuditHref(processId: string): string {
    return `/audit/view?process=${processId}`;
}
