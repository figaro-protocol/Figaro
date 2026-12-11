"use client";

/**
 * MemberEditAssemblies — re-uses the wizard's assemblies form to
 * edit the registered member's `processBindings`. Routes from
 * the `/members` manage-list "Assemblies" row.
 *
 * One-pin save sequence: re-pin the profile JSON with the updated
 * processBindings array, dispatch MembersRegistry.updateProfile.
 *
 * Removing a process design (un-checking it in the multi-select) is
 * handled by the form's existing toggle. Un-checking every one empties the
 * seller side, which the form allows while the profile's buyer side names a
 * process design. A member with no seller side is still registered and still
 * listed; it is offered no order.
 */

import { MemberEditStep } from "@/components/members/MemberEditGate";
import type { ProcessBindingRecord } from "@/lib/registries/memberProfileMetadata";
import { OnboardingAssembliesForm } from "@/components/members/OnboardingAssembliesForm";

export function MemberEditAssemblies() {
    return (
        // The buyer side is seeded too: the form reads it to tell whether an
        // empty seller side would leave the profile with no side.
        <MemberEditStep seed={(existingProfile, update) => update({
            assemblies: existingProfile.processBindings ?? [],
            buyerProcessDesigns: existingProfile.buyerProcessDesigns ?? [],
        })}>
            {(editor, chrome) => (
                <OnboardingAssembliesForm
                    {...chrome}
                    // Saving an empty array clears the seller side; the hook's merge keeps
                    // the field present-but-empty.
                    onSave={(bindings: ProcessBindingRecord[]) => editor.updater.save({ processBindings: bindings })}
                />
            )}
        </MemberEditStep>
    );
}
