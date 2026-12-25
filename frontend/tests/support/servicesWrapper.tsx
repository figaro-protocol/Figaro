/**
 * The `renderHook` wrapper that hands a test's runtime services to the hooks
 * under test, through the real `RuntimeServicesProvider`:
 *
 *     renderHook(() => useRuntimeServices(), { wrapper: wrapper(services) });
 *
 * It registers no stand-in, so any test may import it.
 */
import type { ReactNode } from "react";
import { RuntimeServicesProvider } from "@/lib/data/runtimeServicesContext";
import type { RuntimeServices } from "@/lib/data/runtimeServices";
import type { HandoffPersistenceService } from "@/lib/data/handoff/handoffPersistenceService";
import { vi } from "vitest";

export function wrapper(services: RuntimeServices) {
    return function Wrapper({ children }: { children: ReactNode }) {
        return <RuntimeServicesProvider services={services}>{children}</RuntimeServicesProvider>;
    };
}

/** A handoff persistence service of spies, for a test to read its calls. */
export function handoffPersistenceStub() {
    return {
        purgeHandoffArtifacts: vi.fn(),
        schedulePurge: vi.fn(),
        sweepDuePurges: vi.fn(),
    } satisfies HandoffPersistenceService;
}
