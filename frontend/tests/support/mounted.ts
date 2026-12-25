/**
 * A page that is already mounted: `useMounted` answers true from the first
 * render. Import it right after vitest, above the module under test:
 *
 *     import "../support/mounted";
 */
import { vi } from "vitest";

vi.mock("@/lib/shared/useMounted", () => ({ useMounted: () => true }));
