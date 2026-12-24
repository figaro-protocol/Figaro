/**
 * faqSection: a FAQ section's heading comes from the list its jump index is
 * built from, so the index and the section cannot state two titles, and an id
 * the list does not hold fails the build.
 */
import { describe, expect, it } from "vitest";
import { faqSection } from "@/components/marketing/FaqJumpIndex";

const QUESTIONS = [
    { id: "tokens", title: "Who holds the tokens?" },
    { id: "keys", title: "What if I lose my key?" },
];

describe("faqSection", () => {
    it("gives the section the title and the anchor of the question with that id", () => {
        expect(faqSection(QUESTIONS, "keys")).toEqual({ title: "What if I lose my key?", sectionId: "keys" });
    });

    it("throws for an id the list does not hold", () => {
        expect(() => faqSection(QUESTIONS, "refund")).toThrow('No FAQ question has the id "refund".');
    });
});
