/**
 * `AgreementPreviewModal` with its chrome a plain div and the agreement's review a stub: what the modal itself shows is under test.
 * `previewModal(intent, props)` is the modal over an empty commitment and no agreement, with the props a test gives.
 */
import React from "react";
import { vi } from "vitest";
import "./plainModalChrome";
import { AgreementPreviewModal } from "@/components/runtime/AgreementPreviewModal";

vi.mock("@/components/runtime/AgreementReview", () => ({ AgreementReview: () => <div data-testid="review-stub" /> }));

export const previewModal = (intent: "sign" | "commit", props: Partial<React.ComponentProps<typeof AgreementPreviewModal>> = {}) => (
    <AgreementPreviewModal commitment={{} as never} agreement={null} intent={intent} onConfirm={() => {}} onCancel={() => {}} {...props} />
);
