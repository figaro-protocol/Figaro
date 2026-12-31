/**
 * A clipboard write the browser refuses (permission denied, document not
 * focused, no Clipboard API) is handled: no unhandled rejection, and the
 * surface never claims "Copied" for a copy that did not happen.
 */
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import GlobalError from "@/app/global-error";
import { copyToClipboard } from "@/lib/shared/clipboard";
import { clipboard } from "../support/browserState";
import { flushReads } from "../support/readStates";

const unhandled: unknown[] = [];
const onUnhandled = (reason: unknown) => { unhandled.push(reason); };

describe("a refused clipboard write", () => {
    beforeEach(() => {
        unhandled.length = 0;
        process.on("unhandledRejection", onUnhandled);
    });
    afterEach(() => {
        process.off("unhandledRejection", onUnhandled);
        clipboard(null);
    });

    it("copyToClipboard resolves true on a write and false on a refusal or a missing API", async () => {
        const writeText = vi.fn().mockResolvedValue(undefined);
        clipboard(writeText);
        await expect(copyToClipboard("a")).resolves.toBe(true);
        expect(writeText).toHaveBeenCalledWith("a");

        clipboard(() => Promise.reject(new DOMException("Document is not focused.", "NotAllowedError")));
        await expect(copyToClipboard("b")).resolves.toBe(false);

        clipboard(null);
        await expect(copyToClipboard("c")).resolves.toBe(false);
    });

    it("the global error page shows Copied after a write that succeeded, and copies the error's text", async () => {
        const writeText = vi.fn().mockResolvedValue(undefined);
        clipboard(writeText);
        render(<GlobalError error={new Error("boom")} reset={() => {}} />);
        await act(async () => {
            fireEvent.click(screen.getByText("Copy Error Details"));
            await flushReads(20);
        });
        expect(writeText).toHaveBeenCalledTimes(1);
        expect(writeText.mock.calls[0][0]).toMatch(/^Error: boom/);
        expect(screen.getByText("Copied")).toBeInTheDocument();
        expect(screen.queryByText("Copy Error Details")).toBeNull();
    });

    it("the global error page handles the rejection and never shows Copied", async () => {
        clipboard(() => Promise.reject(new DOMException("Document is not focused.", "NotAllowedError")));
        render(<GlobalError error={new Error("boom")} reset={() => {}} />);
        await act(async () => {
            fireEvent.click(screen.getByText("Copy Error Details"));
            await flushReads(20);
        });
        expect(unhandled).toEqual([]);
        expect(screen.queryByText("Copied")).toBeNull();
    });
});
