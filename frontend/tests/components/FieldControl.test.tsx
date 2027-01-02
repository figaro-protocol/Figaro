/**
 * FieldControl format dispatch — the open format axis, UI half.
 *
 * A string field's declared `format` routes to a registered richer input
 * (`fieldFormatInputs`); an unregistered format falls back to the plain text
 * input. The geohash tenant's device affordance encodes the browser
 * geolocation reading into the field. No clause is named anywhere — the
 * dispatch key is the spec's own declaration.
 */
import { describe, expect, it, vi, afterEach } from "vitest";
import { render, screen, waitFor, cleanup, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
    resolveInputFormat,
    validateContent,
    parseClauseSpec,
    PUBLIC_GEOHASH_MAX_PRECISION,
    PRIVATE_GEOHASH_MAX_PRECISION,
    type FieldSpec,
} from "@figaro-protocol/sdk/clauses";
import { FieldControl } from "@/components/runtime/FieldControl";
import { authoredSpec } from "../lib/primeClauseSpecs";
import { encodeGeohash } from "@figaro-protocol/sdk/derive";
import { deviceAt } from "../support/browserState";

const geohashField: FieldSpec = {
    name: "origin",
    type: "string",
    required: true,
    pattern: "^[0123456789bcdefghjkmnpqrstuvwxyz]+$",
    format: "geohash",
};

/** The geolocation shape: a value-driven format that follows a sibling. */
const geocodeStandardField: FieldSpec = {
    name: "geocodeStandard", type: "string", required: true, default: "geohash",
};
const originByStandard: FieldSpec = {
    name: "origin", type: "string", required: true, formatFromField: "geocodeStandard",
    pattern: "^[0123456789bcdefghjkmnpqrstuvwxyz]+$",
};

afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
});

describe("FieldControl format dispatch", () => {
    it("routes format:'geohash' to the registered input (device affordance present)", () => {
        render(
            <FieldControl field={geohashField} value={undefined} onChange={() => {}} testId="f-geo" />,
        );
        expect(screen.getByTestId("f-geo")).toBeTruthy();
        expect(screen.getByTestId("f-geo-device")).toBeTruthy();
    });

    it("an unregistered (never-seen) format degrades to the plain text input", () => {
        const novel: FieldSpec = { name: "x", type: "string", required: true, format: "isbn" };
        render(<FieldControl field={novel} value={undefined} onChange={() => {}} testId="f-novel" />);
        const input = screen.getByTestId("f-novel");
        expect(input.tagName).toBe("INPUT");
        expect(screen.queryByTestId("f-novel-device")).toBeNull();
    });

    it("the device affordance encodes the browser geolocation into the field", async () => {
        const lat = 37.7749;
        const lon = -122.4194;
        deviceAt({ lat, lon });
        const onChange = vi.fn();
        render(
            <FieldControl field={geohashField} value={undefined} onChange={onChange} testId="f-geo" />,
        );
        await userEvent.click(screen.getByTestId("f-geo-device"));
        await waitFor(() => expect(onChange).toHaveBeenCalled());
        const committed = onChange.mock.calls.at(-1)![0] as string;
        // Device fill respects the public-surface cap — the field lands in
        // a pinned agreement, so it is neighborhood-grade.
        expect(committed).toBe(encodeGeohash(lat, lon, PUBLIC_GEOHASH_MAX_PRECISION));
        expect(committed).toMatch(/^[0123456789bcdefghjkmnpqrstuvwxyz]+$/);
    });

    it("a preset the surface passes is one more fill, under the same grain cap", async () => {
        const onChange = vi.fn();
        const fine = "9q8yyk8yu"; // door grade — beyond the public cap
        render(
            <FieldControl field={geohashField} value={undefined} onChange={onChange} testId="f-geo"
                presets={[{ label: "Use the seller's location", value: fine }]} />,
        );
        const preset = screen.getByTestId("f-geo-preset-0");
        expect(preset.textContent).toBe("Use the seller's location");
        await userEvent.click(preset);
        expect(onChange).toHaveBeenLastCalledWith(fine.slice(0, PUBLIC_GEOHASH_MAX_PRECISION));
    });

    it("no preset ⇒ no preset button (the plain and device paths are unchanged)", () => {
        render(<FieldControl field={geohashField} value={undefined} onChange={() => {}} testId="f-geo" />);
        expect(screen.queryByTestId("f-geo-preset-0")).toBeNull();
    });

    it("typing stays first-class — manual input propagates unchanged", async () => {
        const onChange = vi.fn();
        render(
            <FieldControl field={geohashField} value="" onChange={onChange} testId="f-geo" />,
        );
        await userEvent.type(screen.getByTestId("f-geo"), "9");
        expect(onChange).toHaveBeenLastCalledWith("9");
    });
});

