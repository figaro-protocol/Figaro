/**
 * The stand-in for `next/navigation` of a page at `pathname` whose router
 * goes nowhere; `pathname`, given as a function, and `searchParams` are read
 * on every call, and `router` names the acts a test records. From an async
 * factory, as Vitest hoists `vi.mock`:
 *
 *     vi.mock("next/navigation", async () => (await import("../support/navigationMock")).navigationMock("/data/explore", () => params.current));
 */
export function navigationMock(
    pathname: string | (() => string),
    searchParams: () => URLSearchParams = () => new URLSearchParams(),
    router: () => { push?: (href: string) => unknown; replace?: (href: string) => unknown } = () => ({}),
) {
    return {
        usePathname: () => (typeof pathname === "function" ? pathname() : pathname),
        useRouter: () => ({ push: () => undefined, replace: () => undefined, ...router() }),
        useSearchParams: () => searchParams(),
    };
}
