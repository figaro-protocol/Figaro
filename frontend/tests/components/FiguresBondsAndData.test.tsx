/**
 * Four figures the pages draw: the stacked bonds of a chain of orders, the
 * three states of one order, one agreement as a tree of hashes, and the
 * operator, wallet and asset.
 *
 * Each is read here as a reader without the drawing reads it: its accessible
 * name and description, and the words and figures it states. The bond figures
 * are held to the Core's arithmetic: a seller's bond is twice the running
 * total through its order, the buyer's twice that order's payment.
 */
import { describe, expect, it } from "vitest";
import { render, screen, within } from "@testing-library/react";
import { StackedBondChainFigure } from "@/components/figures/StackedBondChainFigure";
import { LockedFundsStateFigure } from "@/components/figures/LockedFundsStateFigure";
import { MerkleForestFigure } from "@/components/figures/MerkleForestFigure";
import { AssetWalletOperatorFigure } from "@/components/figures/AssetWalletOperatorFigure";

/** The text of every SVG `<text>` of the drawing, in drawing order. */
const drawnText = (container: HTMLElement) => [...container.querySelectorAll("svg text")].map((t) => (t.textContent ?? "").replace(/\s+/g, " ").trim());

/** The widths of the filled bars (the unfilled tracks left out), by fill class. */
const bars = (container: HTMLElement, fill: string) =>
    [...container.querySelectorAll(`svg g rect.${fill}`)].map((r) => Number(r.getAttribute("width")));

describe("StackedBondChainFigure", () => {
    const chain = {
        figureTitle: "A chain of three orders",
        figureDesc: "Each seller bonds twice the value through its order.",
        caption: "The last seller bonds the most.",
        legs: [
            { name: "Maker", role: "makes the part", payment: 10 },
            { name: "Finisher", role: "finishes it", payment: 5 },
            { name: "Courier", role: "delivers it", payment: 2.5 },
        ],
    };

    it("is named and described by the caller's words, and carries the caller's caption", () => {
        const { container } = render(<StackedBondChainFigure {...chain} />);
        const drawing = screen.getByRole("img", { name: /A chain of three orders/ });
        expect(drawing).toHaveAccessibleName("A chain of three orders Each seller bonds twice the value through its order.");
        expect(container.querySelector("figcaption")).toHaveTextContent("The last seller bonds the most.");
    });

    it("numbers the orders in commit order with each one's name, role and payment", () => {
        const text = drawnText(render(<StackedBondChainFigure {...chain} />).container);
        expect(text).toContain("1 · Maker — makes the part");
        expect(text).toContain("2 · Finisher — finishes it");
        expect(text).toContain("3 · Courier — delivers it");
        expect(text.filter((t) => t.startsWith("payment in:"))).toEqual(["payment in: 10.00", "payment in: 5.00", "payment in: 2.50"]);
    });

    it("accumulates the value through each order, and bonds each seller twice that total", () => {
        const text = drawnText(render(<StackedBondChainFigure {...chain} />).container);
        expect(text.filter((t) => t.startsWith("cumulative value"))).toEqual([
            "cumulative value → 10.00",
            "cumulative value → 15.00",
            "cumulative value → 17.50",
        ]);
        expect(text.filter((t) => t.startsWith("seller bond"))).toEqual([
            "seller bond = 2 × cumulative → 20.00",
            "seller bond = 2 × cumulative → 30.00",
            "seller bond = 2 × cumulative → 35.00",
        ]);
    });

    it("bonds the buyer twice each order's own payment", () => {
        const text = drawnText(render(<StackedBondChainFigure {...chain} />).container);
        expect(text.filter((t) => t.startsWith("buyer bond"))).toEqual([
            "buyer bond = 2 × payment → 20.00",
            "buyer bond = 2 × payment → 10.00",
            "buyer bond = 2 × payment → 5.00",
        ]);
    });

    it("resolves each order to the seller's bond and payment and the buyer's bond less the payment: what was locked is what is paid out", () => {
        const text = drawnText(render(<StackedBondChainFigure {...chain} />).container);
        expect(text.filter((t) => t.startsWith("resolves"))).toEqual([
            "resolves → seller 30.00 · buyer 10.00",
            "resolves → seller 35.00 · buyer 5.00",
            "resolves → seller 37.50 · buyer 2.50",
        ]);
        // What the figure draws as locked is what it draws as paid out, summed from its own text.
        const drawn = (prefix: string) => text.filter((t) => t.startsWith(prefix))
            .flatMap((t) => [...t.slice(prefix.length).matchAll(/\d+\.\d\d/g)].map(([figure]) => Number(figure)))
            .reduce((sum, figure) => sum + figure, 0);
        expect(drawn("resolves")).toBe(drawn("seller bond = 2 × cumulative →") + drawn("buyer bond = 2 × payment →"));
        expect(drawn("resolves")).toBe(120);
    });

    it("states the total payment and the buyer's bonds in all", () => {
        const text = drawnText(render(<StackedBondChainFigure {...chain} />).container);
        expect(text).toContain("Total payment 17.50 · buyer bonds 2× each payment as that order commits (35.00 in all)");
    });

    it("draws each bar to the scale of the largest bond: the last seller's bond fills the track", () => {
        const { container } = render(<StackedBondChainFigure {...chain} />);
        // 280 wide for the largest bond, 35: 8 per unit.
        expect(bars(container, "fill-default-strong")).toEqual([160, 240, 280]);
        // This order's own payment, and before it the value of the orders upstream.
        expect(bars(container, "fill-ink-heading")).toEqual([80, 40, 20]);
        expect(bars(container, "fill-subtle-hover")).toEqual([80, 120]);
    });

    it("says all the orders resolve together, by their count", () => {
        const text = drawnText(render(<StackedBondChainFigure {...chain} />).container);
        expect(text).toContain("Resolution is atomic — all 3 orders resolve together, or none do.");
    });

    it("says both for a chain of two", () => {
        const text = drawnText(render(<StackedBondChainFigure {...chain} legs={chain.legs.slice(0, 2)} />).container);
        expect(text).toContain("Resolution is atomic — both orders resolve together, or neither does.");
        expect(text).toContain("Total payment 15.00 · buyer bonds 2× each payment as that order commits (30.00 in all)");
    });

    it("draws nothing for a chain of no orders: no frame, no drawing and no caption", () => {
        const { container } = render(<StackedBondChainFigure {...chain} legs={[]} />);
        expect(container).toBeEmptyDOMElement();
    });

    it("mints its ids under the prefix a page gives it, so two on one page do not collide", () => {
        const { container } = render(<><StackedBondChainFigure {...chain} idPrefix="first" /><StackedBondChainFigure {...chain} idPrefix="second" /></>);
        const ids = [...container.querySelectorAll("[id]")].map((e) => e.id);
        expect(ids).toEqual(["first-title", "first-desc", "second-title", "second-desc"]);
    });
});

