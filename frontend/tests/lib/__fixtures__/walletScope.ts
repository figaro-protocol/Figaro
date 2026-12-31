/**
 * What the two wallet-scope tests share: the wallet's names, the entries they
 * walk from, and the check that a walk is not empty. Each test keeps its own
 * walk (`marketingWalletScope.test.ts` by name used, and
 * `marketingWalletScopeFileLevel.test.ts` by whole file).
 */
import { expect } from "vitest";
import path from "node:path";
import { resolveLocalImport, treeSourceFiles } from "./sourceTree";

export const ROOT = path.resolve(process.cwd());
export const PROVIDERS = path.join(ROOT, "app", "providers.tsx");
export const WALLET_PACKAGE = "wagmi";

/** The file an in-tree specifier names, or null for a package. */
export const resolveLocal = (from: string, specifier: string) => resolveLocalImport(ROOT, from, specifier);

export const rel = (f: string) => path.relative(ROOT, f).split(path.sep).join("/");

/** Every layout and page of the marketing tree. */
export function marketingEntries(): string[] {
    const entries = treeSourceFiles(ROOT, ["app/(marketing)"]).filter((f) => /(^|[/\\])(layout|page)\.tsx?$/.test(f));
    expect(entries.length, "the marketing tree has layouts and pages").toBeGreaterThan(0);
    return entries;
}

/** The walk reached the shared library, so an empty result is not an empty walk. */
export function expectWalkReachesLibrary(files: Iterable<string>) {
    const reached = [...files].map(rel);
    expect(reached.some((f) => f.startsWith("components/")), "the walk reaches components/").toBe(true);
    expect(reached.some((f) => f.startsWith("lib/")), "the walk reaches lib/").toBe(true);
    expect(reached, "the walk reaches the standalone publicClient's module").toContain("lib/shared/publicClient.ts");
}
