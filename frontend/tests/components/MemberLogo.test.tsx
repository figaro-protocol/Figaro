/**
 * `MemberLogo` (`components/modules/MemberBrandingModule.tsx`): what stands
 * for a member in each state of its branding read.
 *
 * A logo is shown only from IPFS, through the viewer's own gateway: an
 * `http(s)` locator the member chose is never requested, since the request
 * would tell that host who is looking. With no logo to show, the member's
 * initials stand in when a name is given, then the member's own glyph, then a
 * neutral block; never an image the member did not pin.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { MemberLogo } from "@/components/modules/MemberBrandingModule";
import { resolveMemberDocumentUri } from "@/lib/shared/ipfsService";

const SELLER = "0x00000000000000000000000000000000000000a1";
const CID = "bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi";

const m = vi.hoisted(() => ({
    branding: null as { logoURI?: string } | null,
    isLoading: false,
    askedFor: [] as unknown[],
}));

vi.mock("@/lib/registries/useMemberBranding", () => ({
    useMemberBranding: (address: unknown) => {
        m.askedFor.push(address);
        return { branding: m.branding, isLoading: m.isLoading, error: null };
    },
}));

beforeEach(() => {
    m.branding = null;
    m.isLoading = false;
    m.askedFor = [];
});

describe("MemberLogo", () => {
    it("reads the branding of the seller it is given", () => {
        render(<MemberLogo sellerAddress={SELLER} />);
        expect(m.askedFor).toContain(SELLER);
    });

    it("while the branding is read shows a placeholder of the asked size, and neither image nor initials", () => {
        m.isLoading = true;
        m.branding = { logoURI: `ipfs://${CID}` };
        const { container } = render(<MemberLogo sellerAddress={SELLER} fallbackName="Atelier" size={64} />);
        expect(screen.queryByRole("img")).toBeNull();
        expect(screen.queryByText("AT")).toBeNull();
        expect(container.firstElementChild).toHaveStyle({ width: "64px", height: "64px" });
        expect(container.firstElementChild).toHaveAttribute("aria-hidden", "true");
    });

    it("shows a logo pinned to IPFS through the gateway, at the asked size", () => {
        m.branding = { logoURI: `ipfs://${CID}` };
        render(<MemberLogo sellerAddress={SELLER} fallbackName="Atelier" size={64} />);
        const img = screen.getByRole("img", { name: "Seller logo" });
        expect(img).toHaveAttribute("src", resolveMemberDocumentUri(`ipfs://${CID}`));
        expect(img.getAttribute("src")).toContain(`/ipfs/${CID}`);
        expect(img).toHaveAttribute("width", "64");
        expect(img).toHaveAttribute("height", "64");
        expect(screen.queryByText("AT")).toBeNull();
    });

    it("is 48 pixels square when no size is asked", () => {
        m.branding = { logoURI: `ipfs://${CID}` };
        render(<MemberLogo sellerAddress={SELLER} />);
        expect(screen.getByRole("img")).toHaveAttribute("width", "48");
    });

    it.each(["https://tracker.example/px.png", "http://tracker.example/px.png"])("never requests a logo at %s: the initials stand in", (logoURI) => {
        m.branding = { logoURI };
        const { container } = render(<MemberLogo sellerAddress={SELLER} fallbackName="Atelier" />);
        expect(container.querySelector("img")).toBeNull();
        expect(screen.getByText("AT")).toBeInTheDocument();
    });

    it("falls back to the initials when the image fails to load", () => {
        m.branding = { logoURI: `ipfs://${CID}` };
        const { container } = render(<MemberLogo sellerAddress={SELLER} fallbackName="Atelier" />);
        fireEvent.error(screen.getByRole("img"));
        expect(container.querySelector("img")).toBeNull();
        expect(screen.getByText("AT")).toBeInTheDocument();
    });

    it("tries a new logo afresh after the earlier one failed", () => {
        const other = "bafybeihdwdcefgh4dqkjv67uzcmw7ojee6xedzdetojuzjevtenxquvyku";
        m.branding = { logoURI: `ipfs://${CID}` };
        const { rerender } = render(<MemberLogo sellerAddress={SELLER} fallbackName="Atelier" />);
        fireEvent.error(screen.getByRole("img"));
        m.branding = { logoURI: `ipfs://${other}` };
        rerender(<MemberLogo sellerAddress={SELLER} fallbackName="Atelier" />);
        expect(screen.getByRole("img").getAttribute("src")).toContain(`/ipfs/${other}`);
    });

    it("with no logo shows the name's initials over the member's glyph, sized from the logo's size", () => {
        render(<MemberLogo sellerAddress={SELLER} fallbackName="atelier" fallbackEmoji="🧵" size={100} />);
        const initials = screen.getByText("AT");
        expect(initials).toHaveStyle({ width: "100px", height: "100px", fontSize: "32px" });
        expect(screen.queryByText("🧵")).toBeNull();
    });

    it("keeps the initials legible on a small logo: never under 10 pixels", () => {
        render(<MemberLogo sellerAddress={SELLER} fallbackName="Atelier" size={20} />);
        expect(screen.getByText("AT")).toHaveStyle({ fontSize: "10px" });
    });

    it("with no logo and no name shows the member's own glyph, scaled to the size", () => {
        render(<MemberLogo sellerAddress={SELLER} fallbackEmoji="🧵" size={50} />);
        const glyph = screen.getByText("🧵");
        expect(glyph).toHaveStyle({ width: "50px", height: "50px", fontSize: "30px" });
        expect(glyph).toHaveAttribute("aria-hidden", "true");
    });

    it("with nothing of the member's shows a neutral block of the size, and no text or image", () => {
        const { container } = render(<MemberLogo sellerAddress={SELLER} size={50} className="hero" />);
        const block = container.firstElementChild as HTMLElement;
        expect(block).toHaveStyle({ width: "50px", height: "50px" });
        expect(block).toHaveClass("hero");
        expect(block).toHaveAttribute("aria-hidden", "true");
        expect(block.textContent).toBe("");
        expect(container.querySelector("img")).toBeNull();
    });
});
