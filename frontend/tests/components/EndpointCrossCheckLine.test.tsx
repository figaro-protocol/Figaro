/**
 * The explorer's line on a second endpoint the visitor names.
 *
 * Proves: a comparison whose two endpoints disagree is a "diverge" line that
 * names both hosts and the block range, names neither as right, and counts the
 * logs in dispute; an agreement says so; with no second endpoint named the
 * line says nothing was compared and links to /endpoints; with no known
 * range nothing is asked.
 */
import React from "react";
import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { checkEndpointLogAgreement } from "@figaro-protocol/sdk";
import type { ReadScope } from "@figaro-protocol/sdk/derive";
import type { SecondEndpointCheck } from "@/lib/data/useSecondEndpointCheck";

const m = vi.hoisted(() => ({ check: { state: "unnamed" } as SecondEndpointCheck }));
vi.mock("@/lib/data/useSecondEndpointCheck", () => ({ useSecondEndpointCheck: () => m.check }));

import { EndpointCrossCheckLine } from "@/components/data/EndpointCrossCheckLine";

const CORE = "0x1111111111111111111111111111111111111111" as const;
const SCOPE: ReadScope = { chainId: 31337, endpoint: "page.example", fromBlock: 5n, toBlock: 40n, contracts: [CORE] };

/** The SDK's report over two endpoints' logs: the page's three, and the
 *  second's three less those `lacks` names. */
const ALL = ["3:0xab:0", "9:0xab:0", "12:0xcd:1"];
const report = (lacks: string[]) => checkEndpointLogAgreement(
    { fromBlock: 5n, toBlock: 40n },
    [{ endpoint: "page.example", events: ALL }, { endpoint: "second.example", events: ALL.filter((k) => !lacks.includes(k)) }],
    (key) => key,
);

describe("EndpointCrossCheckLine", () => {
    it("two endpoints that disagree: a diverge line naming both hosts and the range, neither as right", () => {
        m.check = { state: "compared", host: "second.example", check: { verdict: "diverge", reports: [{ emitter: CORE, report: report(["9:0xab:0", "12:0xcd:1"]) }] } };
        render(<EndpointCrossCheckLine scope={SCOPE} />);
        const line = screen.getByTestId("endpoint-cross-check");
        expect(line.getAttribute("data-verdict")).toBe("diverge");
        expect(line.textContent).toContain("second.example and page.example returned different logs");
        expect(line.textContent).toContain("blocks 5 to 40");
        expect(line.textContent).toContain("2 logs one of them lacks");
        expect(line.textContent).toContain("cannot tell which is complete");
    });

    it("two endpoints that agree: says so", () => {
        m.check = { state: "compared", host: "second.example", check: { verdict: "agree", reports: [{ emitter: CORE, report: report([]) }] } };
        render(<EndpointCrossCheckLine scope={SCOPE} />);
        const line = screen.getAllByTestId("endpoint-cross-check").at(-1)!;
        expect(line.getAttribute("data-verdict")).toBe("agree");
        expect(line.textContent).toContain("returned the same logs");
    });

    it("no second endpoint named: nothing compared, and the way to name one", () => {
        m.check = { state: "unnamed" };
        render(<EndpointCrossCheckLine scope={SCOPE} />);
        const line = screen.getAllByTestId("endpoint-cross-check").at(-1)!;
        expect(line.textContent).toContain("No second endpoint is named");
        expect(line.querySelector("a")?.getAttribute("href")).toBe("/endpoints");
    });

    it("no known range: no endpoint asked, and no verdict", () => {
        m.check = { state: "no-range" };
        render(<EndpointCrossCheckLine scope={null} />);
        const line = screen.getAllByTestId("endpoint-cross-check").at(-1)!;
        expect(line.getAttribute("data-verdict")).toBe("no-range");
        expect(line.textContent).not.toMatch(/agree|differ/);
    });
});
