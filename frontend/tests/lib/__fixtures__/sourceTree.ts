/**
 * The frontend's own tree, read at test time: the source files of a set of
 * folders, and the page routes of `app/` (the directory listing is the source
 * of truth, never a kept list).
 */
import { existsSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

/** Every .ts and .tsx file under `dirs` (relative to `root`), declaration files left out; `keep` names other files by their name. */
export function treeSourceFiles(
    root: string,
    dirs: readonly string[],
    keep: (name: string) => boolean = (name) => /\.tsx?$/.test(name) && !name.endsWith(".d.ts"),
): string[] {
    const out: string[] = [];
    const walk = (dir: string) => {
        for (const name of readdirSync(dir)) {
            const full = path.join(dir, name);
            if (statSync(full).isDirectory()) walk(full);
            else if (keep(name)) out.push(full);
        }
    };
    for (const d of dirs) walk(path.join(root, d));
    return out;
}

/**
 * The URL segments of every `page.tsx` under `appDir`, route groups dropped
 * (they never appear in the URL). With `groups`, only the pages under those
 * top-level groups.
 */
export function pageRouteSegments(appDir: string, groups?: readonly string[]): string[][] {
    const out: string[][] = [];
    const walk = (dir: string, segments: string[]) => {
        for (const entry of readdirSync(dir, { withFileTypes: true })) {
            if (entry.isDirectory()) {
                const isGroup = entry.name.startsWith("(") && entry.name.endsWith(")");
                walk(path.join(dir, entry.name), isGroup ? segments : [...segments, entry.name]);
            } else if (entry.name === "page.tsx") {
                out.push(segments);
            }
        }
    };
    if (groups) for (const g of groups) walk(path.join(appDir, g), []);
    else walk(appDir, []);
    return out;
}

/** A route's path from its segments. */
export const routeOf = (segments: readonly string[]): string => "/" + segments.join("/");

const EXTENSIONS = [".ts", ".tsx", ".js", ".jsx", ".mjs"];

/**
 * The file under `root` that an in-tree import `specifier` in the file `from`
 * names (an `@/` alias or a relative path), or null for a package. Throws for
 * an in-tree specifier that names no file.
 */
export function resolveLocalImport(root: string, from: string, specifier: string): string | null {
    let base: string;
    if (specifier.startsWith("@/")) base = path.join(root, specifier.slice(2));
    else if (specifier.startsWith(".")) base = path.resolve(path.dirname(from), specifier);
    else return null;
    const candidates = [
        base,
        ...EXTENSIONS.map((ext) => base + ext),
        ...EXTENSIONS.map((ext) => path.join(base, `index${ext}`)),
    ];
    for (const c of candidates) if (existsSync(c) && statSync(c).isFile()) return c;
    throw new Error(`${path.relative(root, from)}: cannot resolve "${specifier}"`);
}
