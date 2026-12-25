"use client";

/**
 * PublishedList — renders one address's published process designs: the connected
 * wallet's, or the one `?wallet=0x…` names (`OneAddressList`); with neither,
 * the list's place says so and reads nothing.
 *
 * Reads from `useProcessDesignChoices(subject)` which combines the
 * `Registered` event log with a lazy hydrated read (name,
 * order count, clause set). The same hook backs the member-profile
 * process design picker, so the two surfaces can't drift on what they show
 * about a process design.
 *
 * Each row has a Fork button (re-uses the hydrated process design the hook already
 * fetched) and an Inspect link to /view/[slug]. States are
 * `RegistryListState`'s: loading, failed (nothing), empty, list. A fork is a
 * local draft, signed by no one, so it is offered whoever's list it is.
 */

import { useCallback } from "react";
import Link from "@/components/shared/Link";
import { Button } from "@/components/ui/Button";
import { useRouter } from "next/navigation";
import {
    type ProcessDesignChoice,
    useProcessDesignChoices,
} from "@/lib/registries/processDesignChoices";
import { ProcessDesignShapeLine } from "@/components/process-designs/ProcessDesignShapeLine";
import { forkPublishedProcessDesign } from "@/lib/designer/forkProcessDesign";
import { designerViewHref } from "@/lib/shared/designerViewHref";
import { truncateHex } from "@/lib/shared/formatHex";
import { OneAddressList, RegistryListState, type ListedAddress } from "@/components/shared/RegistryListState";
import { LIST_ROW, TOOL_LINK } from "./toolClasses";

export function PublishedList() {
    return (
        <OneAddressList testId="published" what="published process designs" publicHref="/registries?family=process-designs">
            {(listed) => <PublishedOf {...listed} />}
        </OneAddressList>
    );
}

function PublishedOf({ subject, signer }: ListedAddress) {
    const router = useRouter();
    const { read } = useProcessDesignChoices(subject);
    const handleFork = useCallback(
        (choice: ProcessDesignChoice) => {
            if (choice.state !== "loaded" || !choice.hydratedProcessDesign) {
                window.alert(
                    `Content for "${choice.slug}" is not yet available. Wait for it to load (or check the IPFS gateway) before forking.`,
                );
                return;
            }
            forkPublishedProcessDesign(choice.slug, choice.hydratedProcessDesign, router);
        },
        [router],
    );

    return (
        <RegistryListState
            read={read}
            testId="published"
            what="the registered process designs"
            loading="Loading registered process designs…"
            empty={signer
                ? "You haven't published any process designs yet. Publish a draft from the designer to see it here."
                : "This address has published no process designs."}
        >
            {(data) => (
        <ul className="space-y-3" data-testid="published-list">
            {data.map((choice) => (
                <li
                    key={`${choice.processDesignHash}-${choice.blockNumber.toString()}`}
                    className={`${LIST_ROW} items-start gap-4`}
                    data-testid={`published-row-${choice.slug}`}
                >
                    <div className="flex-1 min-w-0">
                        <p className="text-base font-semibold text-ink-heading truncate">
                            {choice.name}
                        </p>
                        <p className="font-mono text-[11px] text-ink-muted mt-0.5">
                            /{choice.slug}
                        </p>
                        <ProcessDesignShapeLine
                            choice={choice}
                            className="text-[11px] mt-1"
                            testId={`published-shape-${choice.slug}`}
                        />
                        <p className="font-mono text-[11px] text-ink-muted mt-1">
                            content <span title={choice.processDesignHash}>{truncateHex(choice.processDesignHash, { head: 10, tail: 6 })}</span>
                            {" · block "}
                            {choice.blockNumber.toString()}
                        </p>
                        <p className="text-[11px] text-ink-muted mt-0.5 break-all">{choice.contentURI}</p>
                    </div>
                    <div className="flex flex-col gap-2 shrink-0">
                        <Button
                            type="button"
                            variant="outline"
                            size="compact"
                            onClick={() => handleFork(choice)}
                            disabled={choice.state !== "loaded"}
                            className="py-1.5 rounded border-ink-heading disabled:opacity-40 disabled:cursor-not-allowed"
                            data-testid={`published-fork-${choice.slug}`}
                        >
                            Fork
                        </Button>
                        <Link
                            href={designerViewHref(choice.slug)}
                            className={`${TOOL_LINK} text-ink-body text-center`}
                            data-testid={`published-inspect-${choice.slug}`}
                        >
                            Inspect
                        </Link>
                    </div>
                </li>
            ))}
        </ul>
            )}
        </RegistryListState>
    );
}

