import fc from "fast-check";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
    safeRegexTest,
    isPortablePattern,
    isRunnablePattern,
    portablePatternMatches,
    portablePatternSize,
    patternWorkExceeded,
    MAX_PATTERN_EXPANSION,
    MAX_PATTERN_WORK,
    MAX_CONTENT_PATTERN_WORK,
} from "../../src/clauses/safeRegex.js";
import { parseClauseSpec, validateContent } from "../../src/clauses/index.js";
import { narrow } from "../../../test/fixtures/narrow.js";
import { jsonFilesIn, messagesOf, parsedSpecWith, readAuthored } from "../specFixtures.js";

/**
 * A clause's `pattern` is untrusted: anyone registers a spec. The SDK matches
 * it with its own automaton, in time linear in the value. A pattern past its
 * size limit does not parse, and a value past the work budget is refused;
 * every other value is run.
 */
/** What `run` answers, given in less than `ms` milliseconds. */
function within<T>(ms: number, run: () => T): T {
    const start = performance.now();
    const answer = run();
    expect(performance.now() - start).toBeLessThan(ms);
    return answer;
}

describe("safeRegexTest — linear-time pattern matching", () => {
    it("matches overlapping alternation in linear time (^(a|a)*$ on 40 a's and !)", () => {
        const pattern = "^(a|a)*$";
        expect(isPortablePattern(pattern)).toBe(true);
        expect(within(250, () => safeRegexTest(pattern, "a".repeat(40) + "!"))).toBe(false);
        expect(safeRegexTest(pattern, "a".repeat(40))).toBe(true);
    });

    it("validates a spec carrying ^(a|a)*$ in linear time, on a long value too", () => {
        const spec = parsedSpecWith([{ name: "s", type: "string", required: true, pattern: "^(a|a)*$" }]);
        const verdict = within(1000, () => validateContent({ s: "a".repeat(100_000) + "!" }, spec));
        expect(narrow(verdict, "ok", false).errors.map((e) => e.message)).toEqual(["string does not match pattern ^(a|a)*$"]);
        expect(verdict.ok).toBe(false);
    });

    it("does not run the pattern of a value over maxLength", () => {
        const spec = parsedSpecWith([{ name: "s", type: "string", required: true, maxLength: 8, pattern: "^(a|a)*$" }]);
        const verdict = validateContent({ s: "a".repeat(40) + "!" }, spec);
        expect(verdict.ok).toBe(false);
        if (verdict.ok) return;
        expect(verdict.errors.map((e) => e.message)).toEqual(["string longer than maxLength 8"]);
    });

    it("still enforces a non-matching pattern", () => {
        expect(safeRegexTest("^[0-9]+$", "12345")).toBe(true);
        expect(safeRegexTest("^[0-9]+$", "12a45")).toBe(false);
    });

    it("refuses every value under a pattern it cannot run (no parsed spec carries one)", () => {
        expect(portablePatternMatches("(unclosed", "anything")).toBeNull();
        expect(isRunnablePattern("(unclosed")).toBe(false);
        expect(isRunnablePattern("^(?=a).*$")).toBe(false);
        expect(isRunnablePattern("^a+$")).toBe(true);
        expect(safeRegexTest("(unclosed", "anything")).toBe(false);
        expect(safeRegexTest("^(?=a).*$", "b")).toBe(false);
        expect(safeRegexTest("^(?=a).*$", "a")).toBe(false);
    });

    it("refuses, with its own reason, a value under a pattern a spec built in code carries outside the core", () => {
        // `parseClauseSpec` refuses such a spec; one built by hand reaches
        // the validator, which counts no value as matching unchecked.
        const spec = {
            clauseId: "x",
            version: 1,
            title: "t",
            description: "d",
            fields: [{ name: "s", type: "string" as const, required: true, pattern: "^(?=a).*$" }],
        };
        const verdict = validateContent({ s: "abc" }, spec);
        expect(verdict.ok).toBe(false);
        expect(narrow(verdict, "ok", false).errors.map((e) => e.message)).toEqual(["pattern ^(?=a).*$ cannot be run"]);
        const parsed = parseClauseSpec(spec);
        expect(parsed.ok).toBe(false);
    });

    it("tests a value longer than 4,096 characters against its pattern", () => {
        expect(safeRegexTest("^y+$", "x".repeat(5000))).toBe(false);
    });

    it("runs a pattern whose quantified group holds a quantifier, and refuses a value it does not match", () => {
        const domain = "^([a-z0-9-]+\\.)+[a-z]{2,}$";
        expect(isPortablePattern(domain)).toBe(true);
        expect(safeRegexTest(domain, "example.com")).toBe(true);
        expect(safeRegexTest(domain, "a.b-c.example.org")).toBe(true);
        expect(safeRegexTest(domain, "example")).toBe(false);
        expect(safeRegexTest(domain, "Example.com")).toBe(false);
        expect(safeRegexTest(domain, "example.c")).toBe(false);

        // Built at run time, as below: a constant regex source of this shape
        // would read as the defect itself.
        const nested = ["(a+)", "+$"].join("");
        within(250, () => {
            expect(safeRegexTest(nested, "a".repeat(46) + "!")).toBe(false);
            expect(safeRegexTest(nested, "b")).toBe(false);
            expect(safeRegexTest(nested, "aaa")).toBe(true);
        });
    });

    it("compiles a pattern of empty branches without blowing up", () => {
        const pattern = `^${"(?:".repeat(2)}${"|".repeat(30)}${"){8}".repeat(2)}a$`;
        expect(isPortablePattern(pattern)).toBe(true);
        within(250, () => {
            expect(portablePatternMatches(pattern, "a")).toBe(true);
            expect(portablePatternMatches(pattern, "b")).toBe(false);
        });
    });
});

