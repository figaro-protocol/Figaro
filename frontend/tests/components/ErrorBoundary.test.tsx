/**
 * The root layout's error boundary (`components/shared/ErrorBoundary.tsx`):
 * when a child throws while rendering, the visitor sees the error's message
 * and a way to try again, never a blank page.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { ErrorBoundary } from "@/components/shared/ErrorBoundary";

/** What the child throws on its next render; `undefined` when it renders. */
let failure: { thrown: unknown } | undefined;

function Child() {
    if (failure) throw failure.thrown;
    return <p>the page</p>;
}

let logged: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
    failure = undefined;
    // React and the boundary both report the error on the console.
    logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(() => {
    logged.mockRestore();
});

describe("ErrorBoundary", () => {
    it("shows its children while none throws", () => {
        render(<ErrorBoundary fallback={<p>the fallback</p>}><Child /></ErrorBoundary>);
        expect(screen.getByText("the page")).toBeInTheDocument();
        expect(screen.queryByText("the fallback")).toBeNull();
        expect(screen.queryByText("Something went wrong")).toBeNull();
    });

    it("shows the heading and the error's message in place of a child that throws", () => {
        failure = { thrown: new Error("the registry did not answer") };
        render(<ErrorBoundary><Child /></ErrorBoundary>);
        expect(screen.getByRole("heading", { name: "Something went wrong" })).toBeInTheDocument();
        expect(screen.getByText("the registry did not answer")).toBeInTheDocument();
        expect(screen.queryByText("the page")).toBeNull();
    });

    it("reports the caught error on the console, under its own name", () => {
        const error = new Error("the registry did not answer");
        failure = { thrown: error };
        render(<ErrorBoundary><Child /></ErrorBoundary>);
        const own = logged.mock.calls.find((call: unknown[]) => call[0] === "[ErrorBoundary] Uncaught error:");
        expect(own?.[1]).toBe(error);
        expect(String(own?.[2])).toContain("Child");
    });

    it("shows the given fallback, and not its own words, when one is given", () => {
        failure = { thrown: new Error("the registry did not answer") };
        render(<ErrorBoundary fallback={<p>the fallback</p>}><Child /></ErrorBoundary>);
        expect(screen.getByText("the fallback")).toBeInTheDocument();
        expect(screen.queryByText("Something went wrong")).toBeNull();
        expect(screen.queryByText("the registry did not answer")).toBeNull();
    });

    it("Try again renders the children again once they no longer throw", () => {
        failure = { thrown: new Error("the registry did not answer") };
        render(<ErrorBoundary><Child /></ErrorBoundary>);
        failure = undefined;
        fireEvent.click(screen.getByRole("button", { name: "Try again" }));
        expect(screen.getByText("the page")).toBeInTheDocument();
        expect(screen.queryByText("Something went wrong")).toBeNull();
    });

    it("Try again shows the error again while the child still throws", () => {
        failure = { thrown: new Error("first") };
        render(<ErrorBoundary><Child /></ErrorBoundary>);
        failure = { thrown: new Error("second") };
        fireEvent.click(screen.getByRole("button", { name: "Try again" }));
        expect(screen.getByText("second")).toBeInTheDocument();
        expect(screen.queryByText("first")).toBeNull();
    });
});
