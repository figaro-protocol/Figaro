"use client";

import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { Textarea } from "@/components/ui/Textarea";
import { NetworkReadFailedNotice } from "@/components/shared/NetworkReadFailedNotice";
import type { ReleaseCheck, ReleaseOrigin } from "./useReleaseCheck";

const code = "font-mono text-xs break-all";

/** The words naming the source of the release files. */
export function sourceWords(origin: ReleaseOrigin): string {
    return origin === "site" ? "this site carries" : origin === "repository" ? "the repository lists" : "you gave";
}

/** One input and its button: a URL, or a pasted file when `multiline`. */
function GiveForm({ label, action, onGive, testId, multiline = false }: {
    label: string; action: string; onGive: (value: string) => void; testId: string; multiline?: boolean;
}) {
    const [value, setValue] = useState("");
    return (
        <form
            className="space-y-2"
            data-testid={testId}
            onSubmit={(e) => { e.preventDefault(); if (value.trim()) onGive(value.trim()); }}
        >
            <label className="block text-sm text-ink-body">
                {label}
                {multiline
                    ? <Textarea value={value} onChange={(e) => setValue(e.target.value)} rows={3} className="mt-1" />
                    : <Input value={value} onChange={(e) => setValue(e.target.value)} className="mt-1" />}
            </label>
            <Button type="submit" variant="outline" size="sm">{action}</Button>
        </form>
    );
}

/** Which release files the page compares with, and the inputs that change them. */
export function ReleaseSource({ check }: { check: ReleaseCheck }) {
    const { release } = check;
    const read = release.read;
    return (
        <section className="space-y-3" data-testid="contracts-release">
            {read.status === "pending" && <p>Reading the release file&hellip;</p>}
            {read.status === "failed" && <NetworkReadFailedNotice what="the release file" testId="contracts-release-failed" />}
            {read.status === "absent" && (
                <p data-testid="contracts-release-absent">
                    {release.origin === "site"
                        ? release.named
                            ? <>This site carries no release file for release <span className={code}>{release.named}</span> to compare with.</>
                            : "This site carries no release file to compare with."
                        : release.origin === "repository"
                            ? "The repository holds no release file for this deployment."
                            : "No file stands at the address you gave."}
                </p>
            )}
            {read.status === "present" && read.value.length > 0 && (
                <>
                    {release.named === null && release.origin !== "given" && (
                        <p data-testid="contracts-release-unnamed">
                            This deployment record names no release commit. The page compares each contract with every release file {sourceWords(release.origin)}, and names the one that matches.
                        </p>
                    )}
                    <ul className="space-y-1 text-sm">
                        {read.value.map(({ url, file }) => (
                            <li key={url} data-testid="contracts-release-file">
                                Compared with: <span className={code}>{url}</span>, release <span className={code}>{file.releaseCommit}</span>, built with{" "}
                                <code className={code}>{file.build.command}</code> (solc {file.build.solc}, {file.build.runs} runs).
                            </li>
                        ))}
                    </ul>
                    {read.value.map(({ url, file }) => (
                        <p key={url} data-testid="contracts-release-build-it">
                            That the file is what release {file.releaseCommit} builds, you check by building {file.releaseCommit} yourself.
                        </p>
                    ))}
                </>
            )}
            {release.refused.map(({ url, problems }) => (
                <p key={url} data-testid="contracts-release-refused">
                    The file at <span className={code}>{url}</span> is not a release code file: {problems.join("; ")}.
                </p>
            ))}
            <div className="flex flex-wrap gap-6 items-end">
                <Button type="button" variant="outline" size="sm" onClick={check.readRepository} data-testid="contracts-read-repository">
                    Read the file from the repository
                </Button>
                <GiveForm label="Compare with another file (its URL)" action="Compare with another file" onGive={check.compareWith} testId="contracts-compare-with" />
            </div>
        </section>
    );
}

/** The inputs for a deployment and an expected-values file of the visitor's own. */
export function DeploymentInputs({ check }: { check: ReleaseCheck }) {
    return (
        <section className="space-y-3" data-testid="contracts-deployment-inputs">
            <GiveForm
                label="A deployment record: its URL, or its JSON pasted"
                action="Read this deployment"
                onGive={check.giveDeployment}
                testId="contracts-give-deployment"
                multiline
            />
            <GiveForm label="An expected-values file (its URL)" action="Compare with these values" onGive={check.giveExpected} testId="contracts-give-expected" />
        </section>
    );
}
