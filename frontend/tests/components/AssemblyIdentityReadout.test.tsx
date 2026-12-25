/**
 * The designer canvas's identity readout
 * (`app/(tools)/processes/designer/_components/AssemblyIdentity.tsx`): the
 * slug and the process design key of what is composed now, the reason when
 * the composition cannot be built, and nothing when nothing is composed.
 * The readout is derived again when the clause specs or the registered
 * agreements it was built from change.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { AssemblyIdentity } from "@/app/(tools)/processes/designer/_components/AssemblyIdentity";
import type { DesignSnapshot } from "@/lib/designer/syntheticDesignStore";

const HASH = `0x${"ab".repeat(4)}${"00".repeat(24)}${"cd".repeat(4)}`;
const SNAPSHOT = { name: "Escrowed delivery", orders: [] } as unknown as DesignSnapshot;

const m = vi.hoisted(() => ({
    identity: vi.fn(),
    specsVersion: 0,
    agreementsVersion: 0,
}));

vi.mock("@/lib/designer/draftToAssembly", () => ({ snapshotAssemblyIdentity: m.identity }));
vi.mock("@/lib/registries/useClauseSpecs", () => ({ useClauseSpecs: () => ({ version: m.specsVersion }) }));
vi.mock("@/lib/registries/useAgreementRegistry", () => ({ useRegisteredAgreementsVersion: () => m.agreementsVersion }));

beforeEach(() => {
    m.identity.mockReset();
    m.identity.mockReturnValue({ processDesignHash: HASH, slug: "escrowed-delivery-abababab", error: null });
    m.specsVersion = 0;
    m.agreementsVersion = 0;
});

describe("AssemblyIdentity", () => {
    it("shows nothing, and derives nothing, when nothing is composed", () => {
        const { container } = render(<AssemblyIdentity snapshot={null} />);
        expect(container).toBeEmptyDOMElement();
        expect(m.identity).not.toHaveBeenCalled();
    });

    it("shows the slug and the key of the composition it is given: the key shortened, whole in its title", () => {
        render(<AssemblyIdentity snapshot={SNAPSHOT} />);
        expect(m.identity).toHaveBeenCalledWith(SNAPSHOT);
        expect(screen.getByTestId("designer-composition-slug")).toHaveTextContent("escrowed-delivery-abababab");
        const hash = screen.getByTestId("designer-assembly-hash");
        expect(hash).toHaveTextContent(`${HASH.slice(0, 10)}…${HASH.slice(-6)}`);
        expect(hash).toHaveAttribute("title", HASH);
        expect(screen.getByTestId("designer-composition-identity")).toHaveTextContent("The name and descriptions are excluded");
    });

    it("says why when the composition cannot be built, and shows no slug or key", () => {
        m.identity.mockReturnValue({ processDesignHash: null, slug: null, error: "Clause \"cold-chain\" is composed at the wrong scope." });
        render(<AssemblyIdentity snapshot={SNAPSHOT} />);
        expect(screen.getByTestId("designer-composition-identity")).toHaveTextContent("Clause \"cold-chain\" is composed at the wrong scope.");
        expect(screen.queryByTestId("designer-composition-slug")).toBeNull();
        expect(screen.queryByTestId("designer-assembly-hash")).toBeNull();
    });

    it("shows the new slug when the composition changes", () => {
        const { rerender } = render(<AssemblyIdentity snapshot={SNAPSHOT} />);
        m.identity.mockReturnValue({ processDesignHash: HASH, slug: "open-disclosure-12345678", error: null });
        rerender(<AssemblyIdentity snapshot={{ ...SNAPSHOT }} />);
        expect(screen.getByTestId("designer-composition-slug")).toHaveTextContent("open-disclosure-12345678");
    });

    it("does not derive again while the composition, the specs and the agreements are the same", () => {
        const { rerender } = render(<AssemblyIdentity snapshot={SNAPSHOT} />);
        rerender(<AssemblyIdentity snapshot={SNAPSHOT} />);
        expect(m.identity).toHaveBeenCalledTimes(1);
    });

    it.each([
        ["a clause spec loads", () => { m.specsVersion += 1; }],
        ["a registered agreement is read", () => { m.agreementsVersion += 1; }],
    ])("derives again for the same composition when %s", (_what, change) => {
        m.identity.mockReturnValue({ processDesignHash: null, slug: null, error: "Clause spec not loaded." });
        const { rerender } = render(<AssemblyIdentity snapshot={SNAPSHOT} />);
        expect(screen.queryByTestId("designer-composition-slug")).toBeNull();
        change();
        m.identity.mockReturnValue({ processDesignHash: HASH, slug: "escrowed-delivery-abababab", error: null });
        rerender(<AssemblyIdentity snapshot={SNAPSHOT} />);
        expect(screen.getByTestId("designer-composition-slug")).toHaveTextContent("escrowed-delivery-abababab");
    });
});