describe("the expanded size — the one measure of a pattern", () => {
    it("counts each atom, assertion and `|` one, a group and `*`, `+`, `?` one more, a count its item plus one times the count", () => {
        const cases: [string, number][] = [
            ["a", 1],
            ["\\b", 1],
            ["ab", 2],
            ["a|b", 3],
            ["(a)", 2],
            ["(?:a)", 2],
            ["a*", 2],
            ["a+?", 2],
            ["a?", 2],
            ["(?:a*)*", 4],
            ["a{3}", 6],
            ["a{2,5}", 10],
            ["a{2,}", 6],
            ["a{0}", 0],
            ["(?:a{31}){64}", 4096],
        ];
        for (const [p, size] of cases) expect(portablePatternSize(p), p).toBe(size);
    });

    it("gives the reference patterns small sizes", () => {
        const cases: [string, number][] = [
            ["^([a-z0-9-]+\\.)+[a-z]{2,}$", 13],
            ["^0x[0-9a-fA-F]{40}$", 84],
            ["^0x[0-9a-fA-F]{64}$", 132],
            ["^UN[0-9]{4}$", 12],
            ["^[A-Za-z0-9][A-Za-z0-9 ./-]{0,63}$", 129],
            ["^[A-Za-z][A-Za-z0-9-]{1,15}$", 33],
            ["^[A-Za-z]{2,3}(-[A-Za-z]{2,4})?$", 19],
            ["^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(\\.\\d{1,9})?(Z|[+-]\\d{2}:\\d{2})$", 69],
        ];
        for (const [p, size] of cases) expect(portablePatternSize(p), p).toBe(size);
    });

    it("counts a wide class one, at the size limit and past it", () => {
        // A class of every other printable character, negated: 49 byte
        // ranges, the most a portable class holds.
        const wide = String.raw`[^!#%')+\-/13579;=?ACEGIKMOQSUWY\[\]_acegikmoqsuwy{}]`;
        expect(portablePatternSize(wide)).toBe(1);
        expect(portablePatternSize(`(?:${wide}{0,63}){32}`)).toBe(4096);
        expect(isRunnablePattern(`(?:${wide}{0,63}){32}`)).toBe(true);
        expect(isPortablePattern(`(?:${wide}{0,63}){32}a`)).toBe(false);
    });

    it("refuses a pattern past MAX_PATTERN_EXPANSION, nested quantifiers included", () => {
        expect(MAX_PATTERN_EXPANSION).toBe(4096);
        expect(isPortablePattern("(?:a{31}){64}a")).toBe(false);
        expect(isPortablePattern("(?:a{64}){64}")).toBe(false);
        const deep = (k: number, q: string) => "(?:".repeat(k) + "a" + `)${q}`.repeat(k);
        // Each level of `(?:…)*` counts two, so nesting no longer hides cost.
        expect(portablePatternSize(deep(20, "*"))).toBe(41);
        expect(isPortablePattern(`^(?:(?:${deep(20, "*")}){64}){63}$`)).toBe(false);
        expect(isPortablePattern(`^(?:(?:${deep(20, "*")}){8}){11}$`)).toBe(true);
    });
});

