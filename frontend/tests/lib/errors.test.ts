/**
 * The message a person reads when a write fails, and the error name a caller
 * decides by. Every revert here is built the way viem raises it from
 * `simulateContract` or `writeContract`: the revert data encoded from the
 * contract's own ABI (`revertOf`), decoded by viem, and wrapped in the
 * execution error viem throws to the caller.
 */
import { describe, expect, it } from "vitest";
import {
    BaseError,
    ContractFunctionExecutionError,
    UserRejectedRequestError,
    type Abi,
} from "viem";
import { CORE_ABI } from "@figaro-protocol/sdk";

import {
    FIGARO_ERROR_MESSAGES,
    extractErrorMessage,
    revertErrorName,
    translateContractRevert,
} from "@/lib/shared/errors";
import { revertOf } from "../support/contractRevert";

/** A revert as a write's caller receives it: the decoded revert inside viem's execution error. */
function thrownRevert(errorName: string, args: readonly unknown[] = [], functionName = "resolveProcess"): ContractFunctionExecutionError {
    return new ContractFunctionExecutionError(revertOf(CORE_ABI, errorName, args, functionName), {
        abi: CORE_ABI as unknown as Abi,
        args: [],
        functionName,
    });
}

const CORE_ERRORS = (CORE_ABI as readonly { type: string; name?: string; inputs?: readonly unknown[] }[])
    .filter((item) => item.type === "error")
    .map((item) => [item.name as string, item.inputs?.length ?? 0] as const);

/** Arguments of the right count and type for an error of the Core's ABI. */
function argsFor(errorName: string): unknown[] {
    const item = (CORE_ABI as readonly { type: string; name?: string; inputs?: readonly { type: string }[] }[])
        .find((entry) => entry.type === "error" && entry.name === errorName)!;
    return (item.inputs ?? []).map((input) =>
        input.type === "address" ? "0x00000000000000000000000000000000000000a1"
            : input.type === "bytes32" ? `0x${"ab".repeat(32)}`
                : input.type === "string" ? "x"
                    : 3n);
}

describe("extractErrorMessage", () => {
    describe("a contract's revert, decoded from its ABI", () => {
        it("the Core's ProcessAlreadyResolved reads as the sentence that says why", () => {
            expect(extractErrorMessage(thrownRevert("ProcessAlreadyResolved"), "fallback")).toBe(
                "This process is already resolved, so it takes no further order.",
            );
        });

        it("a revert with arguments reads as its sentence, never as the raw revert data", () => {
            const message = extractErrorMessage(thrownRevert("RunningTotalMismatch", [10n, 7n], "commit"), "fallback");
            expect(message).toBe(FIGARO_ERROR_MESSAGES.RunningTotalMismatch);
            expect(message).not.toMatch(/0x|RunningTotalMismatch|reverted/);
        });

        it.each(CORE_ERRORS)("the Core's %s, decoded, reads as a sentence and not as its name", (errorName) => {
            const message = extractErrorMessage(thrownRevert(errorName, argsFor(errorName)), "fallback");
            expect(message).not.toBe(errorName);
            expect(message).not.toBe("fallback");
            expect(message).toMatch(/^[A-Z].*\.$/);
        });

        it("an error no table holds reads as its decoded name", () => {
            const other = [{ type: "error", name: "SomeOtherContractError", inputs: [] }] as const;
            const thrown = new ContractFunctionExecutionError(revertOf(other, "SomeOtherContractError"), {
                abi: other as unknown as Abi,
                args: [],
                functionName: "f",
            });
            expect(extractErrorMessage(thrown, "fallback")).toBe("SomeOtherContractError");
        });

        it("cuts the sentence at maxLength", () => {
            const full = FIGARO_ERROR_MESSAGES.ProcessAlreadyResolved;
            expect(extractErrorMessage(thrownRevert("ProcessAlreadyResolved"), "fallback", { maxLength: 12 })).toBe(full.slice(0, 12));
        });
    });

    describe("a wallet's refusal", () => {
        it("viem's UserRejectedRequestError reads as a rejection", () => {
            const err = new UserRejectedRequestError(new Error("User denied transaction signature."));
            expect(extractErrorMessage(err, "fallback")).toBe("Transaction was rejected");
        });
    });

    describe("generic viem and plain errors", () => {
        it("falls back to BaseError.shortMessage", () => {
            const err = new BaseError("out of gas");
            expect(extractErrorMessage(err, "fallback")).toBe("out of gas");
        });

        it("prefers shortMessage on a plain object", () => {
            expect(extractErrorMessage({ shortMessage: "short", message: "long" }, "fallback")).toBe("short");
        });

        it("reads Error.message, and the fallback for anything that carries none", () => {
            expect(extractErrorMessage(new Error("boom"), "fallback")).toBe("boom");
            expect(extractErrorMessage(new Error("   "), "fallback")).toBe("fallback");
            expect(extractErrorMessage(undefined, "fallback")).toBe("fallback");
            expect(extractErrorMessage("a string", "fallback")).toBe("fallback");
        });

        it("truncates messages when maxLength is provided", () => {
            expect(extractErrorMessage({ message: "abcdefghij" }, "fallback", { maxLength: 5 })).toBe("abcde");
        });
    });
});

describe("translateContractRevert and revertErrorName", () => {
    it("the translated error reads as the table's sentence and still names the revert it came from", () => {
        const thrown = thrownRevert("OrderNotCommitted", [`0x${"ab".repeat(32)}`]);
        const translated = translateContractRevert(thrown, (name) => (name ? FIGARO_ERROR_MESSAGES[name] ?? null : null));
        expect(translated.message).toBe(FIGARO_ERROR_MESSAGES.OrderNotCommitted);
        // A caller that decides by the revert (a deferred count) reads the name, never the text.
        expect(revertErrorName(translated)).toBe("OrderNotCommitted");
    });

    it("hands the decoded arguments to the table", () => {
        let seen: readonly unknown[] | undefined;
        translateContractRevert(thrownRevert("IncompleteOrderList", [3n, 2n]), (_name, args) => {
            seen = args;
            return "x";
        });
        expect(seen).toEqual([3n, 2n]);
    });

    it("a table with nothing to say leaves the original error, with no name made up", () => {
        const rejected = new UserRejectedRequestError(new Error("User denied transaction signature."));
        const out = translateContractRevert(rejected, () => null);
        expect(out).toBe(rejected);
        expect(revertErrorName(out)).toBeUndefined();
    });

    it("anything that is not a decoded revert has no name", () => {
        expect(revertErrorName(new Error("fetch failed"))).toBeUndefined();
        expect(revertErrorName(undefined)).toBeUndefined();
        expect(revertErrorName({ cause: { cause: "x" } })).toBeUndefined();
    });
});
