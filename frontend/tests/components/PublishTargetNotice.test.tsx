/**
 * PublishTargetNotice — the one line a publishing page shows when this browser
 * cannot publish (no IPFS node and no pinning service set, or a service that
 * pins addresses with no node beside it), with the offer of the setting;
 * nothing once it can.
 */
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { PublishTargetNotice } from "@/components/shared/PublishTargetNotice";
import { ADDRESS_SERVICE_NEEDS_NODE_LINE, NO_PUBLISH_TARGET_LINE } from "@/lib/shared/ipfsService";
import { clearUserEndpoints, setUserEndpoints } from "../support/browserState";

beforeEach(() => {
    vi.stubEnv("NEXT_PUBLIC_IPFS_API_URL", "");
});
afterEach(() => {
    vi.unstubAllEnvs();
    clearUserEndpoints();
});

describe("PublishTargetNotice", () => {
    it("with no node and no service set, says so in one line and offers the setting", () => {
        render(<PublishTargetNotice />);
        const notice = screen.getByTestId("publish-target-notice");
        expect(notice.textContent).toBe(`${NO_PUBLISH_TARGET_LINE} Set one.`);
        expect(screen.getByRole("link", { name: "Set one" }).getAttribute("href")).toBe("/endpoints");
    });

    it("with the user's own node set, renders nothing", () => {
        setUserEndpoints({ ipfsApiUrl: "http://my-node:5001" });
        const { container } = render(<PublishTargetNotice />);
        expect(container.textContent).toBe("");
    });

    it("with a pinning service and its token set, renders nothing", () => {
        setUserEndpoints({ pinServiceUrl: "https://pins.example.com", pinServiceToken: "user-token" });
        const { container } = render(<PublishTargetNotice />);
        expect(container.textContent).toBe("");
    });

    it("with a service that pins addresses and no node, says it needs a node and offers the setting", () => {
        setUserEndpoints({ pinServiceUrl: "https://psa.example.net", pinServiceToken: "t", pinServiceInterface: "pinning-service-api" });
        render(<PublishTargetNotice />);
        expect(screen.getByTestId("publish-target-notice").textContent).toBe(`${ADDRESS_SERVICE_NEEDS_NODE_LINE} Set one.`);
    });
});