describe("the work budget — a long value is refused, never counted as matching", () => {
    it("runs a value at MAX_PATTERN_WORK and refuses one character more", () => {
        expect(MAX_PATTERN_WORK).toBe(1 << 22);
        // Size 4,096, and it matches every value: only the budget refuses.
        const big = "(?:a{0,31}){64}";
        expect(portablePatternSize(big)).toBe(4096);
        expect(patternWorkExceeded(big, "a".repeat(1024))).toBe(false);
        expect(safeRegexTest(big, "a".repeat(1024))).toBe(true);
        expect(patternWorkExceeded(big, "a".repeat(1025))).toBe(true);
        expect(safeRegexTest(big, "a".repeat(1025))).toBe(false);
        // `^a+$` has size 4: a value of 1,048,576 characters runs.
        expect(safeRegexTest("^a+$", "a".repeat(1 << 20))).toBe(true);
        expect(safeRegexTest("^a+$", "a".repeat((1 << 20) + 1))).toBe(false);
    });

    it("gives the refusal its own reason, and keeps the maxLength reason first", () => {
        const spec = (extra: Record<string, unknown>) =>
            parsedSpecWith([{ name: "s", type: "string", required: true, pattern: "(?:a{31}){64}", ...extra }]);
        const over = validateContent({ s: "a".repeat(1025) }, spec({}));
        expect(over.ok).toBe(false);
        expect(narrow(over, "ok", false).errors.map((e) => e.message)).toEqual(["string too long for pattern (?:a{31}){64}"]);
        const capped = validateContent({ s: "a".repeat(1025) }, spec({ maxLength: 1024 }));
        expect(capped.ok).toBe(false);
        expect(narrow(capped, "ok", false).errors.map((e) => e.message)).toEqual(["string longer than maxLength 1024"]);
    });

    // The costliest patterns found at the size limit, each on the longest
    // value the budget lets it run on.
    it("matches the costliest patterns at the budget's edge in bounded time", () => {
        const patterns = [
            "^(?:(?:(?:(?:a)*)*){64}){9}$",
            "^(?:(?:a*|b*){24}){24}$",
            "^(?:a{0,64}){31}$",
            "^(?:(?:a{0,8}){8}){28}$",
            "^(?:(?:(a)+){28}){28}$",
            String.raw`^(?:[^!#%')+\-/13579;=?ACEGIKMOQSUWY\[\]_acegikmoqsuwy{}]{0,64}){31}$`,
            "^(?:[!#%')+/13579;=?ACEGIKMOQSUWY_acegikmoqsuwy{}]{0,64}){31}$",
            "b",
        ];
        for (const p of patterns) {
            const size = portablePatternSize(p);
            expect(size, p).not.toBeNull();
            // `~` is in no class above but the negated one, whose `a` fails first.
            const value = "a".repeat(Math.floor(MAX_PATTERN_WORK / (size as number)) - 1) + "~";
            within(5000, () => {
                expect(safeRegexTest(p, value), p).toBe(false);
            });
        }
    }, 60_000);
});

