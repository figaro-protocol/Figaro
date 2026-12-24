/**
 * The stand-in for `next/navigation` of a page at `pathname` whose router
 * goes nowhere; `searchParams` is read on every call. From an async factory,
 * as Vitest hoists `vi.mock`:
 *
 *     vi.mock("next/navigation", async () => (await import("../support/navigationMock")).navigationMock("/data/explore", () => params.current));
 */
export function navigationMock(pathname: string, searchParams: () => URLSearchParams = () => new URLSearchParams()) {
    return {
        usePathname: () => pathname,
        useRouter: () => ({ push: () => undefined, replace: () => undefined }),
        useSearchParams: () => searchParams(),
    };
}
