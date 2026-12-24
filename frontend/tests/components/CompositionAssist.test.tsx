/**
 * The designer canvas's hand-off to the designer's own agent
 * (`app/(tools)/processes/designer/_components/CompositionAssist.tsx`).
 *
 * Out: the canvas as the process design publish would anchor, with the
 * agreements newly composed for it, to copy. In: a pasted composition, which
 * reaches the canvas only when it parses, its agreements are read, and the
 * designer accepts the replacement; each refusal says why and keeps the paste.
 * Nothing is published from here.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { CompositionAssist } from "@/app/(tools)/processes/designer/_components/CompositionAssist";
import type { DesignSnapshot } from "@/lib/designer/syntheticDesignStore";

const SNAPSHOT = { name: "Escrowed delivery" } as unknown as DesignSnapshot;
const BUILT = { assembly: { name: "Escrowed delivery", agreements: [{ agreement: "0x02" }] }, agreements: { "0x02": { clauses: ["b", "a"] } } };
const PARSED = { ok: true, assembly: { agreements: [] }, agreements: {} };
const HYDRATED = { assembly: { name: "From the agent" } };
const COMPOSE_KEYS = new Set(["0x02"]);

const m = vi.hoisted(() => ({
    toAssembly: vi.fn(),
    parse: vi.fn(),
    hydrate: vi.fn(),
    writeText: vi.fn(),
}));

vi.mock("@/lib/designer/draftToAssembly", () => ({ snapshotToAssembly: m.toAssembly }));
vi.mock("@/lib/designer/assemblyToDraft", () => ({ parseAssemblyJson: m.parse, hydrateImportedAssembly: m.hydrate }));

const getSnapshot = vi.fn<() => DesignSnapshot | null>();
const onImport = vi.fn<(hydrated: unknown, composeKeys: ReadonlySet<string>) => boolean>();

function open() {
    render(<CompositionAssist getSnapshot={getSnapshot} onImportAssembly={onImport as never} />);
    fireEvent.click(screen.getByTestId("designer-assist-open"));
}
const paste = (text: string) => fireEvent.change(screen.getByTestId("designer-assist-import-input"), { target: { value: text } });
const importIt = () => fireEvent.click(screen.getByTestId("designer-assist-import"));
const pasted = () => (screen.getByTestId("designer-assist-import-input") as HTMLTextAreaElement).value;

beforeEach(() => {
    vi.clearAllMocks();
    getSnapshot.mockReturnValue(SNAPSHOT);
    m.toAssembly.mockReturnValue(BUILT);
    m.parse.mockReturnValue(PARSED);
    m.hydrate.mockResolvedValue({ hydrated: HYDRATED, composeKeys: COMPOSE_KEYS });
    m.writeText.mockResolvedValue(undefined);
    onImport.mockReturnValue(true);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: m.writeText } });
});

describe("CompositionAssist: the draft handed out", () => {
    it("is closed until asked for, and serializes nothing before then", () => {
        render(<CompositionAssist getSnapshot={getSnapshot} onImportAssembly={onImport as never} />);
        expect(screen.queryByRole("dialog")).toBeNull();
        expect(getSnapshot).not.toHaveBeenCalled();
    });

    it("shows the canvas as the built process design and its new agreements, keys in canonical order", () => {
        open();
        expect(m.toAssembly).toHaveBeenCalledWith(SNAPSHOT);
        const shown = (screen.getByTestId("designer-assist-assembly") as HTMLTextAreaElement).value;
        expect(JSON.parse(shown)).toEqual(BUILT);
        expect(shown).toBe(JSON.stringify({
            agreements: { "0x02": { clauses: ["b", "a"] } },
            assembly: { agreements: [{ agreement: "0x02" }], name: "Escrowed delivery" },
        }, null, 2));
        expect(screen.getByTestId("designer-assist-assembly")).toHaveAttribute("readonly");
    });

    it("Copy writes exactly the shown text to the clipboard and says Copied", async () => {
        open();
        const shown = (screen.getByTestId("designer-assist-assembly") as HTMLTextAreaElement).value;
        fireEvent.click(screen.getByTestId("designer-assist-copy"));
        await waitFor(() => expect(screen.getByTestId("designer-assist-copy")).toHaveTextContent("Copied"));
        expect(m.writeText).toHaveBeenCalledWith(shown);
    });

    it("with no order on the canvas says to add one, and offers no text and no Copy", () => {
        getSnapshot.mockReturnValue(null);
        open();
        expect(screen.getByTestId("designer-assist-assembly-empty")).toHaveTextContent("Add at least one order to the canvas first.");
        expect(screen.queryByTestId("designer-assist-assembly")).toBeNull();
        expect(screen.queryByTestId("designer-assist-copy")).toBeNull();
        expect(m.toAssembly).not.toHaveBeenCalled();
    });

    it("says why when the canvas cannot be built into a process design", () => {
        m.toAssembly.mockImplementation(() => { throw new Error("Order 2 composes no clause."); });
        open();
        expect(screen.getByTestId("designer-assist-assembly-empty")).toHaveTextContent("Order 2 composes no clause.");
        expect(screen.queryByTestId("designer-assist-copy")).toBeNull();
    });

    it("links to how agents take part, and closes from its Close button", () => {
        open();
        expect(screen.getByRole("link", { name: "how agents participate" })).toHaveAttribute("href", "/agents");
        fireEvent.click(screen.getByRole("button", { name: "Close" }));
        expect(screen.queryByRole("dialog")).toBeNull();
    });

    it("serializes the canvas again each time it is opened", () => {
        open();
        fireEvent.click(screen.getByRole("button", { name: "Close" }));
        m.toAssembly.mockReturnValue({ assembly: { name: "Edited" }, agreements: {} });
        fireEvent.click(screen.getByTestId("designer-assist-open"));
        expect(JSON.parse((screen.getByTestId("designer-assist-assembly") as HTMLTextAreaElement).value)).toEqual({ assembly: { name: "Edited" }, agreements: {} });
    });
});

describe("CompositionAssist: the composition pasted back", () => {
    it("cannot import while nothing but blank space is pasted", () => {
        open();
        expect(screen.getByTestId("designer-assist-import")).toBeDisabled();
        paste("   \n");
        expect(screen.getByTestId("designer-assist-import")).toBeDisabled();
        paste("{}");
        expect(screen.getByTestId("designer-assist-import")).toBeEnabled();
    });

    it("hands the canvas the hydrated design and the keys to compose, then closes", async () => {
        open();
        paste('{"assembly":{}}');
        importIt();
        await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
        expect(m.parse).toHaveBeenCalledWith('{"assembly":{}}');
        expect(m.hydrate).toHaveBeenCalledWith(PARSED);
        expect(onImport).toHaveBeenCalledTimes(1);
        expect(onImport).toHaveBeenCalledWith(HYDRATED, COMPOSE_KEYS);
    });

    it("opens empty again after an import", async () => {
        open();
        paste('{"assembly":{}}');
        importIt();
        await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
        fireEvent.click(screen.getByTestId("designer-assist-open"));
        expect(pasted()).toBe("");
        expect(screen.queryByTestId("designer-assist-import-error")).toBeNull();
    });

    it("a paste that does not parse says why, reads nothing and leaves the canvas alone", async () => {
        m.parse.mockReturnValue({ ok: false, error: "Not valid JSON." });
        open();
        paste("{not json");
        importIt();
        expect(await screen.findByTestId("designer-assist-import-error")).toHaveTextContent("Not valid JSON.");
        expect(m.hydrate).not.toHaveBeenCalled();
        expect(onImport).not.toHaveBeenCalled();
        expect(pasted()).toBe("{not json");
    });

    it("an agreement that cannot be read says why and leaves the canvas alone", async () => {
        m.hydrate.mockResolvedValue({ error: "Agreement 0x02 is in neither the paste nor the registry." });
        open();
        paste('{"assembly":{}}');
        importIt();
        expect(await screen.findByTestId("designer-assist-import-error")).toHaveTextContent("Agreement 0x02 is in neither the paste nor the registry.");
        expect(onImport).not.toHaveBeenCalled();
        expect(screen.getByRole("dialog")).toBeInTheDocument();
    });

    it("stays open with the paste intact when the designer declines the replacement", async () => {
        onImport.mockReturnValue(false);
        open();
        paste('{"assembly":{}}');
        importIt();
        await waitFor(() => expect(onImport).toHaveBeenCalledTimes(1));
        expect(screen.getByRole("dialog")).toBeInTheDocument();
        expect(pasted()).toBe('{"assembly":{}}');
        expect(screen.queryByTestId("designer-assist-import-error")).toBeNull();
    });

    it("says the canvas's own reason when it cannot take the design, and stays open", async () => {
        onImport.mockImplementation(() => { throw new Error("Clause \"cold-chain\" is not registered here."); });
        open();
        paste('{"assembly":{}}');
        importIt();
        expect(await screen.findByTestId("designer-assist-import-error")).toHaveTextContent("Clause \"cold-chain\" is not registered here.");
        expect(pasted()).toBe('{"assembly":{}}');
    });

    it("editing the paste clears the earlier refusal", async () => {
        m.parse.mockReturnValue({ ok: false, error: "Not valid JSON." });
        open();
        paste("{not json");
        importIt();
        await screen.findByTestId("designer-assist-import-error");
        paste("{");
        expect(screen.queryByTestId("designer-assist-import-error")).toBeNull();
    });
});
