"use client";

/**
 * The rows of the route that made a process, for a page that shows them
 * beside the process's own state (the order page). One read
 * (`readProcessRouteEvents`); a process no route made answers with no row.
 */
import { useEffect, useState } from "react";
import { PENDING, readNetwork, type NetworkRead } from "@/lib/shared/networkRead";
import { readProcessRouteEvents } from "@/lib/data/audit/routeEvents";

type RouteRows = Awaited<ReturnType<typeof readProcessRouteEvents>>;

export function useProcessRouteEvents(chainId: number, processId: string, reloadKey: unknown = 0): NetworkRead<RouteRows> {
    const [read, setRead] = useState<NetworkRead<RouteRows>>(PENDING);
    useEffect(() => {
        let canceled = false;
        void readNetwork("useProcessRouteEvents", () => readProcessRouteEvents(chainId, processId))
            .then((next) => { if (!canceled) setRead(next); });
        return () => { canceled = true; };
    }, [chainId, processId, reloadKey]);
    return read;
}
