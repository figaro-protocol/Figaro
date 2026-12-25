import type { Chain } from "viem";
import { NetworkReadFailedNotice } from "@/components/shared/NetworkReadFailedNotice";
import { proxyEmpty, type ConstantLine } from "@/lib/shared/compareRelease";
import { AddressSecondLooks } from "./AddressSecondLooks";
import type { ContractRow, OutsideRow } from "./useReleaseCheck";

/** How the release files a row was compared with were chosen. */
export interface RowContext {
    chain: Chain;
    rpcHost: string | null;
    /** The deployment record names no release commit, so every file the
     *  source lists was compared; the words naming that source. */
    everyFileOf: string | null;
}

/** The class of a value shown as code on this page: an address, a hash, a path, a command. */
export const code = "font-mono text-xs break-all";

function Constant({ line }: { line: ConstantLine }) {
    const label = line.name ?? "an immutable the release file names no name for";
    const from = line.readFrom === "getter" ? `read from ${line.name}()` : "read from the code";
    if (line.word.status !== "present") {
        const why = line.word.status === "absent" ? "the contract refuses this getter" : line.word.status === "pending" ? "reading" : "the network could not be read for it";
        return (
            <li data-testid="contracts-constant">
                <span className={code}>{label}</span> ({from}): {why}.
                {line.comparisons.map((c) => (
                    <span key={c.against}> Compared with {c.against}: {c.result}.</span>
                ))}
            </li>
        );
    }
    return (
        <li data-testid="contracts-constant">
            <span className={code}>{label}</span> ({from}): <span className={code}>{line.shown}</span>
            {line.copiesDiffer && <> &mdash; its copies in the code hold different words</>}
            {line.comparisons.length === 0
                ? <> &mdash; not compared: nothing this page reads states it.</>
                : line.comparisons.map((c) => (
                    <span key={c.against}>
                        {" "}&mdash; compared with {c.against}
                        {c.value !== null && <> (<span className={code}>{c.value}</span>)</>}: {c.result === "not read" ? "not compared, the value was not read" : c.result}.
                    </span>
                ))}
        </li>
    );
}

function Verdict({ row, context }: { row: ContractRow; context: RowContext }) {
    const v = row.verdict;
    const at = row.address ? <span className={code}>{row.address}</span> : null;
    if (v.state === "reading") return <p data-testid="contracts-row-reading">Reading the code at {at}&hellip;</p>;
    if (v.state === "failed") {
        return <NetworkReadFailedNotice what={`the code at ${row.address}${context.rpcHost ? ` (read from ${context.rpcHost})` : ""}`} testId="contracts-row-failed" />;
    }
    if (v.state === "no-code") return <p data-testid="contracts-row-no-code">No code stands at {at}.</p>;
    if (v.state === "match") {
        return (
            <p data-testid="contracts-row-match">
                With its constants set to zero, the code at {at} hashes to <span className={code}>{v.digests.maskedKeccak}</span>.
                {" "}The file at <span className={code}>{v.candidate.url}</span> gives <span className={code}>{v.entry.maskedKeccak}</span> for {row.name}.
                {" "}<span data-testid="contracts-row-result">same</span>
            </p>
        );
    }
    if (v.state === "metadata-only") {
        return (
            <div data-testid="contracts-row-metadata-only" className="space-y-1">
                <p>
                    Apart from its metadata tail and its constants, the code is the release&apos;s. The constants are listed below.
                    {" "}The metadata names a different metadata file: other source text, comments or settings.
                </p>
                <p>
                    Without its metadata tail, the code at {at} hashes to <span className={code}>{v.digests.executableKeccak}</span>.
                    {" "}The file at <span className={code}>{v.candidate.url}</span> gives <span className={code}>{v.entry.executableKeccak}</span> for {row.name}.
                </p>
            </div>
        );
    }
    return (
        <div data-testid="contracts-row-differs" className="space-y-1">
            {context.everyFileOf !== null && (
                <p>This deployment record names no release commit, and no release file {context.everyFileOf} matches.</p>
            )}
            {v.against.map((d) => (
                <p key={d.candidate.url}>
                    {d.digests === null
                        ? <>The code at {at} is {d.length} bytes long. The file at <span className={code}>{d.candidate.url}</span> gives {d.entry.runtimeLength} bytes for {row.name}.</>
                        : <>With its constants set to zero, the code at {at} hashes to <span className={code}>{d.digests.maskedKeccak}</span>. The file at <span className={code}>{d.candidate.url}</span> gives <span className={code}>{d.entry.maskedKeccak}</span> for {row.name}.</>}
                    {" "}<span data-testid="contracts-row-result">differs</span>
                </p>
            ))}
        </div>
    );
}

