/**
 * `next/link` as a plain anchor: the link's `href` and its other attributes
 * on an `<a>`, with no router behind it. Import it right after vitest, above
 * the module under test:
 *
 *     import "../support/plainLinks";
 */
import { vi } from "vitest";

vi.mock("next/link", async () => {
    const React = await import("react");
    return {
        default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) =>
            React.createElement("a", { href, ...rest }, children),
    };
});
