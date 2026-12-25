/**
 * OnboardingAgentsForm — a profile's agent services are an open set of
 * transports. A transport the profile declares beyond the form's hinted ones
 * renders as its own field, and the member can add a transport by name.
 */
import React from "react";
import { describe, expect, it, vi } from "vitest";
import "../support/mounted";
import "../support/plainLinks";
import { WALLET } from "../support/parties";
import { wizardDraft } from "../support/onboardingDraft";
import { fireEvent, render, screen } from "@testing-library/react";

const update = vi.fn();

vi.mock("wagmi", async () => (await import("../support/wagmiMock")).wagmiMock({ address: () => WALLET }));
const STATE = { services: { mcp: "https://agent.example.com/mcp", nostr: "wss://relay.example.com" } };
vi.mock("@/lib/registries/onboardingState", async () => (await import("../support/onboardingDraft")).onboardingStateAloneMock(() => wizardDraft(STATE, WALLET, update)));

import { OnboardingAgentsForm } from "@/components/members/OnboardingAgentsForm";

describe("OnboardingAgentsForm — every declared transport, none dropped", () => {
    it("renders a field for a transport outside the hinted ones, holding its endpoint", () => {
        render(<OnboardingAgentsForm />);
        expect(screen.getByLabelText("nostr")).toHaveValue("wss://relay.example.com");
        expect(screen.getByLabelText("MCP endpoint")).toHaveValue("https://agent.example.com/mcp");
    });

    it("adds a transport the member names", () => {
        render(<OnboardingAgentsForm />);
        fireEvent.change(screen.getByLabelText("Another transport"), { target: { value: "xmtp" } });
        fireEvent.click(screen.getByRole("button", { name: "Add transport" }));
        fireEvent.change(screen.getByLabelText("xmtp"), { target: { value: "0xabc" } });
        expect(update).toHaveBeenLastCalledWith({
            services: { mcp: "https://agent.example.com/mcp", nostr: "wss://relay.example.com", xmtp: "0xabc" },
        });
    });
});
