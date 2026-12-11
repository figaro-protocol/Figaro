/**
 * DesignTokenConformance.test.tsx — the reference pages compose from the
 * tokens of `lib/shared/designTokenValues.ts` and `tailwind.config.ts`, so a
 * page copied from one inherits no drift. One reference page for each page
 * type: Home (`/`), Landing (`/core`), Owner (`/clauses`), Reference
 * (`/data/explore`), Paper (`/papers/figaro-as-a-cryptoeconomic-system`,
 * through `PaperLayout`) and App (`/orders/view`); `/discover` is rendered
 * for its page H1. On the pages this file renders:
 *
 * - every class is a token or a Tailwind default (no arbitrary values, no
 *   utility that names a token the config does not declare);
 * - text on the page ground clears WCAG 1.4.3 (`ink.faint` is decorative);
 * - a page H1 is `text-heading-h1`;
 * - a link styled as a control clears WCAG 2.5.5 through the `<Button>`
 *   shape (`min-h-11`, `rounded-tile`).
 *
 * And the tree-wide rules the references stand on:
 *
 * - `ink.muted` clears WCAG 1.4.3 as text on every ground prose sits on;
 * - `warning-fg` clears WCAG 1.4.3 on `bg-warning/10` and `/20` over those
 *   grounds;
 * - the dark theme holds every key of the light one, and each of its text,
 *   focus and fill pairs clears its WCAG floor;
 * - a field's focus indicator is the `focus` token, never the CTA-only
 *   accent;
 * - the base side-padding rule pads the page container only, so a
 *   `mx-auto` used for centering carries no padding.
 */
import React from "react";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { colorTokens, darkColorTokens } from "@/lib/shared/designTokenValues";
import type { Order as SdkOrder } from "@figaro-protocol/sdk";
import { OrderState, orderFromSdk } from "@/lib/core/store";
import { deriveProcessModelFromRuntime } from "@/lib/semantic/deriveProcessModelFromRuntime";

const accountMock = vi.fn(() => ({ address: undefined as string | undefined }));
vi.mock("wagmi", () => ({ useAccount: () => accountMock(), useChainId: () => 31337, usePublicClient: () => undefined }));

const workspaceMock = vi.fn();
vi.mock("@/hooks/useSemanticProcessWorkspace", () => ({ useSemanticProcessWorkspace: () => workspaceMock() }));
vi.mock("@/hooks/useProcessResolveCapacity", () => ({ default: () => null }));
vi.mock("@/lib/registries/useMemberListings", () => ({ useMemberListings: () => ({ read: { status: "present", value: [] } }) }));
vi.mock("@/lib/shared/clauseSpecSource", () => ({
    describeAttestation: () => ({ clauseTitle: "A clause", eventLabel: "an event", eventCode: "event" }),
}));
vi.mock("@/components/runtime/ResolutionProceedsPanel", () => ({ ResolutionProceedsPanel: () => null }));
vi.mock("@/components/runtime/PayoutRoutingPanel", () => ({ PayoutRoutingPanel: () => null }));
vi.mock("@/components/runtime/CapabilityRail", () => ({ CapabilityRail: () => null }));
vi.mock("@/components/runtime/OrderInteractionSurfaces", () => ({ OrderInteractionSurfaces: () => null }));
vi.mock("@/components/runtime/StageAttestationComparison", () => ({ StageAttestationComparison: () => null }));
vi.mock("@/app/(app)/discover/_components/MemberDiscovery", () => ({ MemberDiscovery: () => null }));

import { CtaLink } from "@/components/marketing/CtaLink";
import { BackToTop } from "@/components/papers/BackToTop";
import { PaperLayout } from "@/components/papers/PaperLayout";
import DiscoverPage from "@/app/(app)/discover/page";
import { OrderTimelineView } from "@/app/(app)/orders/_components/OrderTimelineView";

/** Utilities that name no token in tailwind.config.ts / designTokenValues.ts. */
const UNDECLARED = /(^|\s)[\w:-]*-paper-\d+(\s|$)/;
const ARBITRARY = /\[[^\]]*\]/;

function classesOf(el: Element): string {
    return el.getAttribute("class") ?? "";
}

