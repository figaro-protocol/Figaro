/**
 * The release code files the repository carries, `deployments/code/`, as the
 * `/contracts` page reads them (lib/shared/releaseCodeFile.ts), and their copy
 * into the site's own files (scripts/copy-release-files.mjs).
 *
 * The folder holds only what was generated. With no folder, the test holds
 * that nothing names a release file either; it runs, and passes, over what is
 * there.
 *
 * Fails if a stale file is left, if a release is missing from releases.json,
 * if a file's name is not its release commit, or if the copy serves a file
 * deployments/ does not hold.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parseReleaseCodeFile } from "@/lib/shared/releaseCodeFile";

const repo = path.resolve(__dirname, "../../..");
const dir = path.join(repo, "deployments/code");
const listing = fs.existsSync(dir) ? fs.readdirSync(dir).filter((n) => n.endsWith(".json") && n !== "releases.json").sort() : [];
const index = fs.existsSync(path.join(dir, "releases.json"))
    ? (JSON.parse(fs.readFileSync(path.join(dir, "releases.json"), "utf8")) as { current?: unknown; files?: unknown })
    : null;

describe("deployments/code", () => {
    it("lists in releases.json exactly the release files on disk", () => {
        // No releases.json: no release file may stand on disk either.
        const listed = index === null ? [] : Array.isArray(index.files) ? [...(index.files as string[])].sort() : index.files;
        expect(listed).toEqual(listing);
        expect(index === null || listing.includes(`${String(index.current)}.json`), "releases.json names a current file on disk").toBe(true);
    });

    it("holds release files the page's parser accepts, each named for its release commit", () => {
        for (const name of listing) {
            const parsed = parseReleaseCodeFile(JSON.parse(fs.readFileSync(path.join(dir, name), "utf8")));
            expect(parsed.ok ? `${parsed.file.releaseCommit}.json` : parsed.problems, name).toEqual(name);
        }
        expect(listing.every((n) => /^[0-9a-f]{40}\.json$/.test(n))).toBe(true);
    });
});

describe("scripts/copy-release-files.mjs", () => {
    // Fails if the copy keeps a file deployments/ lacks, fails over a folder
    // with nothing to copy, or serves no index for the page to read.
    it("serves exactly what deployments/ holds, and an index that lists no file when there is none", () => {
        const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "release-copy-"));
        try {
            fs.mkdirSync(path.join(scratch, "deployments"), { recursive: true });
            fs.mkdirSync(path.join(scratch, "frontend/scripts"), { recursive: true });
            fs.mkdirSync(path.join(scratch, "frontend/public/release-code"), { recursive: true });
            fs.writeFileSync(path.join(scratch, "frontend/public/release-code/stale.json"), "{}");
            fs.writeFileSync(path.join(scratch, "deployments/31337.expected.json"), "{}");
            fs.writeFileSync(path.join(scratch, "deployments/31337.json"), "{}");
            fs.copyFileSync(path.join(repo, "frontend/scripts/copy-release-files.mjs"), path.join(scratch, "frontend/scripts/copy-release-files.mjs"));
            execFileSync(process.execPath, [path.join(scratch, "frontend/scripts/copy-release-files.mjs")]);
            expect(fs.readdirSync(path.join(scratch, "frontend/public/release-code"))).toEqual(["releases.json"]);
            expect(JSON.parse(fs.readFileSync(path.join(scratch, "frontend/public/release-code/releases.json"), "utf8"))).toEqual({ current: null, files: [] });
            expect(fs.readdirSync(path.join(scratch, "frontend/public/expected"))).toEqual(["31337.expected.json"]);

            fs.mkdirSync(path.join(scratch, "deployments/code"));
            fs.writeFileSync(path.join(scratch, "deployments/code/releases.json"), '{"current":"x"}');
            fs.writeFileSync(path.join(scratch, "deployments/code/README.md"), "");
            execFileSync(process.execPath, [path.join(scratch, "frontend/scripts/copy-release-files.mjs")]);
            expect(fs.readdirSync(path.join(scratch, "frontend/public/release-code"))).toEqual(["releases.json"]);
            expect(fs.readFileSync(path.join(scratch, "frontend/public/release-code/releases.json"), "utf8")).toBe('{"current":"x"}');
        } finally {
            fs.rmSync(scratch, { recursive: true, force: true });
        }
    });
});
