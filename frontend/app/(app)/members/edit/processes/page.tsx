import type { Metadata } from "next";
import { withOg } from "@/lib/shared/pageMetadata";
import { MemberEditAssemblies } from "@/components/members/MemberEditAssemblies";

export const metadata: Metadata = withOg({
    title: "Edit what you sell through — Figaro",
    description: "Pick which process designs the wallet participates in. Re-pins the profile JSON with the updated processBindings array, then dispatches MembersRegistry.updateProfile.",
});

export default function EditAssembliesPage() {
    return (
        <section className="container mx-auto px-6 pt-24 pb-24 max-w-2xl space-y-10">
            <div>
                <h1 className="text-heading-h1 text-ink-heading mb-4">
                    Edit what you sell through.
                </h1>
                <p className="text-body-lead text-ink-body">
                    Toggle which process designs your wallet participates in. Saving re-pins the profile JSON with the updated bindings and dispatches <code>updateProfile</code>. A member with no bindings is still registered on-chain — the process designs just don&apos;t surface to process-design-scoped discovery.
                </p>
            </div>
            <MemberEditAssemblies />
        </section>
    );
}