describe("CtaLink — no arbitrary value", () => {
    it("sizes with the default scale, never an arbitrary width", () => {
        render(<CtaLink href="/terms">Build</CtaLink>);
        const link = screen.getByRole("link", { name: /Build/ });
        expect(classesOf(link)).not.toMatch(ARBITRARY);
        expect(classesOf(link)).toContain("min-w-48");
    });
});

describe("BackToTop — hover fill, shadow", () => {
    it("hovers to a declared surface token and carries the declared shadow", () => {
        render(<BackToTop />);
        Object.defineProperty(window, "scrollY", { value: 900, configurable: true });
        act(() => {
            fireEvent.scroll(window);
        });
        const button = screen.getByRole("button", { name: "Back to top" });
        const cls = classesOf(button);
        expect(cls).not.toMatch(UNDECLARED);
        expect(cls).toContain("hover:bg-subtle-hover");
        expect(cls).toContain("shadow-section");
        expect(cls).not.toMatch(/(^|\s)shadow-sm(\s|$)/);
        Object.defineProperty(window, "scrollY", { value: 0, configurable: true });
    });

    it("is a 44×44px target (WCAG 2.5.5) on an opaque surface token", () => {
        render(<BackToTop />);
        Object.defineProperty(window, "scrollY", { value: 900, configurable: true });
        act(() => {
            fireEvent.scroll(window);
        });
        const cls = classesOf(screen.getByRole("button", { name: "Back to top" }));
        expect(cls).toContain("min-h-11");
        expect(cls).toContain("min-w-11");
        expect(cls).toContain("bg-paper");
        // An alpha fill or a backdrop blur composites over the scrolling page.
        expect(cls).not.toMatch(/(^|\s)bg-[\w-]+\/\d+(\s|$)/);
        expect(cls).not.toMatch(/backdrop-blur/);
        Object.defineProperty(window, "scrollY", { value: 0, configurable: true });
    });
});

