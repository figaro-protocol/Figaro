/**
 * PartyTransferPanel — a party of an open process sends tokens of the
 * process's token from its own wallet to another party the order events name.
 *
 * Proves: the recipients are every party of the process less the connected
 * wallet, each once with its roles, a seller among them for a seller; the
 * amount is parsed at the token's own decimals and nothing is suggested;
 * the transfer is the wallet's one `transfer(to, amount)` and the panel then
 * shows what landed and says, naming no clause, where a party may report it;
 * a refused transfer shows its error and no receipt; a failed balance read
 * and a failed decimals read are each said to be a failed read; the batch
 * path's notice shows before the wallet signs on that path alone; and no
 * sentence of the panel uses a word the Core's two operations exclude.
 *
 * Stood in for: the token reads (decimals, symbol, balance) and the transfer
 * write (`useTokenTransfer`, tested in `tests/lib/useTokenTransfer.test.tsx`).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { NetworkRead } from "@/lib/shared/networkRead";

const m = vi.hoisted(() => {
    const m = {
        decimals: { decimals: 6 as number | undefined, ready: true, loading: false },
        balance: { status: "present", value: 25_000_000n } as NetworkRead<bigint>,
        transfer: vi.fn(async (_to: string, _amount: bigint) => `0x${"7e".repeat(32)}` as `0x${string}`),
        refetch: vi.fn(),
        /** Each call the page's public client was asked to estimate. */
        estimated: [] as Array<{ functionName: string; address: string; args: unknown[]; account: string }>,
        // The page's public client, one object as wagmi's is: it prices the
        // transfer before it is sent at 21,000 gas at 1 gwei.
        client: {
            chain: { id: 31337 },
            estimateContractGas: (config: { functionName: string; address: string; args: unknown[]; account: string }) => {
                m.estimated.push(config);
                return Promise.resolve(21_000n);
            },
            getGasPrice: () => Promise.resolve(1_000_000_000n),
        },
    };
    return m;
});

vi.mock("wagmi", async () => (await import("../support/wagmiMock")).wagmiMock({ client: () => m.client }));

vi.mock("@/lib/core/useTokenDecimals", () => ({ default: () => m.decimals }));
vi.mock("@/hooks/useTokenSymbol", () => ({ useTokenSymbol: () => ({ data: "TKN" }) }));
vi.mock("@/lib/core/useTokenBalance", () => ({ default: () => ({ read: m.balance, refetch: m.refetch }) }));
vi.mock("@/lib/core/useTokenTransfer", () => ({
    default: ({ tokenAddress, owner }: { tokenAddress: string; owner: string }) => ({
        transfer: m.transfer,
        // The call as the hook builds it (`transferCallOf`), held in `tests/lib/useTokenTransfer.test.tsx`.
        transferCall: (to: string, amount: bigint) => ({ address: tokenAddress, abi: [], functionName: "transfer", args: [to, amount], account: owner }),
        isSending: false,
    }),
}));

import { PartyTransferPanel, transferRecipients } from "@/components/runtime/PartyTransferPanel";

const TOKEN = "0x00000000000000000000000000000000000000c1" as const;
const BUYER = "0x00000000000000000000000000000000000000b1" as const;
const SELLER_1 = "0x00000000000000000000000000000000000000a1" as const;
const SELLER_2 = "0x00000000000000000000000000000000000000a2" as const;
const ORDERS = [
    { buyer: BUYER, seller: SELLER_1 },
    { buyer: BUYER, seller: SELLER_2 },
];

const optionValues = () =>
    Array.from((screen.getByTestId("party-transfer-to") as HTMLSelectElement).options).map((o) => o.value);

beforeEach(() => {
    m.decimals = { decimals: 6, ready: true, loading: false };
    m.balance = { status: "present", value: 25_000_000n };
    m.transfer.mockReset();
    m.transfer.mockImplementation(async () => `0x${"7e".repeat(32)}` as `0x${string}`);
    m.refetch.mockClear();
    m.estimated = [];
});

