/**
 * The registry holds no process design: the read has answered, with none.
 * Import it above the module under test.
 */
import { vi } from "vitest";

vi.mock("@/lib/registries/processDesignChoices", async () => {
    const { NO_PROCESS_DESIGNS } = await import("./processDesignChoice");
    return { useProcessDesignChoices: () => NO_PROCESS_DESIGNS };
});
