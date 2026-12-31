/**
 * A checkout whose act runs at the click: the balance covers
 * (`./tokenBalanceHeld`), the approve-then-act hook runs the act with nothing
 * to approve, and the token states no symbol. Import it above the import of
 * `CheckoutView`.
 */
import { vi } from "vitest";
import "./tokenBalanceHeld";

vi.mock("@/hooks/useApproveThenAct", () => ({ useApproveThenAct: () => ({ runWithApproval: (_amount: unknown, act: () => void) => act() }) }));
vi.mock("@/hooks/useTokenSymbol", () => ({ useTokenSymbol: () => ({ data: undefined }) }));