describe("transferRecipients", () => {
    it("names every party less the connected wallet, each once with all its roles", () => {
        expect(transferRecipients(ORDERS, BUYER)).toEqual([
            { address: SELLER_1, roles: ["seller"] },
            { address: SELLER_2, roles: ["seller"] },
        ]);
        expect(transferRecipients(ORDERS, SELLER_1)).toEqual([
            { address: BUYER, roles: ["buyer"] },
            { address: SELLER_2, roles: ["seller"] },
        ]);
        // A wallet that is the buyer of one order and the seller of another is one recipient.
        expect(transferRecipients([{ buyer: BUYER, seller: SELLER_1 }, { buyer: SELLER_2, seller: BUYER }], SELLER_1)).toEqual([
            { address: BUYER, roles: ["buyer", "seller"] },
            { address: SELLER_2, roles: ["buyer"] },
        ]);
    });
});

describe("PartyTransferPanel", () => {
    it("offers a seller the buyer and the other seller, never itself, and suggests no amount", () => {
        render(<PartyTransferPanel currency={TOKEN} self={SELLER_1} orders={ORDERS} onBatchPath={false} />);
        expect(optionValues()).toEqual(["", BUYER, SELLER_2]);
        expect((screen.getByTestId("party-transfer-to") as HTMLSelectElement).value).toBe("");
        expect((screen.getByTestId("party-transfer-amount") as HTMLInputElement).value).toBe("");
        expect(screen.getByTestId("party-transfer-send")).toBeDisabled();
        expect(screen.getByTestId("party-transfer-balance").textContent).toBe("Your balance: 25 TKN");
        expect(screen.getByTestId("party-transfer-intro").textContent).toMatch(/it moves no bond and changes no amount of the process/);
    });

    it("sends the amount at the token's decimals to the chosen party, then shows what landed and where a report goes", async () => {
        render(<PartyTransferPanel currency={TOKEN} self={SELLER_1} orders={ORDERS} onBatchPath={false} />);
        fireEvent.change(screen.getByTestId("party-transfer-to"), { target: { value: SELLER_2 } });
        fireEvent.change(screen.getByTestId("party-transfer-amount"), { target: { value: "1.5" } });
        fireEvent.click(screen.getByTestId("party-transfer-send"));
        const sent = await screen.findByTestId("party-transfer-sent");
        expect(m.transfer).toHaveBeenCalledExactlyOnceWith(SELLER_2, 1_500_000n);
        expect(within(sent).getByTestId("party-transfer-sent-to").textContent).toContain(SELLER_2);
        expect(within(sent).getByTestId("party-transfer-sent-amount").textContent).toContain("1.5 TKN");
        expect(within(sent).getByTestId("party-transfer-sent-tx").textContent).toContain(`0x${"7e".repeat(32)}`);
        expect(sent.textContent).toMatch(/a party may report what it did under that term, in the stage cards on this page/);
        expect(sent.textContent).not.toMatch(/attested/i);
        expect(m.refetch).toHaveBeenCalled();
    });

    it("prices the exact transfer before it is sent, and nothing before a party and an amount are chosen", async () => {
        render(<PartyTransferPanel currency={TOKEN} self={SELLER_1} orders={ORDERS} onBatchPath={true} />);
        await new Promise((r) => setTimeout(r, 0));
        expect(screen.queryByTestId("party-transfer-gas-cost")).toBeNull();
        expect(m.estimated).toEqual([]);
        fireEvent.change(screen.getByTestId("party-transfer-to"), { target: { value: SELLER_2 } });
        fireEvent.change(screen.getByTestId("party-transfer-amount"), { target: { value: "1.5" } });
        // 21,000 gas at 1 gwei: 0.000021 tokens of the native token.
        expect((await screen.findByTestId("party-transfer-gas-cost-figure")).textContent).toBe("0.000021");
        expect(m.estimated.at(-1)).toMatchObject({ address: TOKEN, functionName: "transfer", args: [SELLER_2, 1_500_000n], account: SELLER_1 });
        expect(m.transfer).not.toHaveBeenCalled();
    });

    it("a transfer the token refuses shows the refusal and no receipt", async () => {
        m.transfer.mockRejectedValueOnce(new Error("transfer amount exceeds balance"));
        render(<PartyTransferPanel currency={TOKEN} self={BUYER} orders={ORDERS} onBatchPath={false} />);
        fireEvent.change(screen.getByTestId("party-transfer-to"), { target: { value: SELLER_1 } });
        fireEvent.change(screen.getByTestId("party-transfer-amount"), { target: { value: "99" } });
        fireEvent.click(screen.getByTestId("party-transfer-send"));
        await waitFor(() => expect(screen.getByTestId("party-transfer-error").textContent).toMatch(/exceeds balance/));
        expect(screen.queryByTestId("party-transfer-sent")).toBeNull();
    });

    it("a zero or unparseable amount cannot be sent", () => {
        render(<PartyTransferPanel currency={TOKEN} self={BUYER} orders={ORDERS} onBatchPath={false} />);
        fireEvent.change(screen.getByTestId("party-transfer-to"), { target: { value: SELLER_1 } });
        for (const typed of ["0", "1.2.3", "abc"]) {
            fireEvent.change(screen.getByTestId("party-transfer-amount"), { target: { value: typed } });
            expect(screen.getByTestId("party-transfer-send")).toBeDisabled();
        }
    });

    it("a failed balance read is said to be a failed read, and no balance stands in", () => {
        m.balance = { status: "failed" };
        render(<PartyTransferPanel currency={TOKEN} self={BUYER} orders={ORDERS} onBatchPath={false} />);
        expect(screen.getByTestId("party-transfer-balance-failed").textContent).toMatch(/could not be read for your balance in this token/);
        expect(screen.queryByTestId("party-transfer-balance")).toBeNull();
    });

    it("a failed decimals read is said to be a failed read, and no amount can be entered", () => {
        m.decimals = { decimals: undefined, ready: false, loading: false };
        render(<PartyTransferPanel currency={TOKEN} self={BUYER} orders={ORDERS} onBatchPath={false} />);
        expect(screen.getByTestId("party-transfer-decimals-failed").textContent).toMatch(/could not be read for the token's decimals/);
        expect(screen.queryByTestId("party-transfer-amount")).toBeNull();
        expect(screen.queryByTestId("party-transfer-send")).toBeNull();
    });

    it("a decimals read in flight shows loading, and no amount can be entered", () => {
        m.decimals = { decimals: undefined, ready: false, loading: true };
        render(<PartyTransferPanel currency={TOKEN} self={BUYER} orders={ORDERS} onBatchPath={false} />);
        expect(screen.getByTestId("party-transfer-decimals-pending")).toBeTruthy();
        expect(screen.queryByTestId("party-transfer-amount")).toBeNull();
    });

    it("on the batch path, says before the wallet signs that a short wallet reverts its queued batch", () => {
        render(<PartyTransferPanel currency={TOKEN} self={BUYER} orders={ORDERS} onBatchPath />);
        expect(screen.getByTestId("party-transfer-batch-notice").textContent).toMatch(
            /reverts that whole batch, other processes in it included/,
        );
    });

    it("on the direct path, shows no batch notice", () => {
        render(<PartyTransferPanel currency={TOKEN} self={BUYER} orders={ORDERS} onBatchPath={false} />);
        expect(screen.queryByTestId("party-transfer-batch-notice")).toBeNull();
    });

    it("a process with no other party offers no recipient", () => {
        render(<PartyTransferPanel currency={TOKEN} self={BUYER} orders={[{ buyer: BUYER, seller: BUYER }]} onBatchPath={false} />);
        expect(screen.getByTestId("party-transfer-no-recipient")).toBeTruthy();
        expect(screen.queryByTestId("party-transfer-send")).toBeNull();
    });

    it("uses none of the words the Core's two operations exclude", async () => {
        render(<PartyTransferPanel currency={TOKEN} self={SELLER_1} orders={ORDERS} onBatchPath />);
        fireEvent.change(screen.getByTestId("party-transfer-to"), { target: { value: BUYER } });
        fireEvent.change(screen.getByTestId("party-transfer-amount"), { target: { value: "1" } });
        fireEvent.click(screen.getByTestId("party-transfer-send"));
        await screen.findByTestId("party-transfer-sent");
        const text = screen.getByTestId("party-transfer").textContent ?? "";
        expect(text).not.toMatch(/\b(refund|cancel|release|dispute|claim|compensation|remedy|attested|currency)\w*/i);
    });
});
