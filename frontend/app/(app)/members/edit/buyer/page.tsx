import type { Metadata } from "next";
import { withOg } from "@/lib/shared/pageMetadata";
import { EditPageShell } from "@/components/shared/EditPageShell";
import { MemberEditBuyer } from "@/components/members/MemberEditBuyer";

export const metadata: Metadata = withOg({
    title: "Edit what you buy through — Figaro",
    description: "Subscribe the process designs the wallet buys through and choose which of its data it offers for sale. Re-pins the profile JSON, then dispatches MembersRegistry.updateProfile.",
});

export default function EditBuyerPage() {
    return (
        <EditPageShell
            title="Edit what you buy through."
            lead={<>
                Toggle which process designs your wallet buys through and which of
                the data those trades co-produce you offer for sale. Saving
                re-pins the profile JSON and dispatches <code>updateProfile</code>.
                Prices live in your catalog.
            </>}
        >
            <MemberEditBuyer />
        </EditPageShell>
    );
}
