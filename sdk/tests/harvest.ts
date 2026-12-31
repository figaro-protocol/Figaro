/**
 * The one way a suite's harvest switch writes a committed fixture. The
 * harvest writes the bytes the SDK now produces, then compares them with the
 * bytes the file held before it wrote: unchanged, the run is a check like
 * any other; changed, the file is rewritten AND the run fails, naming the
 * file, so a harvest is never counted as a passing test while it moves a
 * fixture. The rewritten file is reviewed as a diff and committed on purpose.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";

/** The text a fixture holding `value` is committed as. */
export const fixtureText = (value: unknown): string => `${JSON.stringify(value, null, 4)}\n`;

export function writeHarvestedFixture(file: string, text: string): void {
    const before = existsSync(file) ? readFileSync(file, "utf8") : null;
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, text);
    expect(text, `${file} was rewritten by the harvest: review its diff and commit it; this run is not a pass`).toBe(before);
}

/**
 * The test of a fixture its suite builds whole. Under the harvest switch
 * `envVar`, one test named `title` rewrites the file and the answer is true:
 * the suite registers nothing else. Otherwise one test holds the SDK's bytes
 * to the committed ones and the answer is false.
 */
export function frozenFixture(file: string, envVar: string, title: string, build: () => unknown): boolean {
    const bytes = () => fixtureText(build());
    if (process.env[envVar] === "1") {
        it(title, () => writeHarvestedFixture(file, bytes()));
        return true;
    }
    it("the SDK reproduces the frozen fixture byte-for-byte", () => {
        expect(existsSync(file), `fixture missing — harvest with ${envVar}=1`).toBe(true);
        const frozen = readFileSync(file, "utf8");
        expect(bytes()).toBe(frozen);
    });
    return false;
}