describe("the content's total — one content's pattern work is bounded too", () => {
    const listSpec = (pattern: string, extra: Record<string, unknown> = {}) =>
        parsedSpecWith([{ name: "v", type: "array", required: true, items: { type: "string", pattern, ...extra } }]);

    it("admits 1,925 32-byte hashes and refuses 1,926, once, at $", () => {
        expect(MAX_CONTENT_PATTERN_WORK).toBe(1 << 24);
        const spec = listSpec("^0x[0-9a-fA-F]{64}$");
        const hash = `0x${"ab".repeat(32)}`;
        expect(validateContent({ v: Array.from({ length: 1925 }, () => hash) }, spec).ok).toBe(true);
        const over = validateContent({ v: Array.from({ length: 1926 }, () => hash) }, spec);
        expect(messagesOf(over)).toEqual(["$ content too long for its patterns"]);
    });

    it("refuses the many-values shape fast, after the values the total admits", () => {
        const spec = listSpec("^(?:a{0,64}){31}$");
        const over = within(5000, () => validateContent({ v: Array.from({ length: 1000 }, () => "a".repeat(1039) + "!") }, spec));
        expect(messagesOf(over)).toEqual([
            ...Array.from({ length: 4 }, (_, i) => `$.v[${i}] string does not match pattern ^(?:a{0,64}){31}$`),
            "$ content too long for its patterns",
        ]);
    });

    it("adds nothing for a value refused for its maxLength or its own budget", () => {
        const capped = listSpec("^(?:a{0,64}){31}$", { maxLength: 1039 });
        const r = validateContent({ v: Array.from({ length: 20 }, () => "a".repeat(1040)) }, capped);
        expect(messagesOf(r)).toEqual(Array.from({ length: 20 }, (_, i) => `$.v[${i}] string longer than maxLength 1039`));
        const budget = listSpec("^(?:a{0,64}){31}$");
        const r2 = validateContent({ v: Array.from({ length: 20 }, () => "a".repeat(1041)) }, budget);
        expect(messagesOf(r2).every((m) => m.endsWith("string too long for pattern ^(?:a{0,64}){31}$"))).toBe(true);
    });
});

/** Every `pattern` a protocol clause in `clauses/` declares, at any depth. */
function protocolPatterns(): string[] {
    const found = new Set<string>();
    const walk = (v: unknown) => {
        if (Array.isArray(v)) v.forEach(walk);
        else if (v !== null && typeof v === "object") {
            for (const [k, x] of Object.entries(v)) {
                if (k === "pattern" && typeof x === "string") found.add(x);
                else walk(x);
            }
        }
    };
    for (const f of jsonFilesIn("clauses")) walk(readAuthored("clauses", f));
    return [...found];
}

/** Portable patterns that exercise each construct the core admits. */
const CONSTRUCT_PATTERNS = [
    // Built at run time: the overlapping alternation is the case the matcher
    // exists for, and a constant regex source would read as the defect itself.
    ["^(a", "|a)*$"].join(""),
    "^(a|ab)*c$",
    "a|b|",
    "^(?:a|b)c$",
    "^(a|)c$",
    "^()$",
    "()*a",
    "\\bab\\b",
    "a\\B.",
    "^\\d{2,3}\\D?$",
    "[^a-c]+\\w*\\W",
    "\\s\\S{0,2}$",
    "^[-a]+[a-]?$",
    "^[\\d\\-x]{1,}$",
    "a{0}b",
    "a{2,}?b",
    "^a*?b+?c??$",
    "^.{3}$",
    "^a^",
    "$a",
    "^\\.\\*\\+\\?\\(\\)\\|\\[\\]\\{\\}\\^\\$\\-\\/#&~,:;=!@%\"'`$",
    // A character doubled in a class, and a `-` or a range end that sorts
    // below `-`.
    "^[!!]$",
    "^[-&]$",
    "^[ -+]$",
    "^[ -,]$",
    // A quantifier after `~`, and after a space.
    "^~?a$",
    "^[A-Z]+ ?[0-9]+$",
    // A range that starts below `-`, a count under a quantifier, and an
    // optional item under a repetition.
    "^[ -~]{1,40}$",
    "^[^!-,]$",
    "^(?:a{2,})*$",
    "^(?:a?){0,3}$",
    "^(?:a?)*$",
];

