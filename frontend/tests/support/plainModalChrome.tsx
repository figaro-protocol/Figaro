/** `ModalChrome` as a plain div holding the modal's content, under the test id the modal gives it. */
import React from "react";
import { vi } from "vitest";

vi.mock("@/components/ui/ModalChrome", () => ({
    ModalChrome: ({ children, ...rest }: { children: React.ReactNode; "data-testid"?: string }) => (
        <div data-testid={rest["data-testid"]}>{children}</div>
    ),
}));
