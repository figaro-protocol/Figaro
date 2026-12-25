/**
 * FilePick — the one file picker. It hands the chosen file on and empties
 * itself, so the same file can be chosen again after a pick that failed.
 */
import React from "react";
import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { FilePick } from "@/components/ui/FilePick";

describe("FilePick", () => {
    it("hands the chosen file on and is empty afterwards; the same file chosen again is handed on again", async () => {
        const onPick = vi.fn();
        render(<FilePick onPick={onPick} testId="pick" accept=".txt" className="hidden" />);
        const input = screen.getByTestId("pick") as HTMLInputElement;
        expect(input.type).toBe("file");
        expect(input.accept).toBe(".txt");
        expect(input.className).toBe("hidden");
        const file = new File(["a"], "a.txt", { type: "text/plain" });
        await userEvent.upload(input, file);
        expect(onPick).toHaveBeenLastCalledWith(file);
        expect(input.files).toHaveLength(0);
        await userEvent.upload(input, file);
        expect(onPick).toHaveBeenCalledTimes(2);
    });

    it("a disabled picker takes no file", async () => {
        const onPick = vi.fn();
        render(<FilePick onPick={onPick} testId="pick" disabled />);
        await userEvent.upload(screen.getByTestId("pick"), new File(["a"], "a.txt"));
        expect(onPick).not.toHaveBeenCalled();
    });
});
