"use client";

import { useState } from "react";
import { Card } from "@/components/ui/Card";
import { useMounted } from "@/lib/shared/useMounted";
import { STORAGE_REFUSED_SETTING } from "@/lib/shared/storage";
import { handoffTransportRoles } from "@/lib/data/handoff/channel";
import { useChosenTransport, writeChosenTransport } from "@/lib/data/handoff/chosenTransport";

/** What naming a transport does, in this order. Each line is read from the
 *  channel factory (`lib/data/handoff/channel.ts`). */
const WHAT_NAMING_DOES = [
    "A message between your wallet and a counterparty goes over the first transport that can carry it.",
    "The transport you name is asked first, and the others after it in their order.",
    "Naming a transport never makes it carry a message it cannot carry: it still needs what it always needs, such as your wallet's signature.",
    "With no transport able to carry a message, nothing is pushed, and an order travels as a link you copy.",
    "The setting is kept in this browser only.",
] as const;

/**
 * MessageTransportSetting — the message transport this browser asks first
 * (`chosenTransport.ts`), on `/endpoints` beside the browser's other
 * settings. The choices are the roles registered with the channel factory
 * (`handoffTransportRoles`), by their role names: the set is open, and a
 * builder's own transport appears here once registered. A named role that is
 * no longer registered is shown as such and changes nothing.
 */
export function MessageTransportSetting() {
    const mounted = useMounted();
    const chosen = useChosenTransport((state) => state.role);
    const [refused, setRefused] = useState(false);
    const name = (role: string | null) => setRefused(!writeChosenTransport(role));

    // The setting lives in this browser's storage: nothing renders before mount.
    if (!mounted) return null;

    const roles = handoffTransportRoles();
    const registered = chosen === null || roles.includes(chosen);

    return (
        <Card className="p-6 space-y-3" data-testid="message-transport-setting">
            <h2 className="text-sm font-semibold text-ink-heading">The message transport asked first</h2>
            <ol className="list-decimal pl-5 space-y-1 text-xs text-ink-body">
                {WHAT_NAMING_DOES.map((line) => <li key={line}>{line}</li>)}
            </ol>
            <p className="text-xs text-ink-body" data-testid="message-transport-current">
                {chosen === null
                    ? "This browser names no transport, so they are asked in their order."
                    : registered
                        ? `This browser asks ${chosen} first.`
                        : `This browser names ${chosen}, which no transport here is registered under, so the transports are asked in their order.`}
            </p>
            <fieldset className="space-y-1">
                <legend className="sr-only">Transport asked first</legend>
                <label className="flex items-center gap-2 text-xs text-ink-body cursor-pointer">
                    {/* Raw: a radio, which the Input primitive does not model. */}
                    <input
                        type="radio"
                        name="message-transport"
                        checked={chosen === null}
                        onChange={() => name(null)}
                        data-testid="message-transport-none"
                        className="accent-accent"
                    />
                    <span>None: ask them in their order</span>
                </label>
                {roles.map((role) => (
                    <label key={role} className="flex items-center gap-2 text-xs text-ink-body cursor-pointer">
                        <input
                            type="radio"
                            name="message-transport"
                            checked={chosen === role}
                            onChange={() => name(role)}
                            data-testid={`message-transport-${role}`}
                            className="accent-accent"
                        />
                        <span className="font-mono">{role}</span>
                    </label>
                ))}
            </fieldset>
            {refused && (
                <p className="text-xs text-error-fg" data-testid="message-transport-refused">
                    {STORAGE_REFUSED_SETTING}
                </p>
            )}
        </Card>
    );
}
