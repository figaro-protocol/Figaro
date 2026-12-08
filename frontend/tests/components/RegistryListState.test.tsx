/**
 * RegistryListState — the one ladder every registration list of one address
 * renders through: mounted, the address (`OneAddressList`), failed, absent, loading,
 * empty, rows. A failed
 * registry read says that the network could not be read, and shows no row (docs/OPEN_WORLD.md § 1 "No
 * fallbacks"): never the empty-state sentence. A read that answered with nothing shows nothing. Only a read
 * in flight shows a loading line; a resolved-empty read its empty state.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";

const WALLET = "0x70997970c51812dc3a010c7d01b50e0d17dc79c8" as const;

type Scan = { read: { status: "pending" } | { status: "absent" } | { status: "failed" } | { status: "present"; value: unknown[] }; refetch: () => void };

const mocks = vi.hoisted(() => ({
    address: undefined as `0x${string}` | undefined,
    scan: { read: { status: "pending" }, refetch: () => {} } as Scan,
}));

vi.mock("next/link", async () => {
    const React = await import("react");
    return {
        default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) =>
            React.createElement("a", { href, ...rest }, children),
    };
});
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {} }) }));
vi.mock("wagmi", async () => (await import("../support/wagmiMock")).wagmiMock({ address: () => mocks.address }));
vi.mock("@/lib/shared/useMounted", () => ({ useMounted: () => true }));
vi.mock("@/lib/registries/useRegisterClause", () => ({
    useRegisteredClausesByWallet: () => mocks.scan,
}));
vi.mock("@/lib/registries/useWithdrawStake", () => ({
    useWithdrawClause: () => ({ withdraw: async () => undefined }),
    useWithdrawAgreement: () => ({ withdraw: async () => undefined }),
}));
vi.mock("@/lib/registries/useClauseSpecs", () => ({ useClauseSpecs: () => ({}) }));
vi.mock("@/lib/registries/registryWrites", () => ({ useRegistryWriteVersion: () => 0 }));
vi.mock("@/lib/registries/assemblyChoices", () => ({ useAssemblyChoices: () => mocks.scan }));
vi.mock("@/lib/registries/useAgreementRegistry", () => ({
    usePublishedAgreements: () => mocks.scan,
    fetchRegisteredAgreement: async () => null,
    warmRegisteredAgreement: () => undefined,
    getRegisteredAgreement: () => undefined,
    useRegisteredAgreementsVersion: () => 0,
}));

import { ClausesList } from "@/app/(tools)/processes/designer/_components/ClausesList";
import { PublishedList } from "@/app/(tools)/processes/designer/_components/PublishedList";
import { RegisteredAgreementsReclaim } from "@/app/(tools)/processes/designer/_components/RegisteredAgreementsReclaim";
import { RegisteredClausesReclaim } from "@/app/(tools)/clauses/register/_components/RegisteredClausesReclaim";

const LISTS = [
    ["ClausesList", ClausesList],
    ["PublishedList", PublishedList],
    ["RegisteredAgreementsReclaim", RegisteredAgreementsReclaim],
    ["RegisteredClausesReclaim", RegisteredClausesReclaim],
] as const;

describe("registration lists through RegistryListState", () => {
    beforeEach(() => {
        mocks.address = WALLET;
        mocks.scan = { read: { status: "pending" }, refetch: () => {} };
    });

    it.each(LISTS)("%s says the network could not be read for a failed registry read: no row, no empty-state sentence, no loading line", (_name, List) => {
        mocks.scan = { ...mocks.scan, read: { status: "failed" } };
        const { container } = render(<List />);
        const text = container.textContent ?? "";
        expect(text).toMatch(/^The network could not be read for the registered (clauses|agreements|process designs), so nothing is shown here\.$/);
        expect(text).not.toMatch(/haven.t (registered|published)/);
        expect(text).not.toMatch(/Loading/);
        expect(container.querySelectorAll("li")).toHaveLength(0);
    });

    it.each(LISTS)("%s renders nothing for a read that answered with nothing to read", (_name, List) => {
        mocks.scan = { ...mocks.scan, read: { status: "absent" } };
        const { container } = render(<List />);
        expect(container.textContent).toBe("");
    });

    it.each(LISTS)("%s shows its empty state for a resolved-empty read", (_name, List) => {
        mocks.scan = { ...mocks.scan, read: { status: "present", value: [] } };
        const { container } = render(<List />);
        expect(container.textContent ?? "").toMatch(/haven.t (registered|published)/);
    });

    it.each(LISTS)("%s shows a loading line only while the read is in flight", (_name, List) => {
        mocks.scan = { ...mocks.scan, read: { status: "pending" } };
        const { container } = render(<List />);
        expect(container.textContent ?? "").toMatch(/Loading/);
    });

    it.each(LISTS)("%s, with no address named, says the list is one address's and points to /registries", (_name, List) => {
        mocks.address = undefined;
        const { container } = render(<List />);
        expect(container.textContent ?? "").toMatch(/of one address, and this page names none/);
        expect(container.querySelector('a[href^="/registries"]')).toBeTruthy();
        expect(container.querySelector("button")).toBeNull();
    });
});
