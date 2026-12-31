/**
 * The wallet holds more of every token than any test asks for: the balance is
 * read and covers. Import it above the module under test.
 */
import { vi } from "vitest";

vi.mock("@/lib/core/useTokenBalance", () => ({ default: () => ({ read: { status: "present", value: 10n ** 30n }, refetch: () => {} }) }));