describe("LockedFundsStateFigure", () => {
    it("describes the three states, the two steps and the two exits that do not exist", () => {
        render(<LockedFundsStateFigure />);
        const drawing = screen.getByRole("img", { name: /The three states of one order/ });
        const name = drawing.getAttribute("aria-labelledby")?.split(" ").map((id) => document.getElementById(id)?.textContent).join(" ") ?? "";
        expect(name).toContain("the buyer's, twice the payment, and the seller's, twice the value through its order");
        expect(name).toContain("becomes resolved only when the buyer resolves, for every order in the process at once");
        expect(name).toContain("no timeout and no override from outside the parties");
    });

    it("draws the states in order, with the two steps between them", () => {
        const text = drawnText(render(<LockedFundsStateFigure />).container);
        const place = (label: string) => text.indexOf(label);
        expect(place("Not committed")).toBeGreaterThan(-1);
        expect(place("Not committed")).toBeLessThan(place("Committed"));
        expect(place("Committed")).toBeLessThan(place("Resolved"));
        expect(text).toContain("commit");
        expect(text).toContain("both sign; both bonds locked");
        expect(text).toContain("resolve");
        expect(text).toContain("buyer only, all at once");
    });

    it("states where each party's tokens are in each state: in the wallet, locked at twice, then refunded", () => {
        const text = drawnText(render(<LockedFundsStateFigure />).container);
        expect(text.filter((t) => t === "tokens in wallet")).toHaveLength(2);
        expect(text).toContain("2× payment, locked");
        expect(text).toContain("2× running total, locked");
        expect(text).toContain("bond refunded, less payment");
        expect(text).toContain("bond refunded, and paid");
    });

    it("names the two exits a committed order does not have", () => {
        const text = drawnText(render(<LockedFundsStateFigure />).container);
        expect(text).toContain("no timeout exists");
        expect(text).toContain("bonds do not expire");
        expect(text).toContain("nobody can reach in");
        expect(text).toContain("no address can force it");
    });

    it("says in its caption that the missing exits are the mechanism", () => {
        const { container } = render(<LockedFundsStateFigure />);
        expect(container.querySelector("figcaption")).toHaveTextContent("No timeout and no override from outside the parties are not gaps — they are the mechanism.");
    });

    it("points both arrows at the arrowhead minted under its own prefix", () => {
        const { container } = render(<LockedFundsStateFigure idPrefix="kernel-states" />);
        expect(container.querySelector("#kernel-states-arrow")).not.toBeNull();
        const arrows = [...container.querySelectorAll("line[marker-end]")].map((l) => l.getAttribute("marker-end"));
        expect(arrows).toEqual(["url(#kernel-states-arrow)", "url(#kernel-states-arrow)"]);
    });
});

