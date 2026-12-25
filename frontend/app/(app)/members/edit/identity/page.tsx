import type { Metadata } from "next";
import { withOg } from "@/lib/shared/pageMetadata";
import { EditPageShell } from "@/components/shared/EditPageShell";
import { MemberEditProfile } from "@/components/members/MemberEditProfile";

export const metadata: Metadata = withOg({
    title: "Edit profile — Figaro",
    description: "Update the on-chain member-profile metadata pointer. Re-pins the profile JSON to IPFS and calls MembersRegistry.updateProfile; the stake is not touched.",
});

export default function EditProfilePage() {
    return (
        <EditPageShell
            title="Edit profile."
            lead={<>
                Update identity, branding, accepted tokens, default-pricing token, location. On save, a new profile JSON is pinned to IPFS and the on-chain metadataURI is updated via <code>updateProfile</code>. Stake and lock period are unaffected.
            </>}
        >
            <MemberEditProfile />
        </EditPageShell>
    );
}
