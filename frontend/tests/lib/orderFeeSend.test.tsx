/**
 * The direct-path commit is sent with the order fee, in one Multicall3
 * `aggregate3Value`: the designer's, the DAO's and the founder's shares, then
 * the committing call, all or nothing. Both write sites that commit send this
 * way, FigaroCore's `commit` (`useFigaroActions.commit`) and the swap
 * coordinator's `swapAndCommit` (`useSwapAndCommitActions`).
 *
 * The fee is the same for every order of the same kind at the same base fee:
 * a designer the order lacks, or one whose address refuses ETH, has its share
 * sent to the DAO. A chain whose DAO or founder is not stated sends nothing,
 * and a committing call that would revert is reported by its contract's error
 * name before the wallet opens.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderHook } from "@testing-library/react";
import { decodeFunctionData, encodeFunctionData, type Abi } from "viem";
import {
    CORE_ABI,
    DISABLED_SWAP_FUNDING_LEG,
    MULTICALL3_ADDRESS,
    PROCESS_DESIGN_KIND,
    WITNESS_SWAP_AND_COMMIT_COORDINATOR_ABI,
    orderFee,
    type Agreement,
    type Commitment,
} from "@figaro-protocol/sdk";
import { revertOf } from "../support/contractRevert";
import { TX, WRITE_SITE_COMMITMENT, writeClient, CONFIGURED_CORE as CORE, CONFIGURED_KEY_REGISTRY as KEY_REGISTRY, CONFIGURED_SWAP_COORDINATOR as SWAP_COORDINATOR } from "../support/writeSiteMock";
import devnet from "../../../deployments/31337.expected.json";

const w = vi.hoisted(() => {
    process.env.NEXT_PUBLIC_FIGARO_CORE = "0x00000000000000000000000000000000000c0e01";
    process.env.NEXT_PUBLIC_KEY_REGISTRY = "0x00000000000000000000000000000000000c1a01";
    process.env.NEXT_PUBLIC_MEMBERS_REGISTRY = "0x00000000000000000000000000000000000e3b01";
    process.env.NEXT_PUBLIC_DAO_TREASURY = "0x00000000000000000000000000000000000da001";
    return {
        address: "0x70997970c51812dc3a010c7d01b50e0d17dc79c8" as `0x${string}`,
        client: {} as Record<string, unknown>,
        write: undefined as unknown as ReturnType<typeof vi.fn>,
        /** The share recipients whose transfer the simulated bundle fails. */
        refusing: new Set<string>(),
        /** The list of keys' answer for the process design: its registrant, or none. */
        designer: "0x00000000000000000000000000000000000de501" as `0x${string}` | null,
        /** Whether that registrant withdrew the deposit. */
        withdrawn: false,
    };
});

vi.mock("wagmi", async () => {
    const { wagmiMock, writeHooks } = await import("../support/wagmiMock");
    return wagmiMock({ address: () => w.address, client: () => w.client }, writeHooks(() => w.write));
});
vi.mock("@/lib/shared/publicClient", () => ({ publicClient: {} }));
vi.mock("@/lib/composability/contracts", () => ({
    getWitnessSwapAndCommitCoordinator: () => "0x00000000000000000000000000000000000c0a01",
}));

import { useFigaroActions } from "@/lib/core/useFigaroActions";
import { useSwapAndCommitActions } from "@/lib/composability/useSwapAndCommitActions";
import { quoteOrderFee, type FeeRecipientsClient } from "@/lib/fee/orderFee";
import { QUOTE_DESIGNER as DESIGNER } from "../support/batchPaymentMock";

const DAO = "0x00000000000000000000000000000000000da001";
const FOUNDER = devnet.wallets.founder;
const DESIGN_HASH = `0x${"ab".repeat(32)}` as `0x${string}`;
const BASE_FEE = 3n * 10n ** 9n;
const AGREEMENT = { clauses: [], provenance: { agreementHash: DESIGN_HASH, processDesignHash: DESIGN_HASH } } as unknown as Agreement;
const FEE = orderFee(true, BASE_FEE);

