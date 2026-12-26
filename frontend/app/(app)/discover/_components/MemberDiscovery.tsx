"use client";

import { useMemo, useState } from "react";
import { MemberCard } from "./MemberCard";
import { useDeviceLocation } from "./useDeviceLocation";
import { useMounted } from "@/lib/shared/useMounted";
import { Input } from "@/components/ui/Input";
import { Button } from "@/components/ui/Button";
import Link from "@/components/shared/Link";
import { plural } from "@/lib/shared/utils";
import {
    listingMatchesGeohash,
    listingProcessDesignSlugs,
} from "@/lib/registries/memberListing";
import { useMemberListings } from "@/lib/registries/useMemberListings";
import { NetworkReadFailedNotice } from "@/components/shared/NetworkReadFailedNotice";
import { presentValue } from "@/lib/shared/networkRead";

/** One pill of the process-design filter: filled while it is the filter in force. */
function FilterPill({ active, onClick, children }: { active: boolean; onClick: () => void; children: string }) {
    return (
        <Button
            type="button"
            variant={active ? "default" : "outline"}
            size="compact"
            onClick={onClick}
            className={"px-2.5 py-1 rounded-full " + (active ? "" : "text-ink-body border-default hover:bg-paper hover:border-default-strong")}
        >
            {children}
        </Button>
    );
}

export function MemberDiscovery() {
    const { read } = useMemberListings();
    // Until this page has mounted and read the registry, nothing has been
    // resolved — so the static shell (what a crawler or a curl reader gets) and
    // the first paint say "loading", never "0 members": resolved-empty is
    // absence, unresolved is not. A failed read says that the network could
    // not be read, and shows no count and no member; a read that answered
    // with nothing to read shows nothing.
    const mounted = useMounted();
    const isLoading = !mounted || read.status === "pending";
    const failed = read.status === "failed";
    const unanswered = failed || read.status === "absent";
    const allListings = useMemo(() => presentValue(read) ?? [], [read]);

    const [searchQuery, setSearchQuery] = useState("");
    const [processDesignFilter, setProcessDesignFilter] = useState<string | null>(null);
    const location = useDeviceLocation(5);

    const knownProcessDesigns = useMemo(() => {
        const set = new Set<string>();
        for (const l of allListings) {
            for (const slug of listingProcessDesignSlugs(l)) set.add(slug);
        }
        return Array.from(set).sort();
    }, [allListings]);

    const filtered = useMemo(() => {
        let list = allListings;

        if (searchQuery.trim()) {
            const q = searchQuery.toLowerCase();
            list = list.filter(
                (l) =>
                    l.name.toLowerCase().includes(q) ||
                    l.description.toLowerCase().includes(q) ||
                    (l.specialty?.toLowerCase().includes(q) ?? false) ||
                    (l.addressText?.toLowerCase().includes(q) ?? false),
            );
        }

        if (processDesignFilter) {
            list = list.filter((l) => listingProcessDesignSlugs(l).includes(processDesignFilter));
        }

        if (location.geohash) {
            list = list.filter((l) => listingMatchesGeohash(l, location.geohash!));
        }

        return list;
    }, [allListings, searchQuery, processDesignFilter, location.geohash]);

    const handleProcessDesignPillClick = (slug: string) => {
        setProcessDesignFilter((current) => (current === slug ? null : slug));
    };

    return (
        <div className="space-y-6">
            {/* Location prompt */}
            <section className="rounded-lg border border-default bg-subtle px-4 py-3 flex flex-wrap items-center justify-between gap-3">
                <div className="text-sm">
                    {location.status === "granted" && location.geohash ? (
                        <>
                            <span className="text-ink-body">Filtering near </span>
                            <span className="font-mono text-ink-primary">{location.geohash}</span>
                            <Button
                                type="button"
                                variant="quietLink"
                                size="inline"
                                onClick={location.clear}
                                className="ml-3 text-xs"
                            >
                                clear
                            </Button>
                        </>
                    ) : location.status === "requesting" ? (
                        <span className="text-ink-body">Requesting location…</span>
                    ) : location.status === "denied" || location.status === "error" || location.status === "unsupported" ? (
                        <span className="text-ink-body">
                            {location.error ?? "Location unavailable."} You can still browse all members.
                        </span>
                    ) : (
                        <span className="text-ink-body">
                            Showing all members. Filter by your location?
                        </span>
                    )}
                </div>
                {location.status !== "granted" && (
                    <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={location.request}
                        className="text-sm font-semibold bg-transparent border-default rounded-md py-1.5 hover:bg-paper"
                    >
                        Use my location
                    </Button>
                )}
            </section>

            {/* Search */}
            <section>
                <Input
                    type="search"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Search members…"
                    aria-label="Search members"
                    className="max-w-md rounded-md focus-visible:border-transparent"
                />
            </section>

            {/* Process design filter row */}
            <section className="flex flex-wrap gap-2 items-center">
                <span className="text-xs font-semibold text-ink-muted mr-1">
                    Process design
                </span>
                <FilterPill active={processDesignFilter === null} onClick={() => setProcessDesignFilter(null)}>All</FilterPill>
                {knownProcessDesigns.map((slug) => (
                    <FilterPill key={slug} active={processDesignFilter === slug} onClick={() => handleProcessDesignPillClick(slug)}>{slug}</FilterPill>
                ))}
            </section>

            {/* A failed read is unknown chain state: the one line that says so,
                and no count, no "no members registered". */}
            {failed ? (
                <NetworkReadFailedNotice what="the registered members" testId="discover-read-failed" />
            ) : unanswered ? null : (
                <p className="text-xs text-ink-muted">
                    {isLoading
                        ? "Loading members…"
                        : `${plural(filtered.length, "member", "members")} shown of ${allListings.length} total.`}
                </p>
            )}

            {/* Listing grid */}
            <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                {filtered.map((l) => (
                    <MemberCard
                        key={l.address}
                        listing={l}
                        onProcessDesignClick={handleProcessDesignPillClick}
                    />
                ))}
            </section>

            {filtered.length === 0 && !isLoading && !unanswered && (
                allListings.length === 0 ? (
                    <div className="text-center py-12 space-y-4">
                        <p className="text-base text-ink-body">
                            No members registered where this page is looking.
                        </p>
                        <p className="text-sm text-ink-muted max-w-md mx-auto">
                            Every member listed here is a wallet that registered itself &mdash;
                            an identity, a catalog, accepted tokens; no application, no
                            approval, no one to say yes. You can be the first.
                        </p>
                        <Link
                            href="/members"
                            className="inline-block text-sm px-4 py-2 rounded border border-ink-primary bg-ink-primary text-paper hover:bg-ink-body"
                            data-testid="discover-empty-cta"
                        >
                            Register as a member
                        </Link>
                    </div>
                ) : (
                    <p className="text-sm text-ink-muted italic text-center py-8">
                        No members match the current filters.
                    </p>
                )
            )}
        </div>
    );
}