// Value-driven format (formatFromField): a field's input follows the committed
// value of a sibling (geolocation's origin/destination follow geocodeStandard),
// and the geohash grain cap is keyed on the field's disposition.
describe("FieldControl shown name", () => {
    it("a yes-or-no field is named by its spec's label, as every other field is", () => {
        render(<FieldControl field={{ name: "coldChain", type: "boolean", required: false, label: "Kept cold" }} value={undefined} onChange={() => {}} testId="f" />);
        expect(screen.getByLabelText("Kept cold")).toBe(screen.getByTestId("f"));
    });
});

describe("FieldControl value-driven format + disposition grain cap", () => {
    // The checkout resolves a field's format with the SDK's `resolveInputFormat` and hands it
    // to the control as `resolvedFormat`; the control shows the input of that format.
    it.each([
        ["the sibling's live value", { geocodeStandard: "geohash" }, true],
        ["the sibling's default, with no live value", {}, true],
        ["a standard with no registered input, from the sibling's live value", { geocodeStandard: "iso3166-1" }, false],
    ] as const)("the format resolved from %s decides the input the control shows", (_why, siblingValues, geohashInput) => {
        const resolvedFormat = resolveInputFormat(originByStandard, [geocodeStandardField, originByStandard], siblingValues);
        render(<FieldControl field={originByStandard} value={undefined} onChange={() => {}} testId="f-r" resolvedFormat={resolvedFormat} />);
        expect(screen.queryByTestId("f-r-device") !== null).toBe(geohashInput);
        expect(screen.getByTestId("f-r")).toBeTruthy();
    });

    it("routes origin to the geohash input when the committed standard is geohash", () => {
        render(
            <FieldControl field={originByStandard} value={undefined} onChange={() => {}}
                testId="f-o" resolvedFormat="geohash" />,
        );
        expect(screen.getByTestId("f-o-device")).toBeTruthy();
    });

    it("degrades origin to plain text for a standard with no registered input", () => {
        render(
            <FieldControl field={originByStandard} value={undefined} onChange={() => {}}
                testId="f-o" resolvedFormat="iso3166-1" />,
        );
        expect(screen.getByTestId("f-o").tagName).toBe("INPUT");
        expect(screen.queryByTestId("f-o-device")).toBeNull();
    });

    it("PUBLIC geo device-fill is coarse; PRIVATE geo device-fill is fine", async () => {
        const lat = 37.7749, lon = -122.4194;
        deviceAt({ lat, lon });

        const pub = vi.fn();
        const { unmount } = render(
            <FieldControl field={{ ...originByStandard, disposition: "public" }} value={undefined}
                onChange={pub} testId="f-pub" resolvedFormat="geohash" />,
        );
        await userEvent.click(screen.getByTestId("f-pub-device"));
        await waitFor(() => expect(pub).toHaveBeenCalled());
        expect(pub.mock.calls.at(-1)![0]).toBe(encodeGeohash(lat, lon, PUBLIC_GEOHASH_MAX_PRECISION));
        unmount();

        const priv = vi.fn();
        render(
            <FieldControl field={{ ...originByStandard, disposition: "private" }} value={undefined}
                onChange={priv} testId="f-priv" resolvedFormat="geohash" />,
        );
        await userEvent.click(screen.getByTestId("f-priv-device"));
        await waitFor(() => expect(priv).toHaveBeenCalled());
        const fine = priv.mock.calls.at(-1)![0] as string;
        expect(fine).toBe(encodeGeohash(lat, lon, PRIVATE_GEOHASH_MAX_PRECISION));
        expect(fine.length).toBe(PRIVATE_GEOHASH_MAX_PRECISION);
    });
});