describe("MerkleForestFigure", () => {
    it("describes the agreement: four clauses and their data inside IPFS, hashed to one fingerprint in a block", () => {
        render(<MerkleForestFigure />);
        const drawing = screen.getByRole("img", { name: /One agreement, drawn as a diagram/ });
        const desc = document.getElementById(drawing.getAttribute("aria-labelledby")?.split(" ")[1] ?? "")?.textContent ?? "";
        expect(desc.replace(/\s+/g, " ")).toContain("Four clauses and their data artifacts sit inside an IPFS boundary");
        expect(desc.replace(/\s+/g, " ")).toContain("one line carries that fingerprint into a block of the blockchain");
    });

    it("lists the data's readers as an open list", () => {
        render(<MerkleForestFigure />);
        const readers = within(screen.getByRole("list", { name: "The data's readers" })).getAllByRole("listitem").map((li) => li.textContent);
        expect(readers).toEqual(["public", "private", "personal", "administrative", "…"]);
    });

    it("draws a data artifact for each clause, under generic names", () => {
        const text = drawnText(render(<MerkleForestFigure />).container);
        expect(text.filter((t) => t.startsWith("data "))).toEqual(["data a", "data b", "data c", "data d"]);
        expect(text.filter((t) => t.startsWith("clause "))).toEqual(["clause a", "clause b", "clause c", "clause d"]);
        expect(text).toContain("IPFS");
        expect(text.filter((t) => t === "block")).toHaveLength(5);
    });

    it("colors some data private and some public, each in the color its legend names", () => {
        const { container } = render(<MerkleForestFigure />);
        /** The fill of the box drawn just before the text `label`. */
        const fillOf = (label: string) => {
            const text = [...container.querySelectorAll("svg text")].find((t) => t.textContent === label) as Element;
            return text.previousElementSibling?.getAttribute("class")?.split(" ")[0];
        };
        const privateFill = fillOf("private data");
        const publicFill = fillOf("public data");
        expect(privateFill).not.toBe(publicFill);
        expect(["data a", "data b", "data c", "data d"].map(fillOf)).toEqual([publicFill, privateFill, publicFill, privateFill]);
    });
});

describe("AssetWalletOperatorFigure", () => {
    it("names the triad for a reader who does not see it", () => {
        render(<AssetWalletOperatorFigure />);
        expect(screen.getByRole("list", { name: "The triad: an operator signs for a wallet; the wallet represents an asset" })).toBeInTheDocument();
    });

    it("stacks operator, wallet and asset in that order, each with its gloss", () => {
        render(<AssetWalletOperatorFigure />);
        const rows = screen.getAllByRole("listitem");
        expect(rows.map((r) => r.querySelector("span")?.textContent)).toEqual(["Operator", "Wallet", "Asset"]);
        expect(rows[0]).toHaveTextContent("controls the signing key under the owner's policy — a person, a script, an LLM");
        expect(rows[1]).toHaveTextContent("the asset's on-chain life");
        expect(rows[2]).toHaveTextContent("off-chain, on its owner's books, never tokenized");
    });

    it("says of the wallet alone that it is all FigaroCore ever sees", () => {
        render(<AssetWalletOperatorFigure />);
        const [operator, wallet, asset] = screen.getAllByRole("listitem");
        expect(wallet).toHaveTextContent("— all FigaroCore ever sees");
        expect(operator).not.toHaveTextContent("FigaroCore");
        expect(asset).not.toHaveTextContent("FigaroCore");
    });

    it("joins the rows by what each does for the next: signs for, represents", () => {
        render(<AssetWalletOperatorFigure />);
        const [operator, wallet, asset] = screen.getAllByRole("listitem");
        expect(operator).toHaveTextContent("↓ signs for");
        expect(wallet).toHaveTextContent("↓ represents");
        expect(asset).not.toHaveTextContent("↓");
    });

    it("says in its caption that resolution ends at the wallet", () => {
        const { container } = render(<AssetWalletOperatorFigure className="my-8" />);
        expect(container.querySelector("figcaption")).toHaveTextContent("FigaroCore's resolution ends at the wallet");
        expect(container.querySelector("figure")).toHaveClass("my-8");
    });
});
