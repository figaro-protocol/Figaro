import type { Metadata } from "next";
import { withOg } from "@/lib/shared/pageMetadata";
import { EditPageShell } from "@/components/shared/EditPageShell";
import { MemberEditCatalog } from "@/components/members/MemberEditCatalog";

export const metadata: Metadata = withOg({
    title: "Edit catalog — Figaro",
    description: "Update the pinned catalog document. Re-pins items to IPFS, then re-pins the member profile pointing at the new catalog CID, then dispatches MembersRegistry.updateProfile.",
});

export default function EditCatalogPage() {
    return (
        <EditPageShell
            title="Edit catalog."
            lead={<>
                Add, remove, or update items. Saving pins a new catalog document, then a new profile document pointing at it, then dispatches <code>updateProfile</code>. Two pins, one transaction. Stake and lock period are unaffected.
            </>}
        >
            <MemberEditCatalog />
        </EditPageShell>
    );
}
