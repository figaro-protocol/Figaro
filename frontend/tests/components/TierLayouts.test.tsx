/**
 * The three tiers' layouts, their headers and the provider stack
 * (`app/(app)/layout.tsx`, `app/(tools)/layout.tsx`, `app/(marketing)/layout.tsx`,
 * `app/(app)/members/layout.tsx`, `app/providers.tsx`).
 *
 * The wallet tiers put the stored theme on the page before the providers, wrap
 * the page in the provider stack, and carry a wallet-aware header. The
 * marketing tier mounts no provider and no wallet control. Every tier's page
 * content sits in the `main` the root layout's skip link points at.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";
import type { ReactNode } from "react";
import { THEME_INIT_SCRIPT } from "@/lib/shared/theme";
import { NAV_LINKS_APP_DRAWER, NAV_LINKS_MARKETING_DRAWER } from "@/components/shared/navLinks";

const m = vi.hoisted(() => ({
    walletConnected: false,
    pathname: "/orders/",
    headerShell: [] as { right: unknown; mobileLinks?: unknown }[],
    wagmiConfigs: [] as unknown[],
    mounted: [] as string[],
}));

/** A stand-in that shows its name, and its children when it has any. */
function marker(name: string) {
    function Marker({ children }: { children?: ReactNode }) {
        return <div data-testid={name}>{children}</div>;
    }
    return Marker;
}

vi.mock("wagmi", async () => (await import("../support/wagmiMock")).wagmiMock({}, {
    WagmiProvider: ({ config, children }: { config: unknown; children: ReactNode }) => {
        m.wagmiConfigs.push(config);
        return <div data-testid="wagmi">{children}</div>;
    },
}));
vi.mock("@/lib/shared/wagmi", () => ({ config: { the: "wagmi config" } }));
vi.mock("sonner", () => ({ Toaster: (props: { position: string; duration: number; visibleToasts: number }) => <div data-testid="toaster" data-position={props.position} data-duration={props.duration} data-visible={props.visibleToasts} /> }));
vi.mock("@/components/runtime/ChainGuard", () => ({ ChainGuard: marker("chain-guard") }));
vi.mock("@/components/runtime/RpcBanner", () => ({ RpcBanner: marker("rpc-banner") }));
vi.mock("@/components/runtime/ClientInit", () => ({ default: marker("client-init") }));
vi.mock("@/components/runtime/CommitmentSignPreviewProvider", () => ({ CommitmentSignPreviewProvider: marker("sign-preview") }));
vi.mock("@/components/runtime/ConfigurationBanner", () => ({ ConfigurationBanner: marker("configuration-banner") }));
vi.mock("@/components/shared/WalletPicker", () => ({ WalletPicker: marker("wallet-picker") }));
vi.mock("@/components/runtime/ActiveNetworkLine", () => ({ ActiveNetworkLine: marker("active-network") }));
vi.mock("@/components/runtime/PageDeployment", () => ({ PageDeploymentNotice: marker("deployment-notice"), PageDeploymentUrl: marker("deployment-url") }));
vi.mock("@/lib/registries/useClauseSpecs", () => ({ useClauseSpecs: () => { m.mounted.push("clause specs"); return { version: 0 }; } }));
vi.mock("@/lib/data/handoff/useHandoffCleanup", () => ({ useHandoffCleanup: () => { m.mounted.push("handoff cleanup"); } }));
vi.mock("next/navigation", () => ({ usePathname: () => m.pathname }));
vi.mock("@/components/shared/WalletTierFooter", () => ({ WalletTierFooter: marker("wallet-footer") }));
vi.mock("@/components/shared/Footer", () => ({ Footer: marker("footer") }));
vi.mock("@/components/shared/PublishTargetNotice", () => ({ PublishTargetNotice: marker("publish-target") }));
vi.mock("@/components/shared/ConnectWallet", () => ({ ConnectWallet: marker("connect-wallet") }));
vi.mock("@/components/shared/YourTurnBadge", () => ({ YourTurnBadge: marker("your-turn") }));
vi.mock("@/components/ui/ThemeControl", () => ({ ThemeControl: marker("theme-control") }));
vi.mock("@/hooks/useWalletConnected", () => ({ useWalletConnected: () => m.walletConnected }));
vi.mock("@/components/shared/HeaderShell", () => ({
    HeaderShell: (props: { right: ReactNode; mobileLinks?: unknown }) => {
        m.headerShell.push(props);
        return <header data-testid="header-shell">{props.right}</header>;
    },
}));

const page = <p>the page</p>;

