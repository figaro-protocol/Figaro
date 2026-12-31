/**
 * The wizard's process designs step, mounted and with every clause spec
 * loaded, the clause values and the pinned token's note standing in as
 * nothing. Import it above the form.
 */
import { vi } from "vitest";
import "./mounted";
import "./clauseSpecsLoaded";

vi.mock("@/components/members/ProfileClauseValues", () => ({ ProfileClauseValues: () => null }));
vi.mock("@/components/members/PinnedTokenNote", () => ({ PinnedTokenNote: () => null }));
