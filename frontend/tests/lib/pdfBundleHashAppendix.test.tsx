/**
 * The audit bundle PDF's hash appendix page tells each attestation's
 * contentRef as what the chain holds: keccak256(content), the hash alone,
 * the content held off chain by the parties — never content sitting in the
 * transaction calldata, which the coordinator never receives.
 *
 * `@react-pdf/renderer`'s primitives are rendered as DOM elements so the
 * page's text can be read.
 */
import React from "react";
import { describe, expect, it, vi } from "vitest";
import { render } from "@testing-library/react";
import { computeCheckoutHash, type Agreement } from "@figaro-protocol/sdk";

vi.mock("@react-pdf/renderer", () => {
    const passthrough = ({ children }: { children?: React.ReactNode }) => React.createElement("div", null, children);
    return { Document: passthrough, Page: passthrough, View: passthrough, Text: passthrough, StyleSheet: { create: <T,>(s: T) => s } };
});

import { AuditBundlePdf } from "@/lib/data/audit/pdfBundle";
import { buildAuditBundle } from "@/lib/data/audit/auditBundle";
import { madeUpOrder } from "../support/madeUpOrder";
import { BUYER, SELLER } from "../support/parties";

const AGREEMENT: Agreement = { version: "a1", buyer: BUYER, seller: SELLER, clauses: [{ clause: `0x${"0a".repeat(32)}`, data: { note: "a" } }] };
const ORDER = madeUpOrder({ buyer: BUYER, seller: SELLER, commitDeadline: 0n, checkoutHash: computeCheckoutHash(AGREEMENT) });

describe("AuditBundlePdf — the hash appendix page", () => {
    it("says the chain holds only the contentRef hash and the parties hold the content, never calldata", () => {
        const { container } = render(
            <AuditBundlePdf data={{
                processId: ORDER.processId, buyer: BUYER, missing: [], generatedAt: new Date(0),
                perOrderBundles: [buildAuditBundle(ORDER, AGREEMENT, [])], documents: [],
            }} />,
        );
        const text = container.textContent ?? "";
        expect(text).toContain(
            "Each attestation contentRef = keccak256(content); the chain holds only this hash, and the content is held off chain by the parties.",
        );
        expect(text).not.toMatch(/calldata/i);
    });

    it("prints every hash whole, so that one copied from the page can be looked up on the audit page", () => {
        const bundle = buildAuditBundle(ORDER, AGREEMENT, []);
        const { container } = render(
            <AuditBundlePdf data={{
                processId: ORDER.processId, buyer: BUYER, missing: [], generatedAt: new Date(0),
                perOrderBundles: [bundle], documents: [],
            }} />,
        );
        const printed = Array.from(container.querySelectorAll("div"), (node) => node.textContent);
        expect(bundle.hashAppendix.anchors.length).toBeGreaterThan(3);
        for (const anchor of bundle.hashAppendix.anchors) expect(printed).toContain(anchor.hash);
    });

    // A line of the page holds no more than about a hundred characters, and a
    // word is never hyphenated, so a longer word would run past the margin.
    it("writes the orders a topology leaf follows as words a line can hold", () => {
        const follows: `0x${string}`[] = [`0x${"1b".repeat(32)}`, `0x${"2c".repeat(32)}`];
        const { anchors } = buildAuditBundle(ORDER, { ...AGREEMENT, follows }, []).hashAppendix;
        const words = anchors.flatMap((anchor) => anchor.sourceLocation.split(" "));
        expect(words.filter((word) => word.length > 100)).toEqual([]);
        expect(words.join(" ")).toContain(follows[1]);
    });

    it("draws the page \"What this evidence file does not contain\" with each missing part and its reason", () => {
        const { container } = render(
            <AuditBundlePdf data={{
                processId: ORDER.processId, buyer: BUYER, generatedAt: new Date(0),
                missing: [{ part: "Process timeline", reason: "the read of the chain's events failed" }],
                perOrderBundles: [buildAuditBundle(ORDER, AGREEMENT, [])], documents: [],
            }} />,
        );
        const text = container.textContent ?? "";
        expect(text).toContain("What this evidence file does not contain");
        expect(text).toContain("Process timeline");
        expect(text).toContain("the read of the chain's events failed");
    });
});