beforeEach(() => {
    m.walletConnected = false;
    m.pathname = "/orders/";
    m.headerShell = [];
    m.wagmiConfigs = [];
    m.mounted = [];
});

describe("the provider stack", () => {
    it("gives wagmi the site's config", async () => {
        const { Providers } = await import("@/app/providers");
        render(<Providers>{page}</Providers>);
        expect(m.wagmiConfigs).toEqual([{ the: "wagmi config" }]);
    });

    it("puts the page, the banners, the wallet picker and the signing preview inside the chain guard", async () => {
        const { Providers } = await import("@/app/providers");
        render(<Providers>{page}</Providers>);
        const guarded = within(screen.getByTestId("chain-guard"));
        expect(guarded.getByText("the page")).toBeInTheDocument();
        for (const name of ["configuration-banner", "active-network", "deployment-notice", "deployment-url", "client-init", "sign-preview", "wallet-picker"]) {
            expect(guarded.getByTestId(name)).toBeInTheDocument();
        }
    });

    it("keeps the toasts and the RPC banner outside the chain guard, so they show whatever it decides", async () => {
        const { Providers } = await import("@/app/providers");
        render(<Providers>{page}</Providers>);
        const guarded = within(screen.getByTestId("chain-guard"));
        expect(screen.getByTestId("rpc-banner")).toBeInTheDocument();
        expect(guarded.queryByTestId("rpc-banner")).toBeNull();
        expect(guarded.queryByTestId("toaster")).toBeNull();
        const toaster = screen.getByTestId("toaster");
        expect(toaster).toHaveAttribute("data-position", "top-right");
        expect(toaster).toHaveAttribute("data-duration", "4000");
        expect(toaster).toHaveAttribute("data-visible", "3");
    });

    it("starts the clause specs' load and the handoff cleanup once each, and neither shows anything", async () => {
        const { Providers } = await import("@/app/providers");
        render(<Providers>{page}</Providers>);
        expect(m.mounted.filter((x) => x === "clause specs")).toHaveLength(1);
        expect(m.mounted.filter((x) => x === "handoff cleanup")).toHaveLength(1);
    });
});

describe("ClauseSpecsLoader and HandoffCleanupProvider", () => {
    it("each mounts its one hook and renders nothing", async () => {
        const { ClauseSpecsLoader } = await import("@/components/runtime/ClauseSpecsLoader");
        const { HandoffCleanupProvider } = await import("@/components/runtime/HandoffCleanupProvider");
        const specs = render(<ClauseSpecsLoader />);
        expect(specs.container).toBeEmptyDOMElement();
        expect(m.mounted).toEqual(["clause specs"]);
        const cleanup = render(<HandoffCleanupProvider />);
        expect(cleanup.container).toBeEmptyDOMElement();
        expect(m.mounted).toEqual(["clause specs", "handoff cleanup"]);
    });
});

describe("ThemeScript", () => {
    it("is an inline script whose body is exactly the theme's init script, the one the page's policy lists by hash", async () => {
        const { ThemeScript } = await import("@/components/ui/ThemeScript");
        expect(renderToStaticMarkup(<ThemeScript />)).toBe(`<script>${THEME_INIT_SCRIPT}</script>`);
    });
});

describe.each([
    ["(app)", () => import("@/app/(app)/layout")],
    ["(tools)", () => import("@/app/(tools)/layout")],
])("the %s layout", (_tier, load) => {
    const header = "header-shell";
    it("puts the theme script before the providers, so the prerendered page carries it", async () => {
        const { default: Layout } = await load();
        const markup = renderToStaticMarkup(<Layout>{page}</Layout>);
        expect(markup.startsWith(`<script>${THEME_INIT_SCRIPT}</script>`)).toBe(true);
        expect(markup.indexOf("</script>")).toBeLessThan(markup.indexOf('data-testid="wagmi"'));
    });

    it("wraps its header, the page and the footer in the provider stack, the page in the main the skip link names", async () => {
        const { default: Layout } = await load();
        render(<Layout>{page}</Layout>);
        const stack = within(screen.getByTestId("chain-guard"));
        expect(stack.getByTestId(header)).toBeInTheDocument();
        expect(stack.getByTestId("wallet-footer")).toBeInTheDocument();
        const main = stack.getByRole("main");
        expect(main).toHaveAttribute("id", "main-content");
        expect(within(main).getByText("the page")).toBeInTheDocument();
        expect(within(main).queryByTestId(header)).toBeNull();
        expect(within(main).queryByTestId("wallet-footer")).toBeNull();
    });
});

