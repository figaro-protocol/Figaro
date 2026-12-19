import { describe, expect, it, vi } from "vitest";
import { render } from "@testing-library/react";
import { ProcessDesignImageView } from "@/components/assemblies/ProcessDesignImageView";
import { processDesignImageOf, type AssemblyChoice } from "@/lib/registries/assemblyChoices";
import { MemberCard } from "@/app/(app)/discover/_components/MemberCard";
import { profileToListing } from "@/lib/registries/memberListing";
import { ANVIL_ACCOUNTS } from "../anvilAccounts";

/**
 * A card shows the image its document names, and nothing in its place when
 * the document names none: the site supplies no picture for someone else's
 * process design or profile. The `alt` is the document's own words, or empty.
 */

vi.mock("@/lib/registries/useMemberResolutionHistory", () => ({
    useMemberResolutionHistory: () => ({ resolutionHistory: null }),
}));

const CHOICE: AssemblyChoice = {
    slug: "asm-9ffb1eb79755a9ab",
    registeredBy: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48",
    processDesignHash: `0x${"ab".repeat(32)}` as `0x${string}`,
    contentURI: "ipfs://QmAssembly",
    blockNumber: 1n,
    networkTargets: ["local-anvil"],
    state: "loaded",
    name: "Point of sale",
    summary: null,
    image: null,
    agreementCount: 1,
    clauses: [],
    hydratedAssembly: null,
    stakeWithdrawn: false,
};

const CID = "bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi";

describe("a process design's image on its card", () => {
    it("renders the image the document names, with the designer's words as alt", () => {
        const image = processDesignImageOf({ imageURI: `ipfs://${CID}`, imageAlt: "A harbor at dawn" });
        const { container } = render(<ProcessDesignImageView choice={{ ...CHOICE, image }} />);
        const img = container.querySelector("img");
        expect(img).not.toBeNull();
        expect(img!.getAttribute("src")).toContain(CID);
        expect(img!.getAttribute("alt")).toBe("A harbor at dawn");
    });

    it("renders no img when the document names no image", () => {
        const { container } = render(<ProcessDesignImageView choice={{ ...CHOICE, image: processDesignImageOf({}) }} />);
        expect(container.querySelector("img")).toBeNull();
        expect(container.innerHTML).toBe("");
    });

    it("gives an empty alt when the document names an image and no words for it", () => {
        expect(processDesignImageOf({ imageURI: `ipfs://${CID}` })).toEqual({ uri: `ipfs://${CID}`, alt: "" });
    });

    it("refuses a raw http(s) locator, as the logo's check does", () => {
        expect(processDesignImageOf({ imageURI: "https://tracker.example/pixel.png" })).toBeNull();
        expect(processDesignImageOf({ imageURI: 42 })).toBeNull();
    });
});

describe("a member's cover on its discover card", () => {
    const ADDRESS = ANVIL_ACCOUNTS[1];

    it("renders the cover the profile names, with the member's words as alt", () => {
        const listing = profileToListing(
            { name: "Northside Repairs", branding: { coverImageURI: `ipfs://${CID}`, coverImageAlt: "The workshop floor" } },
            ADDRESS,
        );
        const { container } = render(<MemberCard listing={listing} />);
        const imgs = Array.from(container.querySelectorAll("img"));
        expect(imgs).toHaveLength(1);
        expect(imgs[0].getAttribute("src")).toContain(CID);
        expect(imgs[0].getAttribute("alt")).toBe("The workshop floor");
    });

    it("renders no img when the profile names no cover and no logo", () => {
        const listing = profileToListing({ name: "Northside Repairs" }, ADDRESS);
        const { container } = render(<MemberCard listing={listing} />);
        expect(container.querySelector("img")).toBeNull();
    });
});
