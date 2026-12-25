/**
 * `MemberAgentIdentity` (`components/members/MemberAgentIdentity.tsx`): the
 * services a member declares for its agent, and what the page says about the
 * member's did:web.
 *
 * A DID document that names the wallet is "consistent", and the page says in
 * the same breath that this proves no control. One that names another wallet
 * is "inconsistent"; one that could not be resolved is "unconfirmed", with the
 * reason. A member that declares nothing shows nothing.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { MemberAgentIdentity } from "@/components/members/MemberAgentIdentity";

const SELLER = "0x00000000000000000000000000000000000000a1";
const DID = "did:web:atelier.example";

const m = vi.hoisted(() => ({
    services: undefined as Record<string, string | undefined> | undefined,
    did: { consistent: false, isLoading: false, error: null as string | null },
    servicesAskedFor: [] as unknown[],
    didAskedFor: [] as unknown[][],
}));

vi.mock("@/lib/registries/useMembersRegistry", () => ({
    useAgentServices: (address: unknown) => {
        m.servicesAskedFor.push(address);
        return { data: m.services ? { services: m.services } : undefined, isLoading: false };
    },
}));
vi.mock("@/lib/agent/useDidWeb", () => ({
    useDidConsistency: (...args: unknown[]) => {
        m.didAskedFor.push(args);
        return m.did;
    },
}));

/** Each listed endpoint as `label: value`. */
const endpoints = () => screen.queryAllByRole("listitem").map((li) => li.textContent);

beforeEach(() => {
    m.services = undefined;
    m.did = { consistent: false, isLoading: false, error: null };
    m.servicesAskedFor = [];
    m.didAskedFor = [];
});

describe("MemberAgentIdentity", () => {
    it("shows nothing for a member whose services are not read or not declared", () => {
        const { container } = render(<MemberAgentIdentity sellerAddress={SELLER} />);
        expect(container).toBeEmptyDOMElement();
    });

    it("shows nothing for a profile whose services are all empty", () => {
        m.services = { mcp: "", did: undefined };
        const { container } = render(<MemberAgentIdentity sellerAddress={SELLER} />);
        expect(container).toBeEmptyDOMElement();
    });

    it("reads the services of the seller it is given, and checks its DID against that seller's address", () => {
        m.services = { did: DID };
        render(<MemberAgentIdentity sellerAddress={SELLER} />);
        expect(m.servicesAskedFor).toContain(SELLER);
        expect(m.didAskedFor.at(-1)).toEqual([DID, SELLER]);
    });

    it("lists each declared endpoint under its usual label, a service with no usual label under the member's own word, and leaves out an empty one", () => {
        m.services = { mcp: "https://a.example/mcp", a2a: "https://a.example/a2a", rest: "https://a.example/api", ens: "atelier.eth", relay: "https://relay.example", matrix: "@atelier:example.org", nostr: "" };
        render(<MemberAgentIdentity sellerAddress={SELLER} />);
        expect(endpoints()).toEqual([
            "MCP: https://a.example/mcp",
            "A2A: https://a.example/a2a",
            "REST: https://a.example/api",
            "ENS: atelier.eth",
            "Relay: https://relay.example",
            "matrix: @atelier:example.org",
        ]);
        expect(screen.queryByTestId("did-status")).toBeNull();
    });

    it("gives the DID its own line and does not repeat it among the endpoints", () => {
        m.services = { did: DID, mcp: "https://a.example/mcp" };
        render(<MemberAgentIdentity sellerAddress={SELLER} />);
        expect(screen.getByText(DID).tagName).toBe("CODE");
        expect(endpoints()).toEqual(["MCP: https://a.example/mcp"]);
    });

    it("shows a DID with no other service, and no empty list", () => {
        m.services = { did: DID };
        render(<MemberAgentIdentity sellerAddress={SELLER} />);
        expect(screen.getByText(DID)).toBeInTheDocument();
        expect(screen.queryByRole("list")).toBeNull();
    });

    it("says checking while the DID document is resolved, whatever the earlier answer", () => {
        m.services = { did: DID };
        m.did = { consistent: true, isLoading: true, error: null };
        render(<MemberAgentIdentity sellerAddress={SELLER} />);
        const status = screen.getByTestId("did-status");
        expect(status).toHaveTextContent("checking…");
        expect(status).not.toHaveAttribute("data-consistent");
    });

    it("says consistent when the document names this wallet, and that this proves no control", () => {
        m.services = { did: DID };
        m.did = { consistent: true, isLoading: false, error: null };
        render(<MemberAgentIdentity sellerAddress={SELLER} />);
        const status = screen.getByTestId("did-status");
        expect(status).toHaveTextContent("✓ consistent · DID names this wallet");
        expect(status).toHaveAttribute("data-consistent", "true");
        expect(status.getAttribute("title")).toContain("It does not prove the wallet controls the DID");
    });

    it("says inconsistent when the document resolved and names another wallet", () => {
        m.services = { did: DID };
        render(<MemberAgentIdentity sellerAddress={SELLER} />);
        const status = screen.getByTestId("did-status");
        expect(status).toHaveTextContent("inconsistent · DID does not name this wallet");
        expect(status).toHaveAttribute("data-consistent", "false");
        expect(status).not.toHaveAttribute("title");
    });

    it("says unconfirmed, with the reason, when the document could not be resolved", () => {
        m.services = { did: DID };
        m.did = { consistent: false, isLoading: false, error: "atelier.example did not answer" };
        render(<MemberAgentIdentity sellerAddress={SELLER} />);
        const status = screen.getByTestId("did-status");
        expect(status).toHaveTextContent("unconfirmed · could not resolve");
        expect(status).toHaveAttribute("data-consistent", "false");
        expect(status).toHaveAttribute("title", "atelier.example did not answer");
    });
});
