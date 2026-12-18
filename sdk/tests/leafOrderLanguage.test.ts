/**
 * The order of a tree's leaves does not depend on the language the machine is
 * set to. Danish sorts "aa" after "z", so a language-aware sort of hex gives
 * two parties two different roots for one agreement. Each test starts a
 * process whose language is set for real and checks what the SDK computes in it
 * against `independentMerkle.ts`.
 */

import { describe, it, expect } from "vitest";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { computeClauseLeaf, sortLeaves } from "../src/agreement.js";
import { LANGUAGE_SAMPLE, SAMPLE_LEAVES } from "./leafOrderSample.js";
import { rootOf } from "./independentMerkle.js";

const SAMPLE = fileURLToPath(new URL("./leafOrderSample.ts", import.meta.url));
const VITE_NODE = createRequire(import.meta.url).resolve("vite-node/cli");

interface SampleOutput {
    language: string;
    aaSortsLast: boolean;
    sorted: string[];
    checkoutHash: string;
}

function runUnder(locale: string): SampleOutput {
    const out = execFileSync(process.execPath, [VITE_NODE, SAMPLE, "print"], {
        encoding: "utf8",
        env: { ...process.env, LC_ALL: locale, LANG: locale },
    });
    return JSON.parse(out) as SampleOutput;
}

describe("the order of a tree's leaves", () => {
    it.each([
        ["da_DK.UTF-8", "da-DK", true],
        ["nb_NO.UTF-8", "nb-NO", true],
        ["en_US.UTF-8", "en-US", false],
    ])("is by value on a machine set to %s", (locale, language, aaSortsLast) => {
        const got = runUnder(locale);
        // The process really has that language, and its own sort really differs.
        expect(got.language).toBe(language);
        expect(got.aaSortsLast).toBe(aaSortsLast);

        expect(got.sorted).toEqual(SAMPLE_LEAVES);
        expect(got.checkoutHash).toBe(rootOf(LANGUAGE_SAMPLE.clauses.map(computeClauseLeaf)));
    }, 60_000);

    it("keeps equal leaves, and reads a letter's case as no difference", () => {
        const low = `0x${"aa".repeat(32)}` as const;
        const high = `0x${"AB".repeat(32)}` as const;
        expect(sortLeaves([high, low, low])).toEqual([low, low, high]);
    });
});
