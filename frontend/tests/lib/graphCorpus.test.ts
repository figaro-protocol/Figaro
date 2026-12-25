/**
 * The corpus reads each designer's utility-token pin off the loaded process designs
 * from the spec each composed key names: two specs of one name are two keys,
 * and a process design composed under the spec whose `currency` is a design fill
 * carries a pin, while one composed under the spec that leaves it plain
 * content carries none.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { corpusInputsLoaded } from "@/lib/data/graphCorpus";
import { readUtilityTokenPins } from "@figaro-protocol/sdk";
import {
    _resetClauseSpecCache_TESTING_ONLY,
    specSource,
} from "@/lib/shared/clauseSpecSource";
import { pinSpec, authoredSpec } from "./primeClauseSpecs";
import { loadPinnedSpecs } from "../support/pinnedSpec";

const TOKEN = "0x2222222222222222222222222222222222222222" as const;
const canonical = authoredSpec("figaro-utility-token");
// v1 declares `currency` as plain content (no design fill), so it is never a
// pin; v2 declares it as the designer fill, so it is one.
const V1 = pinSpec({ ...canonical, version: 1, block: { ...canonical.block, design: { ...canonical.block.design, fills: [] } } });
const V2 = pinSpec({ ...canonical, version: 2 });

/** The composed clause sets of a design that composes `clauseKey` with the token. */
const clauseSets = (clauseKey: string) => [{ [clauseKey]: { currency: TOKEN } }];

describe("readUtilityTokenPins — the pin read from the composed key's spec", () => {
    beforeAll(async () => {
        _resetClauseSpecCache_TESTING_ONLY();
        await loadPinnedSpecs(V1, V2);
    });
    afterAll(() => _resetClauseSpecCache_TESTING_ONLY());

    it("yields the pin when the process design composes the key of the spec that fills currency", () => {
        expect(readUtilityTokenPins(clauseSets(V2.clauseKey), specSource())).toEqual([TOKEN]);
    });

    it("yields none when the process design composes the key of the spec that leaves currency plain", () => {
        expect(readUtilityTokenPins(clauseSets(V1.clauseKey), specSource())).toEqual([]);
    });
});

describe("corpusInputsLoaded — the read waits for both off-chain inputs to finish loading", () => {
    const loaded = { state: "loaded" as const };
    const loading = { state: "loading" as const };
    const error = { state: "error" as const };

    it("is not loaded while the clause-spec load pass is still running", () => {
        expect(corpusInputsLoaded([loaded], false, false)).toBe(false);
    });

    it("is not loaded while the process registry read is in flight", () => {
        expect(corpusInputsLoaded(null, false, true)).toBe(false);
    });

    it("is not loaded while any process design's process design or agreements are still hydrating", () => {
        expect(corpusInputsLoaded([loaded, loading], false, true)).toBe(false);
    });

    it("is loaded once every process design is loaded or in error, and on an empty registry", () => {
        expect(corpusInputsLoaded([loaded, error], false, true)).toBe(true);
        expect(corpusInputsLoaded([], false, true)).toBe(true);
    });

    it("an absent process-design-registry read counts as loaded — attribution is absent, the corpus still reads", () => {
        expect(corpusInputsLoaded(null, true, true)).toBe(true);
    });
});
