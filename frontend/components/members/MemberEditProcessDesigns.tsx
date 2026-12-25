"use client";

/**
 * MemberEditProcessDesigns — re-uses the wizard's process designs form to
 * edit the registered member's `processDesignBindings`. Routes from
 * the `/members` manage-list "Process designs" row.
 *
 * One-pin save sequence: re-pin the profile JSON with the updated
 * processDesignBindings array, dispatch MembersRegistry.updateProfile.
 *
 * Removing a process design (un-checking it in the multi-select) is
 * handled by the form's existing toggle. Un-checking every one empties the
 * seller side, which the form allows while the profile's buyer side names a
 * process design. A member with no seller side is still registered and still
 * listed; it is offered no order.
 */

import { MemberEditStep } from "@/components/members/MemberEditGate";
import type { ProcessDesignBindingRecord } from "@/lib/registries/memberProfileMetadata";
import { OnboardingProcessDesignsForm } from "@/components/members/OnboardingProcessDesignsForm";

export function MemberEditProcessDesigns() {
    return (
        // The buyer side is seeded too: the form reads it to tell whether an
        // empty seller side would leave the profile with no side.
        <MemberEditStep seed={(existingProfile, update) => update({
            processDesignBindings: existingProfile.processDesignBindings ?? [],
            buyerProcessDesigns: existingProfile.buyerProcessDesigns ?? [],
        })}>
            {(editor, chrome) => (
                <OnboardingProcessDesignsForm
                    {...chrome}
                    // Saving an empty array clears the seller side; the hook's merge keeps
                    // the field present-but-empty.
                    onSave={(bindings: ProcessDesignBindingRecord[]) => editor.updater.save({ processDesignBindings: bindings })}
                />
            )}
        </MemberEditStep>
    );
}
