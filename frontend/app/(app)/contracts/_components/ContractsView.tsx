"use client";

import { NetworkReadFailedNotice } from "@/components/shared/NetworkReadFailedNotice";
import Link from "@/components/shared/Link";
import { ContractCodeRow, OutsideCodeRow, code } from "./ContractCodeRow";
import { DeploymentInputs, ReleaseSource, sourceWords } from "./ReleaseSource";
import { useReleaseCheck } from "./useReleaseCheck";
import { repositoryBlob } from "@/lib/shared/repository";


/**
 * The `/contracts` page body. Everything renders before any wallet connects:
 * the reads go through the page's public client, and no row waits on a
 * wallet.
 */
export function ContractsView() {
    const check = useReleaseCheck();
    const { chain, deployment, release, expected } = check;
    const commits = release.read.status === "present" ? release.read.value.map((c) => c.file.releaseCommit) : [];
    const sha = commits.length > 0 ? commits.join(", ") : "the release commit";
    const everyFileOf = release.named === null && release.origin !== "given" ? sourceWords(release.origin) : null;

    return (
        <div className="container mx-auto px-6 py-10 max-w-5xl space-y-10" data-testid="contracts-page">
            <header className="space-y-2">
                <h1 className="text-heading-h2 text-ink-heading">The code at these addresses</h1>
                <p className="text-sm text-ink-body max-w-2xl" data-testid="contracts-opening">
                    This page reads the code at each address this page uses on {chain.name}, and compares it with the code the
                    repository&apos;s release builds. It shows what it read, what it compared it with, and each result.
                </p>
            </header>

            <ReleaseSource check={check} />

            {deployment.status === "absent" && (
                <p data-testid="contracts-no-deployment">
                    {check.deploymentSource === "page"
                        ? "This page's address names a deployment this site does not list, so there is no address to read until you give a deployment record."
                        : "What you gave names no address, so there is no address to read."}
                </p>
            )}
            {deployment.status === "failed" && <NetworkReadFailedNotice what="the deployment record you gave" testId="contracts-deployment-failed" />}
            {deployment.status === "pending" && <p>Reading the deployment record&hellip;</p>}
            {check.otherChain !== null && (
                <p data-testid="contracts-other-chain">
                    This page reads {chain.name}; the deployment record names chain {check.otherChain}, so its addresses are not read here.
                </p>
            )}
            {expected.status === "absent" && (
                <p className="text-sm" data-testid="contracts-expected-absent">
                    No expected-values file stands at <span className={code}>{check.expectedSource}</span>; the values it would state are not compared.
                </p>
            )}
            {expected.status === "failed" && <NetworkReadFailedNotice what="the expected-values file" testId="contracts-expected-failed" />}

            <DeploymentInputs check={check} />

            {check.rows.length > 0 && check.otherChain === null && (
                <ol className="space-y-6" data-testid="contracts-rows">
                    {check.rows.map((row) => (
                        <ContractCodeRow key={row.key} row={row} context={{ chain, rpcHost: check.rpcHost, everyFileOf }} />
                    ))}
                </ol>
            )}

            {check.outside.length > 0 && check.otherChain === null && (
                <section className="space-y-2">
                    <h2 className="text-heading-h4 text-ink-heading">Addresses the release does not build</h2>
                    <ul className="space-y-1" data-testid="contracts-outside">
                        {check.outside.map((row) => <OutsideCodeRow key={row.key} row={row} chain={chain} />)}
                    </ul>
                </section>
            )}

            <section className="space-y-2 text-sm" data-testid="contracts-own-check">
                <h2 className="text-heading-h4 text-ink-heading">To depend on neither this site nor its file</h2>
                <ol className="list-decimal pl-5 space-y-1">
                    <li>Read the addresses from the deployment record at the commit, not from this page.</li>
                    <li>
                        Read the code through a node of your own. This page reads through your own endpoint when you set one on{" "}
                        <Link className="underline" href="/endpoints/">/endpoints</Link>
                        {check.ownEndpoint
                            ? <>; it reads now through your own endpoint{check.rpcHost ? <>, {check.rpcHost}</> : null}.</>
                            : <>; it reads now through the site&apos;s endpoint{check.rpcHost ? <>, {check.rpcHost}</> : null}.</>}
                    </li>
                    <li>Run <code className={code}>forge build --via-ir</code> at {sha}.</li>
                    <li>Compare outside the browser.</li>
                    <li>Hold the address your wallet shows when you sign against the address from step 1.</li>
                </ol>
            </section>

            <section className="space-y-2 text-sm" data-testid="contracts-limits">
                <h2 className="text-heading-h4 text-ink-heading">What this page does not show</h2>
                <p>
                    Nothing on this page checks the page. Recompute the deployment fingerprint on your own machine, and compare
                    the contract your wallet names when you sign with an address you checked outside this site.
                </p>
                <p>
                    Whether the proofs hold, you check by running them at {sha};{" "}
                    <a className="underline" href={repositoryBlob("docs/VERIFICATION_MAP.md", commits[0] ?? "main")}>docs/VERIFICATION_MAP.md</a>{" "}
                    names each command and its last recorded run.
                </p>
                <p>Apart from the three proxy storage locations, it reads nothing the contracts keep in storage.</p>
                <p>
                    {chain.blockExplorers?.default
                        ? <>Sourcify and {chain.blockExplorers.default.name} show their own comparison; open them as a second look.</>
                        : null}
                </p>
            </section>
        </div>
    );
}