// The canonical geolocation spec, read as the checkout reads it: its two public
// codes follow the standard's default (geohash), and a door-grade geohash a
// party types is committed at the neighborhood cell. The cap is the SDK's
// (`@figaro-protocol/sdk/clauses`): the form truncates to it, and the SDK's
// content validation refuses a value past it. The spec's `maxLength` is wider.
describe("the geolocation spec's public codes, as this checkout writes them", () => {
    const spec = authoredSpec("figaro-geolocation") as { fields: FieldSpec[] };

    it.each(["origin", "destination"])(
        "a door-grade geohash typed into the public %s is committed at six characters",
        (name) => {
            const field = spec.fields.find((f) => f.name === name)!;
            expect(field.disposition).toBe("public");
            const format = resolveInputFormat(field, spec.fields, {});
            expect(format).toBe("geohash");
            const onChange = vi.fn();
            render(
                <FieldControl field={field} value="" onChange={onChange} testId="f-geo-spec" resolvedFormat={format} />,
            );
            fireEvent.change(screen.getByTestId("f-geo-spec"), { target: { value: "dr5regw3p" } });
            expect(onChange).toHaveBeenLastCalledWith("dr5reg");
            expect((onChange.mock.calls.at(-1)![0] as string).length).toBe(PUBLIC_GEOHASH_MAX_PRECISION);
        },
    );

    it("what the form commits passes the SDK's validation, and the door-grade string the party typed does not", () => {
        const parsed = parseClauseSpec(spec);
        if (!parsed.ok) throw new Error("spec failed to parse");
        const field = spec.fields.find((f) => f.name === "origin")!;
        const onChange = vi.fn();
        render(<FieldControl field={field} value="" onChange={onChange} testId="f-geo-commit" resolvedFormat="geohash" />);
        const typed = "dr5regw3p";
        fireEvent.change(screen.getByTestId("f-geo-commit"), { target: { value: typed } });
        const committed = onChange.mock.calls.at(-1)![0] as string;
        const content = (origin: string) => ({ geocodeStandard: "geohash", origin, destination: "9q8yyk" });
        expect(committed).not.toBe(typed);
        expect(validateContent(content(committed), parsed.spec).ok).toBe(true);
        expect(validateContent(content(typed), parsed.spec).ok).toBe(false);
    });
});

