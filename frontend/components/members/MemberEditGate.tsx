"use client";

/**
 * MemberEditGate — renders the pre-form gate ladder computed by
 * `useMemberProfileEditor` (loading / redirecting / registry read /
 * IPFS fetch / seeding). A failed read says that the network could not be
 * read, and no form renders; a read with nothing to read renders nothing.
 * The `/members/edit/*` surfaces render this whenever the editor
 * hook reports a non-null `gate`.
 *
 * MemberEditStep is the one shape of a `/members/edit/*` surface that
 * re-uses a wizard-step form: it runs the editor with the surface's `seed`,
 * renders the gate while the editor is not ready, and otherwise hands the
 * editor and the edit-mode chrome (submit and back labels, the in-flight
 * state, the save error) to the surface's form (`MemberEditStepView`).
 */

import type { ReactNode } from "react";
import { Card } from "@/components/ui/Card";
import { NetworkReadFailedNotice } from "@/components/shared/NetworkReadFailedNotice";
import { GasCostLine } from "@/components/runtime/GasCostLine";
import {
    useMemberProfileEditor,
    type MemberEditGateState,
    type UseMemberProfileEditorOptions,
    type UseMemberProfileEditorResult,
} from "@/lib/registries/useMemberProfileEditor";
import type { OnboardingStepChromeProps } from "@/components/members/OnboardingStepChrome";

export function MemberEditGate({ gate }: { gate: MemberEditGateState }) {
    if (gate.kind === "failed") return <NetworkReadFailedNotice what="this profile" testId="member-edit-read-failed" />;
    if (gate.kind === "absent") return null;
    return <Card className="p-8 text-sm text-ink-muted">{gate.message}</Card>;
}

/** The chrome a wizard-step form takes in edit mode: save in place of next,
 *  cancel back to the manage list. */
type MemberEditChrome = Required<OnboardingStepChromeProps>;

function editChrome(editor: UseMemberProfileEditorResult): MemberEditChrome {
    return {
        submitLabel: "Save changes",
        backHref: "/members/manage",
        backLabel: "← Cancel",
        submitInFlight: editor.saveInFlight,
        externalError: editor.externalError,
    };
}

export function MemberEditStep({
    seed,
    children,
}: {
    seed: UseMemberProfileEditorOptions["seed"];
    children: (editor: UseMemberProfileEditorResult, chrome: MemberEditChrome) => ReactNode;
}) {
    const editor = useMemberProfileEditor({ seed });
    return <MemberEditStepView editor={editor}>{children}</MemberEditStepView>;
}

/** The body of a `/members/edit/*` surface for an editor already running: the
 *  gate while the editor is not ready, otherwise the surface's form and the
 *  update's gas cost. A surface that needs the editor itself (the catalog
 *  page reads a second document through it) runs the editor and renders this. */
export function MemberEditStepView({
    editor,
    className,
    children,
}: {
    editor: UseMemberProfileEditorResult;
    /** Wraps the form and the gas cost in one block of this class; none by default. */
    className?: string;
    children: (editor: UseMemberProfileEditorResult, chrome: MemberEditChrome) => ReactNode;
}) {
    if (editor.gate) {
        return <MemberEditGate gate={editor.gate} />;
    }
    const body = (
        <>
            {children(editor, editChrome(editor))}
            {/* The update's URI exists only once the save has pinned the
                profile: its gas cost shows from then, while the wallet asks. */}
            <GasCostLine call={editor.updater.sendingCall} testId="member-profile-update-gas-cost" />
        </>
    );
    return className ? <div className={className}>{body}</div> : body;
}
