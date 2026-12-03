/**
 * A landed act's transaction, linked to the block explorer the chain's own
 * definition names (viem's `blockExplorers`), so a party can check it
 * outside this site. A chain whose definition names none (the devnet's
 * Localhost) shows no link and nothing in its place.
 */
import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { sepolia, polygonAmoy } from "viem/chains";
import { TransactionExplorerLink } from "@/components/shared/TransactionExplorerLink";
import { TransactionReceipt } from "@/components/shared/TransactionReceipt";
import { localAnvil } from "@/lib/shared/chains";

const HASH = `0x${"ab".repeat(32)}` as const;

describe("TransactionExplorerLink", () => {
    it("links to the explorer the chain's definition names, labeled with that explorer's name", () => {
        render(<TransactionExplorerLink hash={HASH} chain={sepolia} />);
        const link = screen.getByRole("link", { name: "Etherscan transaction" });
        expect(link.getAttribute("href")).toBe(`https://sepolia.etherscan.io/tx/${HASH}`);
        expect(link.getAttribute("rel")).toContain("noopener");
    });

    it("takes another chain's explorer from that chain's own definition", () => {
        render(<TransactionExplorerLink hash={HASH} chain={polygonAmoy} />);
        expect(screen.getByRole("link", { name: "PolygonScan transaction" }).getAttribute("href"))
            .toBe(`https://amoy.polygonscan.com/tx/${HASH}`);
    });

    it("renders nothing for a chain whose definition names no explorer", () => {
        const { container } = render(<TransactionExplorerLink hash={HASH} chain={localAnvil} />);
        expect(container.innerHTML).toBe("");
    });

    it("renders nothing with no chain", () => {
        const { container } = render(<TransactionExplorerLink hash={HASH} chain={null} />);
        expect(container.innerHTML).toBe("");
    });
});

describe("TransactionReceipt — a row that carries a transaction", () => {
    it("links that row's transaction beside its value, in both layouts", () => {
        const { rerender } = render(
            <TransactionReceipt rows={[{ label: "Transaction", value: HASH, transaction: HASH }]} chain={sepolia} />,
        );
        expect(screen.getByText(HASH).tagName).toBe("DD");
        expect(screen.getByRole("link", { name: "Etherscan transaction" }).getAttribute("href"))
            .toBe(`https://sepolia.etherscan.io/tx/${HASH}`);
        rerender(
            <TransactionReceipt rows={[{ label: "Tx:", value: HASH, transaction: HASH }]} rowsLayout="inline" chain={sepolia} />,
        );
        expect(screen.getByRole("link", { name: "Etherscan transaction" })).toBeInTheDocument();
    });

    it("links nothing on a row that carries no transaction, or on a chain with no explorer", () => {
        const { rerender } = render(
            <TransactionReceipt rows={[{ label: "IPFS URI", value: "ipfs://x" }]} chain={sepolia} />,
        );
        expect(screen.queryByRole("link")).toBeNull();
        rerender(<TransactionReceipt rows={[{ label: "Transaction", value: HASH, transaction: HASH }]} chain={localAnvil} />);
        expect(screen.queryByRole("link")).toBeNull();
        expect(screen.getByText(HASH)).toBeInTheDocument();
    });
});
