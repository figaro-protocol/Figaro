import { describe, expect, it, vi, beforeAll } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { ProfileClauseValues } from "@/components/members/ProfileClauseValues";
import { keyOf, primeClauseSpecs } from "../lib/primeClauseSpecs";

/**
 * The profile-authored clause values are the member's master data the member's
 * BOUND process designs read at checkout. The beta panel's caterer met every
 * registered clause's profile fields, marked required, on the Identity step
 * before anything was bound. Two rules, both asserted here: the section is
 * scoped to the clauses the caller names (the bound process designs' composition),
 * and no field carries a required mark — a seller authors what applies.
 */

vi.mock("@/lib/registries/useClauseSpecs", () => ({ useClauseSpecs: () => ({ version: 1 }) }));

beforeAll(async () => {
    await primeClauseSpecs(["figaro-dimweight", "figaro-credential", "figaro-commerce"]);
});

describe("ProfileClauseValues", () => {
    it("renders only the profile fields of the clauses in scope", () => {
        render(<ProfileClauseValues values={{}} onChange={vi.fn()} clauseKeys={[keyOf("figaro-dimweight"), keyOf("figaro-commerce")]} />);
        expect(screen.getByTestId(`profile-clause-${keyOf("figaro-dimweight")}`)).toBeTruthy();
        expect(screen.queryByTestId(`profile-clause-${keyOf("figaro-credential")}`)).toBeNull();
    });

    it("renders nothing when no clause in scope declares profile fields", () => {
        const { container } = render(<ProfileClauseValues values={{}} onChange={vi.fn()} clauseKeys={[keyOf("figaro-commerce")]} />);
        expect(container.querySelector('[data-testid="profile-clauses"]')).toBeNull();
    });

    it("renders every profile-sourced clause when no scope is given", () => {
        render(<ProfileClauseValues values={{}} onChange={vi.fn()} />);
        expect(screen.getByTestId(`profile-clause-${keyOf("figaro-dimweight")}`)).toBeTruthy();
        expect(screen.getByTestId(`profile-clause-${keyOf("figaro-credential")}`)).toBeTruthy();
    });

    it("marks no field required — the checkout obligation is not the seller's", () => {
        const { container } = render(<ProfileClauseValues values={{}} onChange={vi.fn()} />);
        expect(container.querySelector('[data-testid$="-required"]')).toBeNull();
    });
});

// What the section hands up is the whole map the profile publishes: the edited
// clause's values beside every other clause's, keyed by clause key.
describe("ProfileClauseValues — what an edit hands up", () => {
    // Read once the specs are loaded (`beforeAll` above runs after this body).
    let DIM: string;
    let CRED: string;
    let STANDING: Record<string, Record<string, unknown>>;
    beforeAll(() => {
        DIM = keyOf("figaro-dimweight");
        CRED = keyOf("figaro-credential");
        STANDING = { [DIM]: { divisor: 5000 } };
    });

    it("a value typed under one clause is handed up beside the other clause's standing values", () => {
        const onChange = vi.fn();
        render(<ProfileClauseValues values={STANDING} onChange={onChange} />);
        fireEvent.change(screen.getByTestId(`profile-clause-${CRED}-credentialId`), { target: { value: "LIC-42" } });
        expect(onChange.mock.calls).toEqual([[{ [DIM]: { divisor: 5000 }, [CRED]: { credentialId: "LIC-42" } }]]);
        // The map handed in is not changed in place.
        expect(STANDING).toEqual({ [DIM]: { divisor: 5000 } });
    });

    it("a second field of the same clause joins the first under that clause's key", () => {
        const onChange = vi.fn();
        render(<ProfileClauseValues values={{ [CRED]: { credentialId: "LIC-42" } }} onChange={onChange} />);
        fireEvent.change(screen.getByTestId(`profile-clause-${CRED}-credentialTitle`), { target: { value: "Food handler" } });
        expect(onChange.mock.calls).toEqual([[{ [CRED]: { credentialId: "LIC-42", credentialTitle: "Food handler" } }]]);
    });

    it("clearing a clause's only value removes the clause's key, and leaves the other clause", () => {
        const onChange = vi.fn();
        render(<ProfileClauseValues values={{ ...STANDING, [CRED]: { credentialId: "LIC-42" } }} onChange={onChange} />);
        fireEvent.change(screen.getByTestId(`profile-clause-${CRED}-credentialId`), { target: { value: "" } });
        expect(onChange.mock.calls).toEqual([[{ [DIM]: { divisor: 5000 } }]]);
    });
});