// Spec-declared constraints surface AT the input (display-only guidance —
// the off-chain validation sign gate stays the enforcement), and the field's own
// description is visible at the design-time authoring moment. All read from
// the spec; no clause is named.
describe("FieldControl constraint guidance", () => {
    const lawField: FieldSpec = {
        name: "applicableLaw",
        type: "string",
        required: true,
        pattern: "^[A-Za-z][A-Za-z0-9-]{1,15}$",
        maxLength: 16,
        minLength: 2,
        description: "Conventionally an ISO 3166-1 alpha-2 country code.",
    };

    it("a pattern-violating value shows the constraint error as the party types", () => {
        // Within the length bounds but violating the pattern (spaces + '!').
        render(
            <FieldControl field={lawField} value="New York!!" onChange={() => {}} testId="f-law" />,
        );
        const alert = screen.getByTestId("f-law-constraint");
        expect(alert.textContent).toMatch(/does not match pattern/);
    });

    it("a value past its pattern's work budget reads as too long, not as a format mismatch", () => {
        // Expanded size 4,096: the budget runs at most 1,024 characters.
        const wide: FieldSpec = { name: "wide", type: "string", required: true, pattern: "(?:a{0,31}){64}" };
        render(<FieldControl field={wide} value={"a".repeat(1025)} onChange={() => {}} testId="f-wide" />);
        const alert = screen.getByTestId("f-wide-constraint");
        expect(alert.textContent).toMatch(/too long for pattern/);
        expect(alert.textContent).not.toMatch(/does not match/);
    });

    // What the sign gate refuses for one field, the form says as it is typed.
    it.each<[string, FieldSpec, unknown, RegExp]>([
        ["a lone surrogate under no pattern", { name: "note", type: "string", required: true }, "\ud800", /lone UTF-16 surrogate/],
        ["an integer above max", { name: "count", type: "integer", required: true, max: 10 }, 11, /above max 10/],
        ["a value that is not of its declared format", { name: "to", type: "string", required: true, format: "address-hex" }, "0x12", /format address-hex/],
    ])("%s shows the sign gate's refusal", (_what, field, value, refusal) => {
        render(<FieldControl field={field} value={value} onChange={() => {}} testId="f-gate" mode="runtime" />);
        expect(screen.getByTestId("f-gate-constraint").textContent).toMatch(refusal);
    });

    it("does not hold a value against its static format's grain while the sibling that names the format is unknown here", () => {
        const origin: FieldSpec = { name: "origin", type: "string", required: true, format: "geohash", formatFromField: "standard" };
        render(<FieldControl field={origin} value="85283473fffffff" onChange={() => {}} testId="f-origin" mode="runtime" />);
        expect(screen.queryByTestId("f-origin-constraint")).toBeNull();
    });

    it("a conforming value shows no constraint error", () => {
        render(<FieldControl field={lawField} value="US-NY" onChange={() => {}} testId="f-law2" />);
        expect(screen.queryByTestId("f-law2-constraint")).toBeNull();
    });

    it("an empty value shows no constraint error (required-ness is the sign gate's concern)", () => {
        render(<FieldControl field={lawField} value={undefined} onChange={() => {}} testId="f-law3" />);
        expect(screen.queryByTestId("f-law3-constraint")).toBeNull();
    });

    it("length bounds are reported", () => {
        render(<FieldControl field={lawField} value="X" onChange={() => {}} testId="f-law4" />);
        expect(screen.getByTestId("f-law4-constraint").textContent).toMatch(/shorter than minLength 2/);
    });

    it("the spec's description is visible at design time and absent at runtime", () => {
        render(<FieldControl field={lawField} value="US-NY" onChange={() => {}} testId="f-law5" />);
        expect(screen.getByText(/ISO 3166-1/)).toBeTruthy();
        cleanup();
        render(
            <FieldControl field={lawField} value="US-NY" onChange={() => {}} testId="f-law6" mode="runtime" />,
        );
        expect(screen.queryByText(/ISO 3166-1/)).toBeNull();
    });
});

// The array-of-object REPEATER — a required object-array is a design-time
// TERM (a consent clause's affixed documents); an optional
// one still defers. Items render their child fields recursively; the
// companion channel routes a format input's derived sibling value (the
// content-anchor's pinned locator) to the sibling declaring that format.
// No clause is named — the specs here are synthetic.
describe("FieldControl array-of-object repeater", () => {
    const docsField: FieldSpec = {
        name: "documents",
        type: "array",
        required: true,
        minItems: 1,
        items: {
            type: "object",
            fields: [
                { name: "anchor", type: "string", required: true, format: "bytes32-hex" },
                { name: "title", type: "string", required: true, minLength: 1 },
                { name: "locator", type: "string", required: false, format: "uri" },
            ],
        },
    } as unknown as FieldSpec;

    it("a REQUIRED object-array renders the repeater at design time; add creates an item with child controls", async () => {
        const onChange = vi.fn();
        render(<FieldControl field={docsField} value={undefined} onChange={onChange} testId="f-docs" />);
        await userEvent.click(screen.getByTestId("f-docs-add"));
        expect(onChange).toHaveBeenLastCalledWith([{}]);
        cleanup();
        render(<FieldControl field={docsField} value={[{}]} onChange={onChange} testId="f-docs" />);
        expect(screen.getByTestId("f-docs-item-0")).toBeTruthy();
        // The anchor child routes to the content-anchor input (affix, no paste-hex)…
        expect(screen.getByTestId("f-docs-0-anchor-affix")).toBeTruthy();
        // …and children never defer inside an authored entry.
        expect(screen.getByTestId("f-docs-0-title")).toBeTruthy();
        expect(screen.getByTestId("f-docs-0-locator")).toBeTruthy();
    });

    it("remove drops exactly the removed item", async () => {
        const onChange = vi.fn();
        render(
            <FieldControl
                field={docsField}
                value={[{ title: "ToS" }, { title: "Privacy" }]}
                onChange={onChange}
                testId="f-docs"
            />,
        );
        await userEvent.click(screen.getByTestId("f-docs-item-0-remove"));
        expect(onChange).toHaveBeenLastCalledWith([{ title: "Privacy" }]);
    });

    it("an OPTIONAL object-array still defers at design time", () => {
        const optional = { ...docsField, name: "attachments", required: false } as unknown as FieldSpec;
        render(<FieldControl field={optional} value={undefined} onChange={() => {}} testId="f-att" />);
        expect(screen.getByTestId("f-att-deferred")).toBeTruthy();
        expect(screen.queryByTestId("f-att-add")).toBeNull();
    });
});