describe("portablePatternMatches agrees with JavaScript's RegExp", () => {
    const patterns = [...protocolPatterns(), ...CONSTRUCT_PATTERNS];

    it("reads every protocol clause pattern and each construct as portable", () => {
        expect(protocolPatterns().length).toBeGreaterThan(0);
        for (const p of patterns) expect(isPortablePattern(p), p).toBe(true);
    });

    it("on random short printable-ASCII values", () => {
        const alphabet = [..." -./0123456789:;ABCDNUZ_abcxyz!\"#$%&'()*+,=?@[\\]^`{|}~"];
        const value = fc.oneof(
            fc.string({ unit: fc.constantFrom(...alphabet), maxLength: 12 }),
            fc.string({ unit: fc.constantFrom("a", "b", "c", "!"), maxLength: 12 }),
        );
        fc.assert(
            fc.property(fc.constantFrom(...patterns), value, (pattern, v) => {
                expect(portablePatternMatches(pattern, v), `${pattern} on ${JSON.stringify(v)}`).toBe(new RegExp(pattern).test(v));
            }),
            { numRuns: 20000, seed: 1 },
        );
    });

    it("on values drawn to match each pattern", () => {
        let drawn = 0;
        let compared = 0;
        for (const pattern of patterns) {
            // fast-check's generator reads no empty branch (`a|`, `()`): those
            // patterns are covered by the random values above.
            let matching: fc.Arbitrary<string>;
            try {
                matching = fc.stringMatching(new RegExp(pattern));
            } catch {
                continue;
            }
            drawn++;
            fc.assert(
                fc.property(matching, (v) => {
                    // Outside printable ASCII the two engines are not compared
                    // (the portable engine's alphabet); those draws are counted out.
                    if (![...v].every((c) => c >= " " && c <= "~")) return;
                    compared++;
                    expect(portablePatternMatches(pattern, v), `${pattern} on ${JSON.stringify(v)}`).toBe(new RegExp(pattern).test(v));
                }),
                { numRuns: 200, seed: 2 },
            );
        }
        expect(drawn).toBeGreaterThan(protocolPatterns().length);
        // More than half the draws are compared (4,234 of 4,400 at seed 2): a
        // generator that drifted to values outside
        // printable ASCII would otherwise pass here while comparing nothing.
        expect(compared, `compared ${compared} of ${drawn * 200} draws`).toBeGreaterThan(drawn * 100);
    });
});

describe("a parsed pattern's verdict, on values named for it", () => {
    it.each([
        ["^[ -~]{1,40}$", "Lot 7", true],
        ["^[^!-,]$", "#", false],
        ["^(?:a{2,})*$", "a", false],
        ["^(?:a?){0,3}$", "aa", true],
        ["^(?:a?)*$", "aa", true],
        // A count under a count, and no boundary at a word's edge or beside no text.
        ["^(?:a{0,2}){0,2}$", "aaaa", true],
        ["\\Ba", "a", false],
        ["\\B", "a", false],
    ])("%s on %j is %s", (pattern, value, verdict) => {
        expect(safeRegexTest(pattern, value)).toBe(verdict);
    });
});

