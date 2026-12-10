/**
 * usageWritesLines — what the resolve confirm says of the usage writes the
 * buyer's app sends after the resolve: how many, what they count, that the
 * buyer earns nothing by them, and that any wallet may send them later
 * (`UsageCounter.recordUse` asks nothing of its caller). No gas figure: the
 * counter refuses an order not yet resolved, so none exists before the click.
 */
import { describe, expect, it } from "vitest";
import { usageWritesLines } from "@/hooks/useSemanticProcessWorkspace";

describe("usageWritesLines", () => {
    it("says how many, what they count, that the buyer earns nothing by them and that any wallet may send them later", () => {
        const lines = usageWritesLines(3);
        expect(lines[0]).toBe("Your wallet then signs up to 3 more transactions that count each seller of this process as a use of the process design it ran from, so its designer is rewarded.");
        expect(lines[1]).toBe("You earn nothing by sending them, and you may decline them: any wallet may send them later.");
        expect(lines).toHaveLength(2);
    });

    it("names one transaction in the singular", () => {
        expect(usageWritesLines(1)[0]).toMatch(/up to 1 more transaction that count/);
    });

    it("says nothing when no write is planned", () => {
        expect(usageWritesLines(0)).toEqual([]);
    });

    it("carries no gas figure", () => {
        expect(usageWritesLines(2).join(" ")).not.toMatch(/gas|native token/i);
    });
});