// An enum option is DISPLAYED through the spec's own `valueLabels` — the same
// humanizer the read surfaces use — while the raw token stays the committed
// value, the testid, and the tooltip. This is what makes a regime choice (the
// disclosure enum's `closed` / `each-own` / `open`) read as a labeled choice
// at the point it is MADE, not just where it is later reported. No clause is
// named: the labels come off whatever spec is passed in.
describe("FieldControl enum labeling", () => {
    const labeled: FieldSpec = {
        name: "disclosure",
        type: "enum",
        required: true,
        values: ["closed", "each-own", "open"],
        valueLabels: {
            closed: "Closed — parties only",
            "each-own": "Each party may disclose its own copy",
            open: "Open — either party may publish",
        },
    } as unknown as FieldSpec;

    it("renders each option's declared label, keeping the raw token as value + testid + tooltip", async () => {
        const onChange = vi.fn();
        render(<FieldControl field={labeled} value={undefined} onChange={onChange} testId="f-reg" />);
        expect(screen.getByText("Each party may disclose its own copy")).toBeTruthy();
        expect(screen.getByText("Open — either party may publish")).toBeTruthy();
        // The raw token is never the display text…
        expect(screen.queryByText("each-own")).toBeNull();
        // …but it IS the tooltip, the testid, and the value written back.
        expect(screen.getByText("Each party may disclose its own copy").getAttribute("title")).toBe("each-own");
        await userEvent.click(screen.getByTestId("f-reg-open"));
        expect(onChange).toHaveBeenLastCalledWith("open");
    });

    it("an UNLABELED enum degrades to its raw tokens — labels are optional in the spec", () => {
        const bare = { ...labeled, valueLabels: undefined } as unknown as FieldSpec;
        render(<FieldControl field={bare} value="closed" onChange={() => {}} testId="f-bare" />);
        expect(screen.getByText("closed")).toBeTruthy();
        expect(screen.getByText("open")).toBeTruthy();
    });

    it("a PARTIALLY labeled enum labels what it can and leaves the rest raw", () => {
        const partial = {
            ...labeled,
            valueLabels: { open: "Open — either party may publish" },
        } as unknown as FieldSpec;
        render(<FieldControl field={partial} value={undefined} onChange={() => {}} testId="f-part" />);
        expect(screen.getByText("Open — either party may publish")).toBeTruthy();
        expect(screen.getByText("each-own")).toBeTruthy();
    });

    it("array-of-enum options label through the ITEMS spec", () => {
        const multi = {
            name: "bands",
            type: "array",
            required: true,
            items: {
                type: "enum",
                values: ["zone-wifi", "contact-nfc"],
                valueLabels: { "zone-wifi": "Zone (Wi-Fi)" },
            },
        } as unknown as FieldSpec;
        render(<FieldControl field={multi} value={[]} onChange={() => {}} testId="f-bands" />);
        expect(screen.getByText("Zone (Wi-Fi)")).toBeTruthy();
        expect(screen.getByText("contact-nfc")).toBeTruthy();
        expect(screen.getByTestId("f-bands-zone-wifi")).toBeTruthy();
    });
});

