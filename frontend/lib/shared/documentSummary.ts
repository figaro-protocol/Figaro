/** What a list says of a pinned document: its summary, else its description;
 *  null when it has neither, or when it was not read. */
export function documentSummary(doc: { summary?: string; description?: string } | null | undefined): string | null {
    return doc?.summary ?? doc?.description ?? null;
}