type Call3Value = { target: string; allowFailure: boolean; value: bigint; callData: `0x${string}` };

beforeEach(() => {
    process.env.NEXT_PUBLIC_DAO_TREASURY = DAO;
    w.refusing = new Set();
    w.designer = DESIGNER;
    w.withdrawn = false;
    w.client = writeClient({
        chain: { id: 31337 },
        getCode: vi.fn(async () => "0x6001"),
        call: vi.fn(async () => ({ data: undefined })),
        getBlock: vi.fn(async () => ({ baseFeePerGas: BASE_FEE, timestamp: 50n })),
        readContract: vi.fn(async ({ address, functionName, args }: { address: string; functionName: string; args: readonly unknown[] }) => {
            if (address.toLowerCase() !== KEY_REGISTRY || functionName !== "standing") throw new Error(`unstubbed read ${functionName}`);
            expect(args).toEqual([PROCESS_DESIGN_KIND, DESIGN_HASH]);
            return w.designer ? [w.designer, 1n, w.withdrawn] : ["0x0000000000000000000000000000000000000000", 0n, false];
        }),
        simulateContract: vi.fn(async ({ functionName, args }: { functionName: string; args: readonly [readonly Call3Value[]] }) => {
            if (functionName !== "aggregate3Value") return { request: {} };
            return { result: args[0].map((c) => ({ success: !w.refusing.has(c.target.toLowerCase()), returnData: "0x" })) };
        }),
    });
    w.write = vi.fn(async () => TX);
});

const simulate = () => w.client.simulateContract as ReturnType<typeof vi.fn>;

/** The one transaction sent: its target, function, value and the calls it carries. */
function sentBundle() {
    expect(w.write).toHaveBeenCalledTimes(1);
    const [config] = w.write.mock.calls[0];
    const calls = (config.args as [readonly Call3Value[]])[0];
    return { config, calls };
}

/** The transfers of a bundle by recipient, lowercased, and the committing call. */
function sharesOf(calls: readonly Call3Value[]) {
    const transfers = calls.slice(0, -1);
    for (const t of transfers) {
        expect(t.callData).toBe("0x");
        expect(t.allowFailure).toBe(false);
    }
    return transfers.map((t) => [t.target.toLowerCase(), t.value] as const);
}

const commitWith = (agreement: Agreement | null) => renderHook(() => useFigaroActions()).result.current.commit(WRITE_SITE_COMMITMENT, "0x01", "0x02", agreement);