// What a control SAYS about itself. Three blind buyers read
// "geocodeStandard — optional; filled by its producing surface or left unset"
// over two unmarked inputs, then had the order refused for the very fields the
// line called optional. `optional` may appear ONLY on a field the spec marks
// optional; a required field carries a required marker; and the field a sibling
// reads its input format from is editable even though it carries a default.
describe("FieldControl requirement legibility", () => {
    const requiredNoDefault: FieldSpec = {
        name: "acceptanceBasis", type: "string", required: true, label: "Acceptance basis",
    };
    const requiredDefaulted: FieldSpec = {
        name: "geocodeStandard", type: "string", required: true, default: "geohash",
        label: "Geocode standard",
    };
    const optional: FieldSpec = {
        name: "criteriaUri", type: "string", required: false, label: "Criteria locator",
    };

    it("names the field by the spec's own label and marks it required", () => {
        render(<FieldControl field={requiredNoDefault} value={undefined} onChange={() => {}} testId="f-acc" />);
        expect(screen.getByText("Acceptance basis")).toBeTruthy();
        expect(screen.getByTestId("f-acc-required").textContent).toBe("required");
        expect(screen.getByTestId("f-acc").tagName).toBe("INPUT");
    });

    it("falls back to the field name when the spec declares no label", () => {
        const unlabeled = { ...requiredNoDefault, label: undefined };
        render(<FieldControl field={unlabeled} value={undefined} onChange={() => {}} testId="f-raw" />);
        expect(screen.getByText("acceptanceBasis")).toBeTruthy();
    });

    it("an OPTIONAL field is the only one the deferred line calls optional", () => {
        render(<FieldControl field={optional} value={undefined} onChange={() => {}} testId="f-opt" />);
        const line = screen.getByTestId("f-opt-deferred").textContent ?? "";
        expect(line).toContain("Criteria locator");
        expect(line).toContain("optional");
        expect(screen.queryByTestId("f-opt-required")).toBeNull();
    });

    it("a REQUIRED defaulted field that defers says required, and names the value that commits", () => {
        render(<FieldControl field={requiredDefaulted} value={undefined} onChange={() => {}} testId="f-std" />);
        const line = screen.getByTestId("f-std-deferred").textContent ?? "";
        expect(line).toContain("required");
        expect(line).toContain("geohash");
        expect(line).not.toContain("optional");
    });

    it("a REQUIRED field with no default and no control says required, never optional", () => {
        const deferring: FieldSpec = { name: "amount", type: "bigint", required: true };
        render(<FieldControl field={deferring} value={undefined} onChange={() => {}} testId="f-big" />);
        const line = screen.getByTestId("f-big-deferred").textContent ?? "";
        expect(line).toContain("required");
        expect(line).not.toContain("optional");
    });

    it("siblingFormatSource makes the defaulted standard editable, with the default as its placeholder", async () => {
        const onChange = vi.fn();
        render(
            <FieldControl field={requiredDefaulted} value={undefined} onChange={onChange}
                testId="f-std2" siblingFormatSource />,
        );
        const input = screen.getByTestId("f-std2") as HTMLInputElement;
        expect(input.tagName).toBe("INPUT");
        expect(input.placeholder).toBe("geohash");
        expect(screen.getByTestId("f-std2-required")).toBeTruthy();
        // Switching the standard is how a party with no device location states
        // an origin at all — the clause's standard axis is open.
        await userEvent.type(input, "iso3166-1");
        // The control is value-driven by its parent, so each keystroke reports
        // the parent's value plus the character — typed together, the standard.
        expect(onChange.mock.calls.map((c) => c[0]).join("")).toBe("iso3166-1");
    });

    it("without a sibling reading it, a defaulted field still defers", () => {
        render(<FieldControl field={requiredDefaulted} value={undefined} onChange={() => {}} testId="f-std3" />);
        expect(screen.queryByTestId("f-std3")).toBeNull();
        expect(screen.getByTestId("f-std3-deferred")).toBeTruthy();
    });
});

// A blinding field (`blinding: true`) is drawn by tooling, never typed: the
// control renders nothing for it, in every mode, so no designer, catalog,
// profile, checkout or rail form offers it.
describe("FieldControl renders no input for a blinding field", () => {
    const seal: FieldSpec = { name: "seal", type: "string", format: "bytes32-hex", required: true, disposition: "private", blinding: true };
    for (const mode of ["design", "runtime"] as const) {
        it(`${mode} mode: nothing is rendered`, () => {
            const { container } = render(<FieldControl field={seal} value={undefined} onChange={() => {}} testId="f-seal" mode={mode} />);
            expect(container.innerHTML).toBe("");
            expect(screen.queryByTestId("f-seal")).toBeNull();
        });
    }
});
