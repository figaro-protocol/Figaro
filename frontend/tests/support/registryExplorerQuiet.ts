/**
 * The registry explorer (`/registries`) with the two things no test of its
 * clause rows reads stood in: no member is registered, and a process design's
 * shape line is not drawn. Import it above the import of `RegistryExplorer`.
 */
import { vi } from "vitest";

vi.mock("@/lib/registries/useRegisteredMembers", () => ({ useRegisteredMembers: () => ({ read: { status: "present", value: [] } }) }));
vi.mock("@/components/process-designs/ProcessDesignShapeLine", () => ({ ProcessDesignShapeLine: () => null }));
