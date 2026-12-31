/**
 * The checkout's token answers: its symbol is DNM, and the wallet's balance of
 * it covers every total (`./tokenBalanceHeld`). Import it above the import of
 * `CheckoutView`.
 */
import { vi } from "vitest";
import "./tokenBalanceHeld";

vi.mock("@/hooks/useTokenSymbol", () => ({ useTokenSymbol: () => ({ data: "DNM" }) }));