export function ContractCodeRow({ row, context }: { row: ContractRow; context: RowContext }) {
    if (!row.address) {
        return (
            <li className="space-y-1" data-testid={`contracts-row-${row.key}`}>
                <h3 className="text-sm font-semibold text-ink-heading">{row.name}</h3>
                <p data-testid="contracts-row-no-address">
                    {row.noAddress === "stated" && <>The deployment record names no address for {row.name}, as the expectations state.</>}
                    {row.noAddress === "disagree" && <>The deployment record names no address for {row.name}, and the expected-values file does not state it absent: the deployment record and the expected-values file disagree.</>}
                    {row.noAddress === "unstated" && <>The deployment record names no address for {row.name}.</>}
                </p>
            </li>
        );
    }
    const matched = row.verdict.state === "match" || row.verdict.state === "metadata-only";
    return (
        <li className="space-y-2 border-t border-default pt-4" data-testid={`contracts-row-${row.key}`}>
            <h3 className="text-sm font-semibold text-ink-heading">
                {row.name} <span className={code}>{row.address}</span>{" "}
                <AddressSecondLooks address={row.address} chain={context.chain} testId={`contracts-links-${row.key}`} />
            </h3>
            <Verdict row={row} context={context} />
            {row.constants && row.constants.length > 0 && (
                <div className="space-y-1">
                    <p className="text-sm">
                        {matched
                            ? "The constants, read out of the code:"
                            : "The code differs, so these constants are read from the contract's public getters:"}
                    </p>
                    <ul className="list-disc pl-5 text-sm space-y-1" data-testid="contracts-constants">
                        {row.constants.map((line, i) => <Constant key={`${line.name}-${i}`} line={line} />)}
                    </ul>
                </div>
            )}
            {row.verdict.state !== "reading" && row.verdict.state !== "failed" && row.verdict.state !== "no-code" && (
                row.proxy.status === "present"
                    ? (
                        <p className="text-sm" data-testid="contracts-row-proxy">
                            {proxyEmpty(row.proxy.value)
                                ? "Proxy storage locations: implementation, admin and beacon all read zero."
                                : <>Proxy storage locations: implementation <span className={code}>{row.proxy.value.implementation}</span>, admin <span className={code}>{row.proxy.value.admin}</span>, beacon <span className={code}>{row.proxy.value.beacon}</span>.</>}
                        </p>
                    )
                    : row.proxy.status === "failed" && <NetworkReadFailedNotice what="the proxy storage locations" testId="contracts-row-proxy-failed" />
            )}
            {row.entry && (
                <details className="text-sm">
                    <summary>The release&apos;s {row.name} declares these functions.</summary>
                    <ul className="pl-5" data-testid="contracts-row-functions">
                        {Object.entries(row.entry.functions).map(([sig, sel]) => (
                            <li key={sig} className={code}>{sel} {sig}</li>
                        ))}
                    </ul>
                </details>
            )}
            <p className="text-xs text-ink-muted">
                The read this row made: <code className={code} data-testid="contracts-row-cast">cast code {row.address} --rpc-url $RPC</code>
            </p>
        </li>
    );
}

export function OutsideCodeRow({ row, chain }: { row: OutsideRow; chain: Chain }) {
    return (
        <li className="text-sm space-y-1" data-testid={`contracts-outside-${row.key}`}>
            <span className={code}>{row.key}</span> <span className={code}>{row.address}</span>: not the release&apos;s code; this page does not compare it.
            {row.code.status === "present" && <> {(row.code.value.length - 2) / 2} bytes of code read.</>}
            {row.code.status === "pending" && <> Reading the code&hellip;</>}
            {row.code.status === "failed" && <NetworkReadFailedNotice what={`the code at ${row.address}`} testId="contracts-outside-failed" />}
            {" "}<AddressSecondLooks address={row.address} chain={chain} testId={`contracts-outside-links-${row.key}`} />
        </li>
    );
}
