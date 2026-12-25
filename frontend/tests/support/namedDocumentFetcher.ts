/** A fetcher of member documents that reads a document with a `name` and none other: what the tests of `createUriFetcher` itself read through. */
import { createUriFetcher } from "@/lib/registries/uriFetcher";

export const namedDocumentFetcher = () => createUriFetcher<{ name: string }>({
    parse: (doc) => (doc && typeof (doc as { name?: unknown }).name === "string" ? (doc as { name: string }) : null),
});
