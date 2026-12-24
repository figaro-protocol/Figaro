import type { Metadata } from "next";
import { withOg } from "@/lib/shared/pageMetadata";
import { EditPageShell } from "@/components/shared/EditPageShell";
import { MemberEditAgents } from "@/components/members/MemberEditAgents";

export const metadata: Metadata = withOg({
    title: "Edit agent endpoints — Figaro",
    description: "Set or clear ERC-8004-compatible service endpoints (mcp / a2a / rest / did:web / ENS). Re-pins the profile JSON with the updated services field, then dispatches MembersRegistry.updateProfile.",
});

export default function EditAgentsPage() {
    return (
        <EditPageShell
            title="Edit agent endpoints."
            lead={<>
                Optional ERC-8004-compatible endpoints for cross-protocol discoverability. Figaro doesn&apos;t depend on ERC-8004 — these are pure interop. Saving re-pins the profile and dispatches <code>updateProfile</code>; clearing every field strips the <code>services</code> object from the profile entirely.
            </>}
            moreLead={<>
                Your sealing key is made and published here too: the key a party seals the orders it sends you to.
            </>}
        >
            <MemberEditAgents />
        </EditPageShell>
    );
}
