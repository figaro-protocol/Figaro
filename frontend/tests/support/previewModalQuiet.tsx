/** `AgreementPreviewModal` with its chrome a plain div and the agreement's review a stub: what the modal itself shows is under test. */
import React from "react";
import { vi } from "vitest";
import "./plainModalChrome";

vi.mock("@/components/runtime/AgreementReview", () => ({ AgreementReview: () => <div data-testid="review-stub" /> }));