describe("useFigaroActions.commit — the order fee and FigaroCore's commit in one Multicall3 transaction", () => {
    it("sends aggregate3Value to Multicall3 with the fee as its value: 60% designer, 30% DAO, 10% founder, then the commit", async () => {
        await expect(commitWith(AGREEMENT)).resolves.toBe(TX);
        const { config, calls } = sentBundle();
        expect(config.address).toBe(MULTICALL3_ADDRESS);
        expect(config.functionName).toBe("aggregate3Value");
        expect(config.value).toBe(FEE);
        expect(sharesOf(calls)).toEqual([
            [DESIGNER, (FEE * 60n) / 100n],
            [DAO, (FEE * 30n) / 100n],
            [FOUNDER.toLowerCase(), FEE - (FEE * 60n) / 100n - (FEE * 30n) / 100n],
        ]);
        const committing = calls.at(-1)!;
        expect(committing.target.toLowerCase()).toBe(CORE);
        expect(committing.allowFailure).toBe(false);
        expect(committing.value).toBe(0n);
        expect(committing.callData).toBe(encodeFunctionData({ abi: CORE_ABI as Abi, functionName: "commit", args: [WRITE_SITE_COMMITMENT, "0x01", "0x02"] }));
    });

    it("simulates the commit alone before the bundle, and the bundle it sends before sending it", async () => {
        await commitWith(AGREEMENT);
        const simulated = simulate().mock.calls.map(([c]) => `${String(c.address).toLowerCase()}.${c.functionName}`);
        expect(simulated[0]).toBe(`${CORE}.commit`);
        expect(simulated.slice(1)).toEqual([`${MULTICALL3_ADDRESS.toLowerCase()}.aggregate3Value`, `${MULTICALL3_ADDRESS.toLowerCase()}.aggregate3Value`]);
        expect(simulate().mock.invocationCallOrder.at(-1)).toBeLessThan(w.write.mock.invocationCallOrder[0]);
    });

    /** The bundle sent carries the whole fee, and the designer's share of it goes to the DAO. */
    function expectDesignerShareSentToDao() {
        const { config, calls } = sentBundle();
        expect(config.value).toBe(FEE);
        expect(sharesOf(calls)).toEqual([
            [DAO, (FEE * 60n) / 100n],
            [DAO, (FEE * 30n) / 100n],
            [FOUNDER.toLowerCase(), FEE - (FEE * 60n) / 100n - (FEE * 30n) / 100n],
        ]);
    }

    it("the fee is the same without a designer: an order naming no design, or one nobody registered, sends that share to the DAO", async () => {
        for (const [agreement, designer] of [[null, DESIGNER], [AGREEMENT, null]] as const) {
            w.write.mockClear();
            w.designer = designer;
            await commitWith(agreement);
            expectDesignerShareSentToDao();
        }
    });

    it("a designer who withdrew the process design's deposit is not paid: that share goes to the DAO, and the fee is the same", async () => {
        w.withdrawn = true;
        await commitWith(AGREEMENT);
        expectDesignerShareSentToDao();
    });

    it("a designer whose address refuses ETH has its share sent to the DAO; the fee is the same", async () => {
        w.refusing.add(DESIGNER);
        await commitWith(AGREEMENT);
        expectDesignerShareSentToDao();
    });

    it("a DAO that refuses ETH stops the send", async () => {
        w.refusing.add(DAO);
        await expect(commitWith(AGREEMENT)).rejects.toThrow(/DAO's address .* refused its share/);
        expect(w.write).not.toHaveBeenCalled();
    });

    it("a deployment that names no DAO treasury sends nothing", async () => {
        delete process.env.NEXT_PUBLIC_DAO_TREASURY;
        await expect(commitWith(AGREEMENT)).rejects.toThrow(/names no DAO treasury/);
        expect(w.write).not.toHaveBeenCalled();
    });

    it("a DAO treasury with no code on the chain sends nothing", async () => {
        (w.client.getCode as ReturnType<typeof vi.fn>).mockImplementation(async ({ address }: { address: string }) => (address.toLowerCase() === DAO ? "0x" : "0x6001"));
        await expect(commitWith(AGREEMENT)).rejects.toThrow(/holds no code/);
        expect(w.write).not.toHaveBeenCalled();
    });

    it("a commit that would revert is reported by FigaroCore's error name, and nothing is sent", async () => {
        simulate().mockImplementationOnce(async () => { throw revertOf(CORE_ABI, "DeadlineExpired"); });
        await expect(commitWith(AGREEMENT)).rejects.toThrow("The deadline in the signed commitment has passed, so it can no longer be submitted.");
        expect(w.write).not.toHaveBeenCalled();
    });
});

describe("useSwapAndCommitActions — the order fee and the coordinator's swapAndCommit in one Multicall3 transaction", () => {
    it("carries the coordinator's swapAndCommit as the last call, after the same shares", async () => {
        const h = renderHook(() => useSwapAndCommitActions()).result.current;
        await expect(h.swapAndCommit(WRITE_SITE_COMMITMENT, "0x01", "0x02", AGREEMENT)).resolves.toBe(TX);
        const { config, calls } = sentBundle();
        expect(config.value).toBe(FEE);
        expect(sharesOf(calls).reduce((sum, [, value]) => sum + value, 0n)).toBe(FEE);
        const committing = calls.at(-1)!;
        expect(committing.target.toLowerCase()).toBe(SWAP_COORDINATOR);
        const decoded = decodeFunctionData({ abi: WITNESS_SWAP_AND_COMMIT_COORDINATOR_ABI as Abi, data: committing.callData });
        expect(decoded.functionName).toBe("swapAndCommit");
        expect(decoded.args).toEqual([WRITE_SITE_COMMITMENT, "0x01", "0x02", DISABLED_SWAP_FUNDING_LEG, DISABLED_SWAP_FUNDING_LEG]);
    });

    it("a swap that would revert is reported by the coordinator's error name, and nothing is sent", async () => {
        simulate().mockImplementationOnce(async () => { throw revertOf(WITNESS_SWAP_AND_COMMIT_COORDINATOR_ABI, "OutputBelowBond", [1n, 2n]); });
        const h = renderHook(() => useSwapAndCommitActions()).result.current;
        await expect(h.swapAndCommit(WRITE_SITE_COMMITMENT, "0x01", "0x02", AGREEMENT)).rejects.toThrow("The swap produced less of the process token than the bond needs.");
        expect(w.write).not.toHaveBeenCalled();
    });
});

describe("quoteOrderFee — the confirmation shows the fee the send charges", () => {
    const quote = (commitment: Commitment, agreement: Agreement | null) =>
        quoteOrderFee(w.client as unknown as FeeRecipientsClient & { getBlock: () => Promise<{ baseFeePerGas: bigint }> }, 31337, commitment, agreement);
    const byRole = (shares: readonly { role: string; to: string; value: bigint }[]) =>
        Object.fromEntries(shares.map((x) => [x.role, { to: x.to.toLowerCase(), value: x.value }]));

    it("quotes at the latest base fee the fee and the shares the bundle then carries", async () => {
        const q = await quote(WRITE_SITE_COMMITMENT, AGREEMENT);
        expect(q.feeWei).toBe(FEE);
        await commitWith(AGREEMENT);
        const { config, calls } = sentBundle();
        expect(config.value).toBe(q.feeWei);
        expect(q.shares.map((x) => [x.to.toLowerCase(), x.value])).toEqual(sharesOf(calls));
        expect(q.checks.map((c) => c.role)).toEqual(["designer", "dao", "founder"]);
    });

    it("an order of an open process quotes the fee of its kind", async () => {
        const q = await quote({ ...WRITE_SITE_COMMITMENT, processId: `0x${"01".repeat(32)}` }, AGREEMENT);
        expect(q.feeWei).toBe(orderFee(false, BASE_FEE));
    });

    it("the share of a designer the order lacks is quoted as paid to the DAO, at its own value, with the reason shown; the fee is the same", async () => {
        w.withdrawn = true;
        const q = await quote(WRITE_SITE_COMMITMENT, AGREEMENT);
        expect(q.feeWei).toBe(FEE);
        expect(byRole(q.shares)).toEqual({
            designer: { to: DAO, value: (FEE * 60n) / 100n },
            dao: { to: DAO, value: (FEE * 30n) / 100n },
            founder: { to: FOUNDER.toLowerCase(), value: FEE - (FEE * 60n) / 100n - (FEE * 30n) / 100n },
        });
        expect(q.shares.reduce((sum, x) => sum + x.value, 0n)).toBe(FEE);
        expect(q.checks[0]).toMatchObject({ role: "designer", address: null });
        expect(q.checks[0].how).toMatch(/withdrew .* deposit/);
    });

    it("with no list of keys configured, an order that names a design is not told it names none: the reason shown is the missing list, and the fee is the same", async () => {
        const unset = vi.spyOn(await import("@/lib/registries/contracts"), "getKeyRegistry").mockReturnValue(null);
        try {
            const named = await quote(WRITE_SITE_COMMITMENT, AGREEMENT);
            expect(named.feeWei).toBe(FEE);
            expect(named.checks[0]).toMatchObject({ role: "designer", address: null });
            expect(named.checks[0].how).toBe("this deployment names no list of keys, so the designer of this order's process design could not be read, and this share goes to the DAO");
            expect(byRole(named.shares).designer).toEqual({ to: DAO, value: (FEE * 60n) / 100n });
            // An order that names no design keeps its own reason.
            expect((await quote(WRITE_SITE_COMMITMENT, null)).checks[0].how).toBe("the order names no process design, so this share goes to the DAO");
        } finally {
            unset.mockRestore();
        }
    });
});
