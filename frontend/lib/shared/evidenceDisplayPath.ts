/** Whether `pathname` is `/evidence-display`, the one route that reads what
 *  its link names (the endpoint, the chain and the contract), with or without
 *  trailing slashes. The shell's notices about the page's own deployment and
 *  endpoint do not apply to it. */
export function isEvidenceDisplayPath(pathname: string): boolean {
    return pathname.replace(/\/+$/, "") === "/evidence-display";
}