describe("the (app) and (tools) headers", () => {
    it("(app) and (tools) carry the one wallet header, whose mobile drawer has the doors and the wallet's pages", async () => {
        const app = (await import("@/app/(app)/layout")).default;
        const tools = (await import("@/app/(tools)/layout")).default;
        const [AppLayout, ToolsLayout] = [app, tools];
        const first = render(<AppLayout>{page}</AppLayout>);
        expect(within(screen.getByTestId("header-shell")).getByTestId("connect-wallet")).toBeInTheDocument();
        expect(m.headerShell.at(-1)?.mobileLinks).toBe(NAV_LINKS_APP_DRAWER);
        first.unmount();
        m.headerShell = [];
        m.pathname = "/processes/designer/";
        render(<ToolsLayout>{page}</ToolsLayout>);
        expect(within(screen.getByTestId("header-shell")).getByTestId("connect-wallet")).toBeInTheDocument();
        // The desktop row shows the "Your wallet" menu on a designer page; the drawer shows the same group.
        expect(m.headerShell.at(-1)?.mobileLinks).toBe(NAV_LINKS_APP_DRAWER);
    });

    it("the tools layout's main fills the column, so the designer's canvas can take the height left", async () => {
        const { default: ToolsLayout } = await import("@/app/(tools)/layout");
        const { default: AppLayout } = await import("@/app/(app)/layout");
        const tools = render(<ToolsLayout>{page}</ToolsLayout>);
        expect(screen.getByRole("main").className).toBe("flex-1 min-h-0 flex flex-col");
        tools.unmount();
        render(<AppLayout>{page}</AppLayout>);
        expect(screen.getByRole("main").className).toBe("flex-1");
    });
});

describe("Header on a tools route", () => {
    it("carries the theme control and the wallet's connect control, and the drawer's doors and wallet group", async () => {
        m.pathname = "/processes/designer/";
        const { Header } = await import("@/components/shared/Header");
        render(<Header />);
        const header = within(screen.getByTestId("header-shell"));
        expect(header.getByTestId("theme-control")).toBeInTheDocument();
        expect(header.getByTestId("connect-wallet")).toBeInTheDocument();
        expect(m.headerShell.at(-1)?.mobileLinks).toBe(NAV_LINKS_APP_DRAWER);
    });

    it("shows the your-turn badge only while a wallet is connected", async () => {
        m.pathname = "/clauses/register/";
        const { Header } = await import("@/components/shared/Header");
        const { rerender } = render(<Header />);
        expect(screen.queryByTestId("your-turn")).toBeNull();
        m.walletConnected = true;
        rerender(<Header />);
        expect(screen.getByTestId("your-turn")).toBeInTheDocument();
    });
});

describe("the (marketing) layout and its header", () => {
    it("mounts no provider stack: no wagmi, no chain guard, no wallet control", async () => {
        const { default: Layout } = await import("@/app/(marketing)/layout");
        render(<Layout>{page}</Layout>);
        expect(screen.queryByTestId("wagmi")).toBeNull();
        expect(screen.queryByTestId("chain-guard")).toBeNull();
        expect(screen.queryByTestId("connect-wallet")).toBeNull();
        expect(screen.queryByTestId("your-turn")).toBeNull();
        expect(m.wagmiConfigs).toEqual([]);
    });

    it("puts the page in the main the skip link names, between the header and the site footer", async () => {
        const { default: Layout } = await import("@/app/(marketing)/layout");
        const markup = renderToStaticMarkup(<Layout>{page}</Layout>);
        const order = ['data-testid="header-shell"', '<main id="main-content"', "the page", "</main>", 'data-testid="footer"'].map((part) => markup.indexOf(part));
        expect(order.every((at) => at >= 0)).toBe(true);
        expect([...order].sort((a, b) => a - b)).toEqual(order);
    });

    it("its header has nothing on the right, and gives the mobile drawer the whole grouped map", async () => {
        const { MarketingHeader } = await import("@/components/marketing/MarketingHeader");
        render(<MarketingHeader />);
        expect(screen.getByTestId("header-shell")).toBeEmptyDOMElement();
        expect(m.headerShell.at(-1)?.right).toBeNull();
        expect(m.headerShell.at(-1)?.mobileLinks).toBe(NAV_LINKS_MARKETING_DRAWER);
    });
});

describe("the /members layout", () => {
    it("shows the line about where this browser publishes above every step", async () => {
        const { default: Layout } = await import("@/app/(app)/members/layout");
        const markup = renderToStaticMarkup(<Layout>{page}</Layout>);
        expect(markup.indexOf('data-testid="publish-target"')).toBeGreaterThan(-1);
        expect(markup.indexOf('data-testid="publish-target"')).toBeLessThan(markup.indexOf("the page"));
    });
});
