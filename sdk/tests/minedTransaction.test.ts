/** `minedTransaction`: what became of a sent transaction, as the bond approval, the chain of orders and the site's writes read it. */
import { describe, expect, it } from "vitest";
import { minedTransaction } from "../src/index.js";
import type { Hex } from "../src/types.js";

const SENT: Hex = "0x51";
const OTHER: Hex = "0x52";

/** A chain whose receipt has `status`; with `reason`, the wallet put `OTHER` in the place of the transaction sent. */
const chain = (status: string, reason?: string) => ({
    waitForTransactionReceipt: async (args: { hash: Hex; onReplaced?: (r: { reason: string; transaction: { hash: Hex } }) => void }) => {
        if (reason) args.onReplaced?.({ reason, transaction: { hash: OTHER } });
        return { status, blockNumber: 7n };
    },
});

describe("minedTransaction", () => {
    it("the call sent: succeeded or reverted, under its own hash, with its receipt", async () => {
        expect(await minedTransaction(chain("success"), SENT)).toEqual({ outcome: "succeeded", hash: SENT, receipt: { status: "success", blockNumber: 7n } });
        expect(await minedTransaction(chain("reverted"), SENT)).toMatchObject({ outcome: "reverted", hash: SENT });
    });

    it("the same call at another gas price counts as the one sent, under the hash the chain holds", async () => {
        expect(await minedTransaction(chain("success", "repriced"), SENT)).toMatchObject({ outcome: "succeeded", hash: OTHER });
        expect(await minedTransaction(chain("reverted", "repriced"), SENT)).toMatchObject({ outcome: "reverted", hash: OTHER });
    });

    it.each(["cancelled", "replaced"])("a transaction that took its place (%s) is not the one sent, though it succeeded", async (reason) => {
        expect(await minedTransaction(chain("success", reason), SENT)).toEqual({ outcome: "replaced", hash: OTHER, reason });
    });
});
