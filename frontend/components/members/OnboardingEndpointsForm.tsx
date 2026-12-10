"use client";

import { useState } from "react";
import Link from "@/components/shared/Link";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { OnboardingLoadingCard } from "@/components/members/OnboardingStepChrome";
import { HintedFieldList, type HintedFieldDef } from "@/components/ui/HintedFieldList";
import { FormField } from "@/components/ui/FormField";
import { Select } from "@/components/ui/Select";
import { DEFAULT_PIN_SERVICE_INTERFACE, pinServiceInterfaces } from "@/lib/shared/contentPublishers";
import { useMounted } from "@/lib/shared/useMounted";
import {
    readUserEndpoints,
    writeUserEndpoints,
    type UserEndpointOverrides,
} from "@/lib/shared/userEndpoints";

/**
 * The member's own infrastructure endpoints — every participant runs and
 * pays for their own services, because a protocol with no revenue, no
 * expenses, and no legal entity cannot run them for anyone. Stored in THIS
 * BROWSER only (device configuration, `userEndpoints`): never pinned,
 * never published, not part of the profile — which is why the review step
 * does not list them. Leave a field empty to use this deployment's default
 * (on devnet: the local stand-ins). Publishing has no deployment default on a
 * public build: the IPFS node, or a pinning service with the user's own token,
 * is where this browser pins, and with neither set it publishes nothing. The
 * user picks the interface its service speaks from the interfaces registered
 * in `contentPublishers.ts`; each option says what that interface needs.
 *
 * Used by the onboarding wizard step (`/members/endpoints`, save & continue)
 * and by `/endpoints` (save in place), the route any visitor reaches with no
 * wallet and no registration, linked from the footer of every page that loads
 * a wallet.
 */
const FIELDS: HintedFieldDef<
    "ipfsApiUrl" | "pinServiceUrl" | "ipfsGatewayUrl" | "rpcUrl" | "crossCheckRpcUrl" | "analystUrl"
>[] = [
    {
        key: "ipfsApiUrl",
        label: "IPFS node (API)",
        placeholder: "https://ipfs.example.com:5001",
        hint: "Your own node. Everything you publish — profile, catalog, clauses, process designs, evidence — pins here: you pay for it, you can erase it.",
    },
    {
        key: "pinServiceUrl",
        label: "Pinning service (API)",
        placeholder: "https://pinning.example.com",
        hint: "A pinning service you chose, reached with your token through the interface you pick. One that takes uploads serves when no node is set above; one that pins an address pins what your node provides. You pay for it, you can erase through it.",
    },
    {
        key: "ipfsGatewayUrl",
        label: "IPFS gateway",
        placeholder: "https://gateway.example.com",
        hint: "The gateway this browser reads pinned content through.",
    },
    {
        key: "rpcUrl",
        label: "Chain RPC",
        placeholder: "https://rpc.example.com",
        hint: "Your own JSON-RPC provider — chain reads and writes go through it. Applies on the next reload.",
    },
    {
        key: "crossCheckRpcUrl",
        label: "Second chain RPC, to compare",
        placeholder: "https://another-rpc.example.com",
        hint: "Another JSON-RPC provider for the same chain. The data explorer asks it for the same order events over the same blocks and says whether the two return the same logs. Nothing is read from it in the place of the endpoint above, and it learns which blocks and contracts you read.",
    },
    {
        key: "analystUrl",
        label: "Analyst",
        placeholder: "https://analyst.example.com",
        hint: "An analyst you run over the public event data, asked free-form questions on the data explorer. Yours can also read the private substance you own or bought; unset means no prompt box, and the explorer's derived views still read straight from the chain.",
    },
];

/** Each token sits beside its endpoint; a secret, so it renders as one. */
const TOKEN_FIELDS: HintedFieldDef<"pinServiceToken" | "analystToken">[] = [
    {
        key: "pinServiceToken",
        label: "Pinning service token",
        placeholder: "your own token for the pinning service",
        hint: "Your account's token at the pinning service above. Sent only to that service, from this browser.",
    },
    {
        key: "analystToken",
        label: "Analyst token",
        placeholder: "the token your analyst wrote at start",
        hint: "Its prompt route asks for the bearer token the analyst writes to a file each time it starts. Sent only to the analyst endpoint above, never to this deployment's default.",
    },
];

