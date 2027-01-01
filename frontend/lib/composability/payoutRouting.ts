/**
 * payoutRouting — the fiscal limb of post-resolution composition: one
 * payment in, many earmarked recipients out, one transaction.
 *
 * The resolved seller splits its OWN receipts onward through a
 * payout-routing contract it names itself, kept in its browser
 * (`payoutRoutingSetting.ts`); the app supplies none. Wallet-side and
 * post-resolution by design: FigaroCore has already paid out, so this is a
 * wallet spending its own balance — no batch-path work, no process state, no
 * new contract.
 *
 * The interfaces a split may take form an open set. Each is a reader,
 * registered by a role name (`registerPayoutSplitReader`). A reader says
 * whether the contract at an address answers its interface, from what the
 * chain returns for that address (its runtime code, or a call to it), and
 * builds the split call. `findPayoutSplitReader` reads the contract's code
 * once and says what it found: the first registered reader that answers, no
 * code at the address, or code no reader answers. Without a reader no split
 * is offered. No list of addresses is kept, and nothing branches on a
 * contract's name.
 *
 * One reader is registered here, `recipient-and-amount-arrays`: a contract
 * whose code dispatches `disperseToken(address,address[],uint256[])`, the
 * token, then the recipients and the amounts as two arrays of one length.
 * A contract behind a proxy keeps that selector out of its own code, so this
 * reader does not answer it. Every reader's split pulls the legs' total from
 * the wallet through an allowance to the contract, which the caller grants
 * first.
 *
 * This module is the PURE half: the readers, the leg vocabulary and its
 * validation. The broadcast lives in `usePayoutRoutingActions`; the surface
 * in `components/runtime/PayoutRoutingPanel.tsx`.
 */
import { toFunctionSelector, type Abi, type Hex } from "viem";
import { codePushes } from "@figaro-protocol/sdk";
import { isValidAddress, isEmptyHex } from "@/lib/shared/evm";

/** What a reader is handed to decide whether a contract answers its
 *  interface: the address, the runtime code the chain returned for it, and a
 *  view call to it. */
export interface PayoutSplitContext {
    address: `0x${string}`;
    code: Hex;
    readContract: (args: { address: `0x${string}`; abi: Abi; functionName: string; args?: readonly unknown[] }) => Promise<unknown>;
}

/** The split itself, without the address it goes to or the account that
 *  sends it. */
export interface PayoutSplitCall {
    abi: Abi;
    functionName: string;
    args: readonly unknown[];
}

/** One interface a payout-routing contract may take. */
export interface PayoutSplitReader {
    /** Whether the contract answers this interface. A read that fails is no
     *  answer. */
    answers: (ctx: PayoutSplitContext) => boolean | Promise<boolean>;
    /** The split of `legs` of `token` through a contract that answers. */
    splitCall: (token: `0x${string}`, legs: readonly PayoutLeg[]) => PayoutSplitCall;
}

/** The interface of a split by two arrays: the token, the recipients, the
 *  amounts. A composed third-party ABI — not a FigaroCore ABI, so it lives
 *  with the composition, not `lib/core`. */
const SPLIT_BY_ARRAYS_ABI = [
    {
        type: "function",
        name: "disperseToken",
        stateMutability: "nonpayable",
        inputs: [
            { name: "token", type: "address" },
            { name: "recipients", type: "address[]" },
            { name: "values", type: "uint256[]" },
        ],
        outputs: [],
    },
] as const satisfies Abi;

const SPLIT_BY_ARRAYS_SELECTOR = toFunctionSelector(SPLIT_BY_ARRAYS_ABI[0]);

const READERS = new Map<string, PayoutSplitReader>([
    ["recipient-and-amount-arrays", {
        answers: ({ code }) => codePushes(code, SPLIT_BY_ARRAYS_SELECTOR),
        splitCall: (token, legs) => ({
            abi: SPLIT_BY_ARRAYS_ABI,
            functionName: "disperseToken",
            args: [token, legs.map((l) => l.recipient), legs.map((l) => l.amount)],
        }),
    }],
]);

/** Register (or replace) the reader of one split interface under `role`.
 *  @public the extension point: a builder registers the interface of another
 *  splitter; `tests/components/PayoutRoutingPanelOpenSet.test.tsx` holds it. */
export function registerPayoutSplitReader(role: string, reader: PayoutSplitReader): void {
    READERS.set(role, reader);
}

/** What one read of a contract's code found: the reader that answers it, with
 *  its role; no code at the address; or code no registered reader answers. */
export type PayoutSplitLookup =
    | { found: "reader"; role: string; reader: PayoutSplitReader }
    | { found: "no-code" }
    | { found: "no-reader" };

/** The reader that answers for the contract at `address`, or why there is
 *  none. The readers are asked in the order they were registered, and the
 *  first that answers is used. */
export async function findPayoutSplitReader(
    client: { getCode: (args: { address: `0x${string}` }) => Promise<Hex | undefined>; readContract: PayoutSplitContext["readContract"] },
    address: `0x${string}`,
): Promise<PayoutSplitLookup> {
    const code = await client.getCode({ address });
    if (isEmptyHex(code)) return { found: "no-code" };
    for (const [role, reader] of READERS) {
        let answered = false;
        try {
            answered = await reader.answers({ address, code, readContract: client.readContract });
        } catch {
            answered = false;
        }
        if (answered) return { found: "reader", role, reader };
    }
    return { found: "no-reader" };
}

/** One earmarked routing leg — a recipient and its share, in the resolved
 *  order's own token units (wei-scale bigint). */
export interface PayoutLeg {
    recipient: `0x${string}`;
    amount: bigint;
}

/** Sum of the legs — what the payout-routing contract pulls (and the approve target). */
export function payoutTotal(legs: readonly PayoutLeg[]): bigint {
    return legs.reduce((sum, leg) => sum + leg.amount, 0n);
}

/** Display-level leg validation — the wallet and the token contract stay the
 *  enforcement (an over-balance batch reverts atomically on-chain). Returns
 *  the first human-readable problem, or null when the legs are routable. */
export function validatePayoutLegs(legs: readonly PayoutLeg[]): string | null {
    if (legs.length === 0) return "Add at least one recipient.";
    for (const leg of legs) {
        if (!isValidAddress(leg.recipient)) return `Not a valid address: ${leg.recipient || "(empty)"}`;
        if (leg.amount <= 0n) return "Every leg needs an amount above zero.";
    }
    return null;
}