describe("a compiled pattern is kept, and not without end", () => {
    /** Each time a pattern of `patterns` was put in a map while `run` ran: the pattern, and the map. */
    const keptDuring = (patterns: readonly string[], run: () => void) => {
        const set = vi.spyOn(Map.prototype, "set");
        try {
            run();
            return set.mock.calls.flatMap(([key], i) =>
                patterns.includes(key as string) ? [{ pattern: key, map: set.mock.contexts[i] as Map<unknown, unknown> }] : []);
        } finally {
            set.mockRestore();
        }
    };

    it("compiles each of two patterns once, matched in turn", () => {
        const patterns = ["^kept-one$", "^kept-two$"];
        const kept = keptDuring(patterns, () => {
            for (let round = 0; round < 3; round++) for (const p of patterns) safeRegexTest(p, "kept-one");
        });
        expect(kept.map((k) => k.pattern)).toEqual(patterns);
    });

    it("does not hold every pattern of a long stream", () => {
        const patterns = Array.from({ length: 2000 }, (_, i) => `^s${i}$`);
        const kept = keptDuring(patterns, () => { for (const p of patterns) safeRegexTest(p, "s"); });
        expect(kept).toHaveLength(patterns.length);
        expect(kept[0]!.map.size).toBeLessThan(patterns.length);
    });
});

describe("isPortablePattern refuses, on its own, what the parser would hand to RegExp", () => {
    it.each([
        "[z-a]",
        "[b-az]",
        "[a",
        "[[a]",
        "a{2 }",
        // Two hyphens in a class: other engines read a set difference.
        "[--]",
        "a)(",
        // A quantifier with nothing to repeat.
        "*",
        "\\b*",
        "(*)",
        "a**",
        "a|*",
        "^*",
        "$*",
    ])("%s", (pattern) => {
        expect(isPortablePattern(pattern)).toBe(false);
    });
});

describe("outside printable ASCII", () => {
    it.each([
        ["a", "aé"],
        ["a", "a\n"],
        ["^a$", "é"],
    ])("safeRegexTest refuses, under %s, the value %j", (pattern, value) => {
        expect(safeRegexTest(pattern, value)).toBe(false);
    });

    // `portablePatternMatches` reads any ASCII character, controls included.
    const ascii = Array.from({ length: 128 }, (_, code) => code);
    const matched = (pattern: string) => ascii.filter((code) => portablePatternMatches(pattern, String.fromCharCode(code)));

    it("reads `\\s` on each ASCII code as RegExp does", () => {
        expect(matched("^\\s$")).toEqual(ascii.filter((code) => /^\s$/.test(String.fromCharCode(code))));
    });

    it("reads `.` as each ASCII code but the newline", () => {
        expect(matched("^.$")).toEqual(ascii.filter((code) => code !== 0x0a));
    });
});

describe("the edges the published format states", () => {
    it("counts an empty value as one unit long, so a list of them is bounded", () => {
        // Size 4,096, and it matches the empty text.
        const spec = parsedSpecWith([{ name: "v", type: "array", required: true, items: { type: "string", pattern: "(?:a{0,31}){64}" } }]);
        const empties = (count: number) => validateContent({ v: Array.from({ length: count }, () => "") }, spec);
        expect(empties(4096).ok).toBe(true);
        expect(narrow(empties(4097), "ok", false).errors).toEqual([{ path: "$", message: "content too long for its patterns" }]);
    });

    it.each(["[!-&&a]", "[a!-&&]", "[!-~~]", "[a-~~b]"])("refuses the class %s, whose range ends on a doubled character", (pattern) => {
        expect(isPortablePattern(pattern)).toBe(false);
    });

    // An escaped `&` and a bare one are two literals, not the doubled operator.
    it.each(["[!-&a]", "[&a&]", "[a-~]", "[\\&&]"])("takes the class %s, which doubles none", (pattern) => {
        expect(isPortablePattern(pattern)).toBe(true);
    });

    it("the published format names every punctuation character whose escape is refused", () => {
        const punctuation = Array.from({ length: 95 }, (_, i) => String.fromCharCode(0x20 + i)).filter((c) => !/[A-Za-z0-9 ]/.test(c));
        const refused = punctuation.filter((c) => !isPortablePattern(`\\${c}`));
        const format = readFileSync(path.resolve(__dirname, "../../src/clauses/clause-spec.schema.json"), "utf8");
        expect(refused).toEqual(["<", ">", "_"]);
        expect(format).toContain(`escaped punctuation other than ${refused.slice(0, 2).map((c) => `'${c}'`).join(", ")} and '${refused[2]}'`);
    });
});
