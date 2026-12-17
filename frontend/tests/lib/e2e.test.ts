import { afterEach, describe, expect, it } from "vitest";

import {
    getE2EModeFromSearchParams,
    getE2EModeSession,
    isE2EDevnetSession,
    isE2ELinksOnlySession,
    isE2EMockSession,
} from "@/lib/shared/e2e";

describe("shared e2e helpers", () => {
    const originalHref = window.location.href;

    afterEach(() => {
        window.history.replaceState({}, "", originalHref);
    });

    it("parses known modes from search params", () => {
        expect(getE2EModeFromSearchParams("?e2e=mock")).toBe("mock");
        expect(getE2EModeFromSearchParams("?e2e=devnet")).toBe("devnet");
        expect(getE2EModeFromSearchParams("?foo=bar")).toBeNull();
    });

    it("reads mock and devnet modes from the browser session", () => {
        window.history.replaceState({}, "", "/orders?e2e=mock");
        expect(getE2EModeSession()).toBe("mock");
        expect(isE2EMockSession()).toBe(true);
        expect(isE2EDevnetSession()).toBe(false);

        window.history.replaceState({}, "", "/orders?e2e=devnet");
        expect(getE2EModeSession()).toBe("devnet");
        expect(isE2EMockSession()).toBe(false);
        expect(isE2EDevnetSession()).toBe(true);
    });

    it("a devnet session opened with no channel stays links-only across navigations; outside a devnet session it never is", () => {
        window.sessionStorage.clear();
        window.history.replaceState({}, "", "/sign?e2e=devnet&e2e-channel=none");
        expect(isE2ELinksOnlySession()).toBe(true);
        // A later page of the same tab carries neither parameter.
        window.history.replaceState({}, "", "/orders/view");
        expect(isE2ELinksOnlySession()).toBe(true);
        // Another value names a channel: not links-only.
        window.history.replaceState({}, "", "/orders?e2e=devnet&e2e-channel=bus");
        expect(isE2ELinksOnlySession()).toBe(false);
        window.history.replaceState({}, "", "/orders?e2e=mock&e2e-channel=none");
        expect(isE2ELinksOnlySession()).toBe(false);
        window.sessionStorage.clear();
    });
});
