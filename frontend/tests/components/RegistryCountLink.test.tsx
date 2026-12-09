import React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";

const clausesMock = vi.fn();
const assembliesMock = vi.fn();
const membersMock = vi.fn();
vi.mock("@/lib/registries/useClauseRegistry", () => ({ useAllRegisteredClauses: () => clausesMock() }));
const agreementsMock = vi.fn();
vi.mock("@/lib/registries/useAgreementRegistry", () => ({ usePublishedAgreements: () => agreementsMock() }));
vi.mock("@/lib/registries/useProcessRegistry", () => ({
    getAssemblyLoadError: () => undefined, usePublishedAssemblies: () => assembliesMock() }));
vi.mock("@/lib/registries/useRegisteredMembers", () => ({ useRegisteredMembers: () => membersMock() }));
vi.mock("next/link", () => ({
    default: ({ href, children }: { href: string; children: React.ReactNode }) => <a href={href}>{children}</a>,
}));

import { RegistryCountLink } from "@/components/registries/RegistryCountLink";

const clause = (stakeWithdrawn = false) => ({
    clauseKey: "0x" + "1".repeat(64), contentURI: "ipfs://QmClause", registeredBy: "0x" + "a".repeat(40), stakeWithdrawn,
});
const member = (stakeWithdrawn = false) => ({ address: "0x" + "b".repeat(40), stakeWithdrawn });

const SDK_README = "https://github.com/figaro-protocol/Figaro/blob/main/sdk/README.md";

describe("RegistryCountLink — one component owns the registry scaffolding all three families shared", () => {
    beforeEach(() => {
        clausesMock.mockReturnValue({ read: { status: "present", value: [clause(), clause(), clause(true)] } });
        assembliesMock.mockReturnValue({ read: { status: "present", value: [{ processDesignHash: "0x1" }] } });
        membersMock.mockReturnValue({ read: { status: "present", value: [member(), member(true)] } });
        agreementsMock.mockReturnValue({ read: { status: "present", value: [{ agreementHash: "0x1" }, { agreementHash: "0x2" }, { agreementHash: "0x3" }] } });
    });

    it("clauses: derives the count off live registrations, and its scaffolding names the list of keys (clause kind) and its Registered event", () => {
        render(<RegistryCountLink family="clauses" />);
        // stake-withdrawn registrations are de-surfaced, so 3 events → 2 counted.
        expect(screen.getByTestId("registry-count-clauses").textContent).toContain("2 clauses are registered");
        const body = document.body.textContent ?? "";
        expect(body).toContain("There is no static roster of clauses");
        expect(body).toContain("derived, never stored");
        expect(body).toContain("the list of keys (clause kind)");
        expect(body).toContain("Registered");
        expect(body).toContain("reconstructDiscovery()");
    });

    it("the agent read path points at the SDK README on every family that carries it — never at /spec (the drift this fold closed)", () => {
        for (const family of ["clauses", "agreements", "assemblies"] as const) {
            const { unmount } = render(<RegistryCountLink family={family} />);
            const hrefs = Array.from(document.querySelectorAll("a")).map((a) => a.getAttribute("href"));
            expect(hrefs).toContain(SDK_README);
            expect(hrefs).not.toContain("/spec");
            expect(hrefs).toContain(`/registries?family=${family}`);
            unmount();
        }
    });

    it("assemblies: the same assembly, its own registry and its own repository directory", () => {
        render(<RegistryCountLink family="assemblies" />);
        expect(screen.getByTestId("registry-count-assemblies").textContent).toContain("1 process design is registered");
        const body = document.body.textContent ?? "";
        expect(body).toContain("There is no static roster of process designs");
        expect(body).toContain("Registered");
        expect(body).toContain("the list of keys (process design kind)");
        expect(body).not.toContain("the list of keys (clause kind)");
        const hrefs = Array.from(document.querySelectorAll("a")).map((a) => a.getAttribute("href"));
        expect(hrefs).toContain("https://github.com/figaro-protocol/Figaro/tree/main/process-designs");
    });

    it("members: the count line alone — /members is a one-subject page and carries no scaffolding", () => {
        render(<RegistryCountLink family="members" />);
        expect(screen.getByTestId("registry-count-members").textContent).toContain("1 member is registered");
        const body = document.body.textContent ?? "";
        expect(body).not.toContain("static roster");
        expect(body).not.toContain("reconstructDiscovery()");
        expect(document.querySelectorAll("a")).toHaveLength(1);
    });

    it("a FAILED registry read renders no count — never '0 clauses are registered'", () => {
        clausesMock.mockReturnValue({ read: { status: "absent" } });
        render(<RegistryCountLink family="clauses" />);
        const line = screen.getByTestId("registry-count-clauses").textContent ?? "";
        expect(line).not.toMatch(/\d+ clauses? (is|are) registered/);
        expect(line).not.toContain("Reading the registry");
    });

    it("an unresolved registry read renders the reading state, never a fabricated zero", () => {
        clausesMock.mockReturnValue({ read: { status: "pending" } });
        render(<RegistryCountLink family="clauses" />);
        const line = screen.getByTestId("registry-count-clauses").textContent ?? "";
        expect(line).toContain("Reading the registry");
        expect(line).not.toContain("0 clauses");
        // The scaffolding is a fact about the registry, not about the read — it still renders.
        expect(document.body.textContent).toContain("There is no static roster of clauses");
    });

    it("agreements: its own count, noun, registry and the agreement kind", () => {
        render(<RegistryCountLink family="agreements" />);
        expect(screen.getByTestId("registry-count-agreements").textContent).toContain("3 agreements are registered");
        const body = document.body.textContent ?? "";
        expect(body).toContain("the list of keys (agreement kind)");
        expect(body).not.toContain("the list of keys (clause kind)");
    });

    it.each([
        ["assemblies", assembliesMock],
        ["members", membersMock],
        ["agreements", agreementsMock],
    ] as const)("a FAILED %s read renders no count", (family, mock) => {
        mock.mockReturnValue({ read: { status: "absent" } });
        render(<RegistryCountLink family={family} />);
        const line = screen.getByTestId(`registry-count-${family}`).textContent ?? "";
        expect(line).not.toMatch(/\d+ .* (is|are) registered/);
    });
});