export function OnboardingEndpointsForm({ nextHref }: { nextHref?: string }) {
    const mounted = useMounted();
    const router = useRouter();
    // Read from storage when the state is created. The server render reads
    // nothing (no storage), and the form renders only once mounted, so the
    // read never shows in a first paint the server did not render.
    const [form, setForm] = useState<Required<Pick<UserEndpointOverrides, "ipfsApiUrl" | "pinServiceUrl" | "pinServiceToken" | "pinServiceInterface" | "ipfsGatewayUrl" | "rpcUrl" | "crossCheckRpcUrl" | "analystUrl" | "analystToken">>>(() => {
        const current = readUserEndpoints();
        return {
            ipfsApiUrl: current.ipfsApiUrl ?? "",
            pinServiceUrl: current.pinServiceUrl ?? "",
            pinServiceToken: current.pinServiceToken ?? "",
            pinServiceInterface: current.pinServiceInterface ?? DEFAULT_PIN_SERVICE_INTERFACE,
            ipfsGatewayUrl: current.ipfsGatewayUrl ?? "",
            rpcUrl: current.rpcUrl ?? "",
            crossCheckRpcUrl: current.crossCheckRpcUrl ?? "",
            analystUrl: current.analystUrl ?? "",
            analystToken: current.analystToken ?? "",
        };
    });
    const [saved, setSaved] = useState(false);

    function handleSave(e: React.FormEvent) {
        e.preventDefault();
        const current = readUserEndpoints();
        writeUserEndpoints({ ...current, ...form });
        setSaved(true);
        if (nextHref) router.push(nextHref);
    }

    if (!mounted) {
        return <OnboardingLoadingCard />;
    }

    return (
        <form onSubmit={handleSave} className="space-y-8">
            <Card className="p-6 space-y-6">
                <HintedFieldList
                    fields={FIELDS}
                    idPrefix="endpoints"
                    inputType="url"
                    hintClassName="text-ink-muted"
                    withTestIds
                    value={(key) => form[key]}
                    onChange={(key, value) => setForm((prev) => ({ ...prev, [key]: value }))}
                />
                <HintedFieldList
                    fields={TOKEN_FIELDS}
                    idPrefix="endpoints"
                    inputType="password"
                    hintClassName="text-ink-muted"
                    withTestIds
                    value={(key) => form[key]}
                    onChange={(key, value) => setForm((prev) => ({ ...prev, [key]: value }))}
                />
                <FormField label="Pinning service interface" inputId="endpoints-pinServiceInterface">
                    <Select
                        id="endpoints-pinServiceInterface"
                        data-testid="endpoints-pinServiceInterface"
                        value={form.pinServiceInterface}
                        onChange={(e) => setForm((prev) => ({ ...prev, pinServiceInterface: e.target.value }))}
                    >
                        {pinServiceInterfaces().map(([name]) => (
                            <option key={name} value={name}>{name}</option>
                        ))}
                    </Select>
                    <p className="text-xs text-ink-muted mt-1" data-testid="endpoints-pinServiceInterface-hint">
                        {pinServiceInterfaces().find(([name]) => name === form.pinServiceInterface)?.[1].label
                            ?? "No publisher is registered for this interface in this browser."}
                    </p>
                </FormField>
                <p className="text-xs text-ink-muted">
                    Stored in this browser only &mdash; never pinned, never published.
                    Empty fields use this deployment&apos;s defaults.
                </p>
            </Card>
            <div className="flex flex-wrap items-center gap-4">
                <Button type="submit" data-testid="endpoints-save">
                    {nextHref ? "Next \u2192" : "Save"}
                </Button>
                {nextHref && (
                    <Link href={nextHref} className="text-sm text-ink-muted hover:underline">
                        Skip &mdash; use the defaults
                    </Link>
                )}
                {saved && !nextHref && (
                    <span className="text-sm text-ink-muted" data-testid="endpoints-saved">
                        Saved.
                    </span>
                )}
            </div>
        </form>
    );
}
