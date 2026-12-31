/**
 * The registry of process designs, answered by three spies: the published
 * list, each design's read, and why a design did not load (nothing, until a
 * test answers). Import it above `useProcessDesignChoices`.
 */
import { vi } from "vitest";

export const publishedMock = vi.fn();
export const fetchHydratedProcessDesignMock = vi.fn();
export const loadErrorMock = vi.fn<(hash: string) => string | undefined>(() => undefined);

vi.mock("@/lib/registries/useProcessDesignRegistry", () => ({
    usePublishedProcessDesigns: () => publishedMock(),
    fetchHydratedProcessDesign: (...args: unknown[]) => fetchHydratedProcessDesignMock(...args),
    getProcessDesignLoadError: (hash: string) => loadErrorMock(hash),
}));
