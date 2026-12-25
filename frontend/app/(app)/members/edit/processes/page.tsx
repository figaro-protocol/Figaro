import type { Metadata } from "next";
import { withOg } from "@/lib/shared/pageMetadata";
import { EditPageShell } from "@/components/shared/EditPageShell";
import { MemberEditProcessDesigns } from "@/components/members/MemberEditProcessDesigns";

export const metadata: Metadata = withOg({
    title: "Edit what you sell through — Figaro",
    description: "Pick which process designs the wallet participates in. Re-pins the profile JSON with the updated processDesignBindings array, then dispatches MembersRegistry.updateProfile.",
});

export default function EditProcessDesignsPage() {
    return (
        <EditPageShell
            title="Edit what you sell through."
            lead={<>
                Toggle which process designs your wallet participates in. Saving re-pins the profile JSON with the updated bindings and dispatches <code>updateProfile</code>. A member with no bindings is still registered on-chain — the process designs just don&apos;t surface to process-design-scoped discovery.
            </>}
        >
            <MemberEditProcessDesigns />
        </EditPageShell>
    );
}
