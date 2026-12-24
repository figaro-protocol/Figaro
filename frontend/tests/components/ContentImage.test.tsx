/**
 * `ContentImage` (`components/shared/ContentImage.tsx`): the one image a page
 * shows from a locator a member or a designer wrote.
 *
 * A failed load shows the fallback for THAT source only: a source that changes
 * afterwards is requested afresh. Anything that names IPFS content is an image,
 * a bare CID included; only a string that names none is the member's own glyph.
 */
import { describe, expect, it } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { ContentImage } from "@/components/shared/ContentImage";

const CID = "bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi";
const OTHER = "bafybeihdwdcefgh4dqkjv67uzcmw7ojee6xedzdetojuzjevtenxquvyku";
const FALLBACK = <span data-testid="fallback" />;

describe("ContentImage", () => {
    it("shows the fallback once the image fails to load", () => {
        render(<ContentImage src={`ipfs://${CID}`} alt="Cover" fallback={FALLBACK} />);
        fireEvent.error(screen.getByRole("img", { name: "Cover" }));
        expect(screen.queryByRole("img")).toBeNull();
        expect(screen.getByTestId("fallback")).toBeInTheDocument();
    });

    it("requests a new source afresh after the earlier one failed", () => {
        const { rerender } = render(<ContentImage src={`ipfs://${CID}`} alt="Cover" fallback={FALLBACK} />);
        fireEvent.error(screen.getByRole("img"));
        rerender(<ContentImage src={`ipfs://${OTHER}`} alt="Cover" fallback={FALLBACK} />);
        expect(screen.getByRole("img").getAttribute("src")).toContain(`/ipfs/${OTHER}`);
        expect(screen.queryByTestId("fallback")).toBeNull();
    });

    it("shows a bare CID as the image it names, never as text", () => {
        render(<ContentImage src={CID} alt="Cover" fallback={FALLBACK} />);
        expect(screen.getByRole("img").getAttribute("src")).toContain(`/ipfs/${CID}`);
        expect(screen.queryByText(CID)).toBeNull();
    });

    it("shows a string that names no content as the member's own glyph", () => {
        render(<ContentImage src="🧵" alt="Cover" fallback={FALLBACK} />);
        expect(screen.getByText("🧵")).toHaveAttribute("aria-hidden", "true");
        expect(screen.queryByRole("img")).toBeNull();
    });

    it("with a size, is that many pixels square and carries only the caller's classes", () => {
        render(<ContentImage src={`ipfs://${CID}`} alt="Logo" size={64} className="hero" />);
        const img = screen.getByRole("img", { name: "Logo" });
        expect(img).toHaveAttribute("width", "64");
        expect(img).toHaveAttribute("height", "64");
        expect(img).toHaveStyle({ objectFit: "cover" });
        expect(img.className).toBe("hero");
    });
});