/** WCAG 2.x relative luminance of a `#rrggbb` hex. */
function luminance(hex: string): number {
    const [r, g, b] = [1, 3, 5]
        .map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
        .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG 2.x contrast ratio between two `#rrggbb` hexes. */
function contrast(a: string, b: string): number {
    const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (hi + 0.05) / (lo + 0.05);
}

describe("ink.muted and ink.heading — WCAG 1.4.3 text contrast", () => {
    const cases = (["muted", "heading"] as const).flatMap((ink) =>
        (["canvas", "paper", "subtle"] as const).map((ground) => [ink, ground] as const),
    );
    it.each(cases)("ink.%s clears 4.5:1 on %s", (ink, ground) => {
        expect(contrast(colorTokens.ink[ink], colorTokens[ground])).toBeGreaterThanOrEqual(4.5);
    });
});

/** `#rrggbb` of `fill` at `alpha` composited over the opaque `ground`. */
function over(fill: string, alpha: number, ground: string): string {
    const channel = (hex: string, i: number) => parseInt(hex.slice(i, i + 2), 16);
    return `#${[1, 3, 5]
        .map((i) => Math.round(alpha * channel(fill, i) + (1 - alpha) * channel(ground, i)))
        .map((c) => c.toString(16).padStart(2, "0"))
        .join("")}`;
}

describe("warning-fg on its own tint — WCAG 1.4.3 text contrast", () => {
    const cases = ([0.1, 0.2] as const).flatMap((alpha) =>
        (["canvas", "paper", "subtle"] as const).map((ground) => [alpha, ground] as const),
    );
    it.each(cases)("clears 4.5:1 on bg-warning at %s over %s", (alpha, ground) => {
        const surface = over(colorTokens.warning, alpha, colorTokens[ground]);
        expect(contrast(colorTokens["warning-fg"], surface)).toBeGreaterThanOrEqual(4.5);
    });
});

describe("dark theme — every pair at its WCAG floor", () => {
    const d = darkColorTokens;
    const grounds = ["canvas", "paper", "subtle"] as const;
    const statuses = ["success", "warning", "error", "info"] as const;

    it("has every key of the light palette, so no utility goes undefined in dark", () => {
        expect(Object.keys(d).sort()).toEqual(Object.keys(colorTokens).sort());
        expect(Object.keys(d.ink).sort()).toEqual(Object.keys(colorTokens.ink).sort());
    });

    const texts: Array<[string, string]> = [
        ...(["heading", "primary", "body", "muted"] as const).map((ink): [string, string] => [`ink.${ink}`, d.ink[ink]]),
        ...statuses.map((s): [string, string] => [`${s}-fg`, d[`${s}-fg`]]),
    ];
    const textOnGround = texts.flatMap(([name, fg]) => grounds.map((ground) => [name, fg, ground] as const));
    it.each(textOnGround)("text %s clears 4.5:1 on %s (WCAG 1.4.3)", (_name, fg, ground) => {
        expect(contrast(fg, d[ground])).toBeGreaterThanOrEqual(4.5);
    });

    const textOnTint = statuses.flatMap((s) =>
        ([0.1, 0.2] as const).flatMap((alpha) => grounds.map((ground) => [s, alpha, ground] as const)),
    );
    it.each(textOnTint)("%s-fg clears 4.5:1 on its own tint at %s over %s (WCAG 1.4.3)", (s, alpha, ground) => {
        expect(contrast(d[`${s}-fg`], over(d[s], alpha, d[ground]))).toBeGreaterThanOrEqual(4.5);
    });

    it.each(["canvas", "paper", "subtle", "subtle-hover"] as const)("focus clears 3:1 on %s (WCAG 1.4.11)", (ground) => {
        expect(contrast(d.focus, d[ground])).toBeGreaterThanOrEqual(3);
    });

    const fills = ([...statuses, "accent"] as const).flatMap((s) => (["canvas", "paper"] as const).map((g) => [s, g] as const));
    it.each(fills)("the %s fill clears 3:1 on %s (WCAG 1.4.11)", (s, ground) => {
        expect(contrast(d[s], d[ground])).toBeGreaterThanOrEqual(3);
    });

    it.each([
        ["ink.primary", d.ink.primary],
        ["ink.body", d.ink.body],
        ["error", d.error],
        ["error/90 over paper", over(d.error, 0.9, d.paper)],
        ["accent", d.accent],
    ])("text-paper clears 4.5:1 on bg-%s (WCAG 1.4.3)", (_name, fill) => {
        expect(contrast(d.paper, fill)).toBeGreaterThanOrEqual(4.5);
    });
});

/** Every .ts/.tsx source file under the given frontend directories. */
function sourceFiles(...dirs: string[]): string[] {
    const out: string[] = [];
    const walk = (dir: string) => {
        for (const name of readdirSync(dir)) {
            const full = path.join(dir, name);
            if (statSync(full).isDirectory()) walk(full);
            else if (/\.tsx?$/.test(name)) out.push(full);
        }
    };
    for (const d of dirs) walk(path.resolve(process.cwd(), d));
    return out;
}

describe("Field focus — the focus token, never the accent", () => {
    it("no input in app/ or components/ takes its focus ring from the CTA-only accent", () => {
        const offenders = sourceFiles("app", "components").filter((f) =>
            readFileSync(f, "utf8").includes("focus:ring-accent"),
        );
        expect(offenders).toEqual([]);
    });

    it("every focus ring in app/ or components/ is `focus-visible:`, never `focus:`", () => {
        const offenders = sourceFiles("app", "components").flatMap((f) =>
            readFileSync(f, "utf8")
                .split("\n")
                .flatMap((line, i) => (/(^|[\s"'`:])focus:ring-/.test(line) ? [`${path.relative(process.cwd(), f)}:${i + 1}`] : [])),
        );
        expect(offenders).toEqual([]);
    });
});

describe("globals.css — container side-padding", () => {
    const css = readFileSync(path.resolve(process.cwd(), "app/globals.css"), "utf8");
    /** Every selector list in the stylesheet, split into its selectors. */
    const selectors = [...css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{/g)].flatMap((m) =>
        m[1].split(",").map((s) => s.trim()),
    );

    it("no rule selects `.mx-auto`, so a centered element gets no padding", () => {
        expect(selectors).not.toContain(".mx-auto");
    });

    it("the page container keeps its side padding", () => {
        expect(css).toMatch(/\.container\s*\{\s*@apply px-6 sm:px-10;/);
    });
});

describe("PaperLayout — text contrast, measure", () => {
    function renderPaper() {
        return render(
            <PaperLayout
                slug="figaro-as-a-cryptoeconomic-system"
                title="A title"
                author="Figaro"
                date="The date line"
                abstract={<p>An abstract.</p>}
                references={<li>A reference.</li>}
            >
                <p>A body.</p>
            </PaperLayout>,
        );
    }

    it("sets the date, the Abstract label and the keywords in an ink that clears 4.5:1", () => {
        renderPaper();
        const date = screen.getByText("The date line");
        const label = screen.getByRole("heading", { name: "Abstract" });
        const keywords = screen.getByText("Keywords:").parentElement!;
        for (const el of [date, label, keywords]) {
            expect(classesOf(el)).not.toContain("text-ink-faint");
            expect(classesOf(el)).toContain("text-ink-body");
        }
    });

    it("takes the paper column from the named measure token, never an arbitrary width", () => {
        const { container } = renderPaper();
        const article = container.querySelector("article")!;
        expect(classesOf(article)).not.toMatch(ARBITRARY);
        expect(classesOf(article)).toContain("max-w-paper");
    });
});

describe("/discover — page H1", () => {
    it("renders its H1 on the type scale", () => {
        render(<DiscoverPage />);
        const h1 = screen.getByRole("heading", { level: 1 });
        expect(classesOf(h1)).toContain("text-heading-h1");
        expect(classesOf(h1)).not.toMatch(/text-[45]xl|font-bold/);
    });
});

describe("/orders/view — H1, radius, target size", () => {
    const BUYER = "0x00000000000000000000000000000000000000b1";
    const SELLER = "0x00000000000000000000000000000000000000c1";
    const PROCESS = `0x${"ab".repeat(32)}`;

    // The model is the semantic projection's, over an order as the event fold builds it
    // (a sub-order: its running total differs from its payment), never a hand-made one.
    function workspace(state: "Active" | "Resolved", withModel = true) {
        const model = withModel
            ? deriveProcessModelFromRuntime(
                { processId: PROCESS, orderCount: 1, hasActive: state === "Active", createdAt: 0, orders: [] },
                [orderFromSdk({
                    orderHash: `0x${"0a".repeat(32)}`, processId: PROCESS, buyer: BUYER, seller: SELLER,
                    token: "0x00000000000000000000000000000000000000c2", payment: 60n, runningTotal: 160n,
                    checkoutHash: `0x${"cd".repeat(32)}`, salt: 1n, commitDeadline: 2_000_000_000n,
                    state: state === "Active" ? OrderState.Active : OrderState.Resolved, blockNumber: 4,
                } as unknown as SdkOrder)],
                new Map(),
                BUYER,
            )
            : null;
        return {
            processModel: model,
            processModelRead: model ? { status: "present", value: model } : { status: "pending" },
            runtimeCapabilities: [],
            executableCapabilityIds: new Set(),
            executingCapabilityId: null,
            executeCapability: vi.fn(),
            actionError: null,
            processAttestations: [{ clauseId: "k", orderHash: "o1", stage: 0, blockNumber: 7 }],
        };
    }

    it("the loading H1 is on the type scale", () => {
        workspaceMock.mockReturnValue(workspace("Active", false));
        render(<OrderTimelineView processId={PROCESS} />);
        const h1 = screen.getByRole("heading", { level: 1 });
        expect(classesOf(h1)).toContain("text-heading-h1");
        expect(classesOf(h1)).not.toMatch(/text-3xl|font-bold/);
    });

    it("the H1, timeline rows and secondary links take the spec's tokens", () => {
        workspaceMock.mockReturnValue(workspace("Resolved"));
        render(<OrderTimelineView processId={PROCESS} />);

        const h1 = screen.getByRole("heading", { level: 1 });
        expect(classesOf(h1)).toContain("text-heading-h1");
        expect(classesOf(h1)).not.toMatch(/text-3xl|font-bold/);

        const rows = screen.getByTestId("order-timeline").querySelectorAll("li");
        expect(rows.length).toBeGreaterThan(0);
        rows.forEach((row) => {
            expect(classesOf(row)).toContain("rounded-tile");
            expect(classesOf(row)).not.toMatch(/(^|\s)rounded(\s|$)/);
        });

        for (const id of ["link-audit", "link-your-data"]) {
            const cls = classesOf(screen.getByTestId(id));
            expect(cls).toContain("min-h-11");
            expect(cls).toContain("rounded-tile");
            expect(cls).not.toMatch(/(^|\s)rounded(\s|$)/);
        }
    });
});
