"use client";

import { useEffect, useMemo, useState } from "react";
import { useChainId } from "wagmi";
import { useConnectInjected } from "@/hooks/useConnectInjected";
import { Button } from "@/components/ui/Button";
import { FormField } from "@/components/ui/FormField";
import { Input } from "@/components/ui/Input";
import { Select } from "@/components/ui/Select";
import { Textarea } from "@/components/ui/Textarea";
import { TokenAddressInput } from "@/components/members/TokenAddressInput";
import { useTokenSymbol } from "@/hooks/useTokenSymbol";
import { addressIntegrity, isValidAddress } from "@/lib/shared/evm";
import { IpfsImageUpload } from "@/components/members/IpfsImageUpload";
import type { ProfileClauseValuesMap } from "@/components/members/ProfileClauseValues";
import { OnboardingLoadingCard, OnboardingStepFooter, finishStep, type OnboardingStepChromeProps, useOnboardingStepState } from "@/components/members/OnboardingStepChrome";
import { sellerPageHref } from "@/lib/registries/memberListing";
import type {
    OnboardingProfileDraft,
} from "@/lib/registries/onboardingState";
import type { AcceptedTokenMetadata } from "@/lib/registries/acceptedTokenMetadata";
import { encodeGeohash } from "@figaro-protocol/sdk/derive";
import { clampPublicGeohash, PUBLIC_GEOHASH_MAX_PRECISION } from "@figaro-protocol/sdk/clauses";
import { geocodeAddress, type GeocodeFailureReason } from "@/lib/registries/geocode";
import { DEVICE_LOCATION_UNREAD, readDeviceGeohash } from "@/lib/shared/deviceLocation";
import { getCommonTokens, type CommonToken } from "@/components/members/commonTokens";
import { hexEqual } from "@/lib/shared/evm";

/**
 * The identity step of the onboarding wizard. Collects the stable identity fields
 * that live on the member profile document: name, description,
 * specialty, location, logo, accepted-token list, default-pricing token.
 *
 * State is wallet-scoped and persisted to localStorage on every change
 * (via `useOnboardingState`). On Next, validates the required fields,
 * stamps the draft into the onboarding state, and routes to the next step.
 */

interface FormState {
    name: string;
    description: string;
    specialty: string;
    taxNumber: string;
    geohash: string;
    addressText: string;
    geohashPrecision: 4 | 5 | 6;
    logoURI: string;
    /** The member's own cover image and its words for a reader who cannot
     *  see it; empty when the member names none. */
    coverImageURI: string;
    coverImageAlt: string;
    /** Each row carries every field of the SDK's `AcceptedTokenMetadata`, so
     *  an edit keeps what it does not show (`name`, `logoURI`). */
    acceptedTokens: Array<{ address: string; symbol: string; name?: string; logoURI?: string }>;
    defaultTokenAddress: string;
    /** PROFILE-filled clause values (the member's master data: dimweight's
     *  divisor, a declared credential id) — the generic profile-sourced
     *  section's map, clauseId → field → value. */
    profileClauseValues: ProfileClauseValuesMap;
}

const EMPTY_FORM: FormState = {
    name: "",
    description: "",
    specialty: "",
    taxNumber: "",
    geohash: "",
    addressText: "",
    geohashPrecision: PUBLIC_GEOHASH_MAX_PRECISION,
    logoURI: "",
    coverImageURI: "",
    coverImageAlt: "",
    acceptedTokens: [{ address: "", symbol: "" }],
    defaultTokenAddress: "",
    profileClauseValues: {},
};

// Public-surface cap (the SDK's geohash grain cap, `@figaro-protocol/sdk/clauses`): the profile is pinned to IPFS,
// so its geohash is neighborhood-grade, never door-grade — door-level detail
// travels per-order inside the ECDH addressee envelope.
const PRECISION_LABELS: Record<FormState["geohashPrecision"], string> = {
    4: "4 chars (~39 km — city)",
    5: "5 chars (~4.9 km — district)",
    6: "6 chars (~1.2 km — neighborhood, default)",
};

function geocodeErrorMessage(reason: GeocodeFailureReason): string {
    switch (reason) {
        case "empty-query":
            return "Type an address first.";
        case "no-match":
            return "Couldn't find that address. Try a more specific query.";
        case "http-error":
            return "Geocoder is rate-limiting or temporarily down. Wait a moment and try again.";
        case "network-error":
            return "Couldn't reach the geocoder. Check your connection (or browser extensions blocking the request) and try again.";
        case "malformed":
            return "Geocoder returned an unexpected response. Try a different query.";
    }
}

export function fromDraft(draft: OnboardingProfileDraft | undefined): FormState {
    if (!draft) return EMPTY_FORM;
    const storedGeohash = draft.location?.geohash ?? "";
    return {
        name: draft.name ?? "",
        description: draft.description ?? "",
        specialty: draft.specialty ?? "",
        taxNumber: draft.taxNumber ?? "",
        // A pre-cap draft may carry a finer hash — clamp on the way in.
        geohash: clampPublicGeohash(storedGeohash),
        addressText: draft.location?.addressText ?? "",
        geohashPrecision: (storedGeohash.length >= 4 && storedGeohash.length < PUBLIC_GEOHASH_MAX_PRECISION)
            ? (storedGeohash.length as FormState["geohashPrecision"])
            : PUBLIC_GEOHASH_MAX_PRECISION,
        logoURI: draft.branding?.logoURI ?? "",
        coverImageURI: draft.branding?.coverImageURI ?? "",
        coverImageAlt: draft.branding?.coverImageAlt ?? "",
        acceptedTokens: draft.acceptedTokens && draft.acceptedTokens.length > 0
            ? draft.acceptedTokens.map((t) => ({
                address: t.address,
                symbol: t.symbol,
                name: t.name,
                logoURI: t.logoURI,
            }))
            : [{ address: "", symbol: "" }],
        defaultTokenAddress: draft.defaultTokenAddress ?? "",
        profileClauseValues: draft.profileClauseValues ?? {},
    };
}

/** Whether a row's address can stand in the profile: all lower case, or mixed
 *  case with a valid EIP-55 checksum. The zero address and a bad checksum cannot. */
function isSavableTokenAddress(address: string): boolean {
    const integrity = addressIntegrity(address);
    return integrity === "lowercase" || integrity === "checksum-valid";
}

/**
 * The rows of the accepted-token list that count, as the profile carries them:
 * a savable address (`isSavableTokenAddress`), a symbol the chain gave, and the
 * first row of each address. The ONE rule: what is saved, what the default
 * pricing token is chosen among, and whether the list holds a token at all.
 */
export function validAcceptedTokens(rows: FormState["acceptedTokens"]): AcceptedTokenMetadata[] {
    const seen = new Set<string>();
    const valid: AcceptedTokenMetadata[] = [];
    for (const t of rows) {
        if (!isSavableTokenAddress(t.address) || !t.symbol.trim()) continue;
        const lc = t.address.toLowerCase();
        if (seen.has(lc)) continue;
        seen.add(lc);
        valid.push({
            address: t.address as `0x${string}`,
            symbol: t.symbol.trim(),
            ...(t.name ? { name: t.name } : {}),
            ...(t.logoURI ? { logoURI: t.logoURI } : {}),
        });
    }
    return valid;
}

export function toDraft(form: FormState): OnboardingProfileDraft {
    const validTokens = validAcceptedTokens(form.acceptedTokens);

    const defaultToken = validTokens.find(
        (t) => hexEqual(t.address, form.defaultTokenAddress),
    );

    return {
        name: form.name.trim() || undefined,
        description: form.description.trim() || undefined,
        specialty: form.specialty.trim() || undefined,
        taxNumber: form.taxNumber.trim() || undefined,
        location: form.geohash.trim() || form.addressText.trim()
            ? {
                geohash: form.geohash.trim(),
                addressText: form.addressText.trim() || undefined,
            }
            : undefined,
        branding: form.logoURI || form.coverImageURI
            ? {
                ...(form.logoURI ? { logoURI: form.logoURI } : {}),
                ...(form.coverImageURI ? { coverImageURI: form.coverImageURI } : {}),
                ...(form.coverImageURI && form.coverImageAlt.trim() ? { coverImageAlt: form.coverImageAlt.trim() } : {}),
            }
            : undefined,
        acceptedTokens: validTokens.length > 0 ? validTokens : undefined,
        defaultTokenAddress: defaultToken ? defaultToken.address : undefined,
        profileClauseValues: Object.keys(form.profileClauseValues).length > 0
            ? form.profileClauseValues
            : undefined,
    };
}

export interface OnboardingProfileFormProps extends OnboardingStepChromeProps {
    /**
     * When provided, the form's submit button calls this callback
     * with the assembled draft instead of routing to the next wizard
     * step. Used by the edit-identity page (`/members/edit/identity`)
     * to wire submit through `MembersRegistry.updateProfile` rather
     * than the wizard flow's `register`.
     *
     * Return a promise that rejects on failure; the form will surface
     * the error inline via the existing summary alert. Return resolved
     * to indicate success — the caller is responsible for any
     * post-success navigation.
     */
    onSave?: (draft: OnboardingProfileDraft) => Promise<void>;
}

export function OnboardingProfileForm({
    onSave,
    submitLabel,
    backHref,
    backLabel,
    submitInFlight = false,
    externalError = null,
}: OnboardingProfileFormProps = {}) {
    const { mounted, state, loaded, update, hydrated, markHydrated, advance } = useOnboardingStepState("profile");
    const chainId = useChainId();
    const connectInjected = useConnectInjected();

    const [form, setForm] = useState<FormState>(EMPTY_FORM);
    const [errors, setErrors] = useState<Record<string, string>>({});
    const [locating, setLocating] = useState<"device" | "address" | null>(null);
    const [locateError, setLocateError] = useState<string | null>(null);

    const commonTokens = useMemo(
        () => getCommonTokens(chainId).filter(
            (t) => !form.acceptedTokens.some(
                (existing) => hexEqual(existing.address, t.address),
            ),
        ),
        [chainId, form.acceptedTokens],
    );

    // Hydrate from localStorage once the wallet-keyed state is available.
    // `loaded` (not `state.profile !== undefined`) is the correct gate:
    // new users have no draft, so `state.profile` never changes, and
    // the previous gate left them stuck unhydrated — which then
    // disabled the persistence effect below, so nothing they typed
    // ever reached localStorage.
    // It runs during render, once: the draft is React state already read.
    if (!hydrated && loaded) {
        setForm(fromDraft(state.profile));
        markHydrated();
    }

    // Persist on every form change so a refresh / navigation doesn't lose work.
    useEffect(() => {
        if (!hydrated) return;
        update({ profile: toDraft(form) });
    }, [form, hydrated, update]);

    const validTokens = useMemo(() => validAcceptedTokens(form.acceptedTokens), [form.acceptedTokens]);

    // Auto-select the first valid token as the default pricing token
    // when (a) nothing is selected yet, or (b) the previously-selected
    // default got removed and is no longer in the valid set. Without
    // this, the member has to remember to click the radio that just
    // appeared — easy to miss when there's only one option visible.
    // Adjusted during render: the next render already carries the default.
    if (
        validTokens.length > 0 &&
        (!form.defaultTokenAddress || !validTokens.some((t) => hexEqual(t.address, form.defaultTokenAddress)))
    ) {
        setForm((prev) => ({ ...prev, defaultTokenAddress: validTokens[0].address }));
    }

    function setField<K extends keyof FormState>(key: K, value: FormState[K]) {
        setForm((prev) => ({ ...prev, [key]: value }));
    }

    function setName(value: string) {
        setField("name", value);
    }

    async function locateFromDevice() {
        setLocating("device");
        setLocateError(null);
        try {
            const hash = await readDeviceGeohash(form.geohashPrecision);
            if (!hash) {
                setLocateError(DEVICE_LOCATION_UNREAD);
                return;
            }
            setField("geohash", hash);
        } finally {
            setLocating(null);
        }
    }

    async function locateFromAddress() {
        if (!form.addressText.trim()) {
            setLocateError("Type an address first.");
            return;
        }
        setLocating("address");
        setLocateError(null);
        try {
            const outcome = await geocodeAddress(form.addressText);
            if (!outcome.ok) {
                setLocateError(geocodeErrorMessage(outcome.reason));
                return;
            }
            const hash = encodeGeohash(outcome.result.lat, outcome.result.lon, form.geohashPrecision);
            setField("geohash", hash);
        } finally {
            setLocating(null);
        }
    }

    function setTokenField(index: number, key: "address" | "symbol", value: string) {
        setForm((prev) => ({
            ...prev,
            acceptedTokens: prev.acceptedTokens.map((t, i) =>
                i === index
                    ? key === "address"
                        // Address change resets the symbol; the row's
                        // useTokenSymbol effect will re-fetch.
                        ? { address: value, symbol: "" }
                        : { ...t, symbol: value }
                    : t,
            ),
        }));
    }

    function addTokenRow() {
        setForm((prev) => ({
            ...prev,
            acceptedTokens: [...prev.acceptedTokens, { address: "", symbol: "" }],
        }));
    }

    function removeTokenRow(index: number) {
        setForm((prev) => ({
            ...prev,
            acceptedTokens: prev.acceptedTokens.filter((_, i) => i !== index),
        }));
    }

    function quickAddToken(token: CommonToken) {
        setForm((prev) => {
            // Drop the leading empty row if present so the quick-add lands cleanly.
            const filtered = prev.acceptedTokens.filter(
                (t) => t.address.trim() || t.symbol.trim(),
            );
            return {
                ...prev,
                acceptedTokens: [
                    ...filtered,
                    { address: token.address, symbol: token.symbol },
                ],
            };
        });
    }

    function validateAndContinue(e: React.FormEvent) {
        e.preventDefault();
        const next: Record<string, string> = {};
        if (!form.name.trim()) next.name = "Name is required.";
        if (validTokens.length === 0) {
            next.acceptedTokens = "Add at least one accepted token. Catalog prices are denominated in your default token.";
        } else {
            // Reject zero-address, EIP-55 checksum mismatches, and
            // duplicate entries before letting the form pass — these
            // would either fail downstream or pin a corrupted profile.
            const seen = new Set<string>();
            let rowError: string | null = null;
            for (const t of form.acceptedTokens) {
                const integrity = addressIntegrity(t.address);
                if (integrity === "zero") {
                    rowError = "Remove the zero address from the accepted-token list.";
                    break;
                }
                if (integrity === "checksum-invalid") {
                    rowError = "Fix the address with the invalid EIP-55 checksum (highlighted below).";
                    break;
                }
                const lc = t.address.trim().toLowerCase();
                if (lc && seen.has(lc)) {
                    rowError = "Remove the duplicate token (highlighted below).";
                    break;
                }
                if (lc) seen.add(lc);
            }
            if (rowError) {
                next.acceptedTokens = rowError;
            } else if (!form.defaultTokenAddress) {
                next.defaultTokenAddress = "Pick which accepted token your catalog is priced in.";
            }
        }
        setErrors(next);
        if (Object.keys(next).length === 0) {
            // Edit mode: the caller handles success and failure (re-pin + updateProfile)
            // and decides when and where to redirect.
            finishStep(onSave && (() => onSave(toDraft(form))), advance);
            return;
        }
        // Focus the first invalid field so the user sees the error
        // without having to scroll up the page.
        const firstErrorKey = ["name", "acceptedTokens", "defaultTokenAddress"].find((k) => next[k]);
        if (firstErrorKey) {
            // Radio group has no `id`; the accepted-tokens section
            // isn't a single field. Map the error key to a focus
            // target.
            const selector = firstErrorKey === "defaultTokenAddress"
                ? 'input[name="defaultTokenAddress"]'
                : firstErrorKey === "acceptedTokens"
                    ? "#profile-section-accepted-tokens"
                    : `#profile-${firstErrorKey}`;
            const el = document.querySelector<HTMLElement>(selector);
            if (el) {
                el.focus({ preventScroll: false });
                el.scrollIntoView({ behavior: "smooth", block: "center" });
            }
        }
    }

    if (!mounted) {
        return <OnboardingLoadingCard />;
    }


    const errorCount = Object.keys(errors).length;

    return (
        <form onSubmit={validateAndContinue} className="space-y-12" noValidate>
            {/* ── Identity ───────────────────────────────────────────── */}
            <section
                id="profile-section-identity"
                tabIndex={-1}
                aria-labelledby="profile-heading-identity"
                className="space-y-6 scroll-mt-20"
            >
                <h3 id="profile-heading-identity" className="text-heading-h3 text-ink-heading">Identity</h3>
                <p className="text-sm text-ink-body">
                    Name, description, and specialty — the fields that resolve
                    when another member, or anyone else, looks up your address on
                    the protocol. Everything in this section pins to IPFS in
                    at publish, as part of your identity envelope.
                </p>
                <FormField label="Name" inputId="profile-name" required error={errors.name}>
                    <Input
                        id="profile-name"
                        type="text"
                        placeholder="e.g. Northside Repairs"
                        value={form.name}
                        onChange={(e) => setName(e.target.value)}
                        hasError={!!errors.name}
                        errorId={errors.name ? "profile-name-error" : undefined}
                        aria-required="true"
                    />
                </FormField>
                <FormField label="Description" inputId="profile-description">
                    <Textarea
                        id="profile-description"
                        rows={2}
                        placeholder="One or two sentences. Optional."
                        value={form.description}
                        onChange={(e) => setField("description", e.target.value)}
                    />
                </FormField>
                <FormField label="Specialty" inputId="profile-specialty">
                    <Input
                        id="profile-specialty"
                        type="text"
                        placeholder='e.g. "bicycle repair", "immigration law", "drone survey"'
                        value={form.specialty}
                        onChange={(e) => setField("specialty", e.target.value)}
                    />
                    <p className="text-xs text-ink-muted mt-1">
                        Free-form. What you specialize in, in your own words.
                    </p>
                </FormField>
                <FormField label="Tax number" inputId="profile-tax-number">
                    <Input
                        id="profile-tax-number"
                        type="text"
                        autoComplete="off"
                        placeholder='e.g. "IT01234567890", "DE123456789"'
                        value={form.taxNumber}
                        onChange={(e) => setField("taxNumber", e.target.value)}
                    />
                    <p className="text-xs text-ink-muted mt-1" data-testid="profile-tax-number-note">
                        Optional. Written as your jurisdiction writes it, with its country prefix
                        if it has one. An invoice for your orders names it. Your profile is public
                        and anyone can keep a copy of it: if your tax number is personal, as a sole
                        trader&apos;s can be, leave this empty.
                    </p>
                </FormField>
                {/* Profile-sourced clause values (dimweight's divisor, a declared
                    credential id) are filled on the Sell through step, scoped to the
                    clauses the bound process designs compose; this form only carries the
                    draft's values through. */}
            </section>

            {/* ── Location ──────────────────────────────────────────── */}
            <section
                id="profile-section-location"
                tabIndex={-1}
                aria-labelledby="profile-heading-location"
                className="space-y-6 scroll-mt-20"
            >
                <h3 id="profile-heading-location" className="text-heading-h3 text-ink-heading">Location</h3>
                <p className="text-sm text-ink-body">
                    Optional, public. The geohash anchors your service area at
                    neighborhood precision — the profile is pinned publicly, so
                    it never carries a door-level location; precise pickup
                    points are shared per-order, encrypted to that order&apos;s
                    counterparty alone. The human-readable address is shown
                    verbatim on your public member page,{" "}
                    <code>{sellerPageHref("<address>")}</code>.
                </p>
                <FormField label="Address" inputId="profile-address">
                    <Input
                        id="profile-address"
                        type="text"
                        placeholder="e.g. 100 Bowery, Lower Manhattan, NY"
                        value={form.addressText}
                        onChange={(e) => setField("addressText", e.target.value)}
                    />
                    <p className="text-xs text-ink-muted mt-1">
                        Optional, public. Use a coarse description if you&apos;d rather not publish a precise address.
                    </p>
                </FormField>

                <FormField label="Geohash precision" inputId="profile-geohash-precision">
                    <Select
                        id="profile-geohash-precision"
                        value={form.geohashPrecision}
                        onChange={(e) => setField("geohashPrecision", Number(e.target.value) as FormState["geohashPrecision"])}
                    >
                        {([4, 5, 6] as const).map((p) => (
                            <option key={p} value={p}>{PRECISION_LABELS[p]}</option>
                        ))}
                    </Select>
                    <p className="text-xs text-ink-muted mt-1">
                        Neighborhood precision (6 chars, ~1.2 km) is the finest a public profile carries. Door-level detail is never published — it travels encrypted, per order, to the counterparty who needs it.
                    </p>
                </FormField>

                <FormField label="Geohash" inputId="profile-geohash">
                    <div className="flex flex-col gap-2">
                        <Input
                            id="profile-geohash"
                            type="text"
                            placeholder="e.g. dr5reg"
                            value={form.geohash}
                            onChange={(e) => setField("geohash", clampPublicGeohash(e.target.value))}
                        />
                        <div className="flex flex-wrap gap-2">
                            <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                onClick={locateFromAddress}
                                disabled={locating !== null || !form.addressText.trim()}
                            >
                                {locating === "address" ? "Geocoding…" : "From address above"}
                            </Button>
                            <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                onClick={locateFromDevice}
                                disabled={locating !== null}
                            >
                                {locating === "device" ? "Locating…" : "Use device location"}
                            </Button>
                        </div>
                        {locateError && (
                            <p className="text-xs text-error-fg" role="alert">{locateError}</p>
                        )}
                        <p className="text-xs text-ink-muted">
                            Auto-fill from the address (geocoded via OpenStreetMap) or your device&apos;s location. You can also paste a geohash from any tool — the encoding is standard base32.
                        </p>
                        <p className="text-xs text-ink-muted">
                            Geocoding sends the typed address to OpenStreetMap&apos;s
                            Nominatim service (a third party) — and only when you press
                            &ldquo;From address above&rdquo;. Device location never
                            leaves this browser: it is encoded to a geohash locally.
                        </p>
                    </div>
                </FormField>
            </section>

            {/* ── Branding ──────────────────────────────────────────── */}
            <section
                id="profile-section-branding"
                tabIndex={-1}
                aria-labelledby="profile-heading-branding"
                className="space-y-6 scroll-mt-20"
            >
                <h3 id="profile-heading-branding" className="text-heading-h3 text-ink-heading">Branding</h3>
                <p className="text-sm text-ink-body">
                    Optional. The logo is shown on the discover card and on
                    your public member page,{" "}
                    <code>{sellerPageHref("<address>")}</code>. It pins
                    alongside the rest of your identity envelope, so changing
                    the logo re-pins the profile.
                </p>
                <FormField label="Logo">
                    <IpfsImageUpload
                        value={form.logoURI}
                        onChange={(uri) => setField("logoURI", uri)}
                        label="Upload logo"
                    />
                    <p className="text-xs text-ink-muted mt-1">
                        Optional. Pinned to IPFS. Shown on the discover card and the member page.
                    </p>
                </FormField>
                <FormField label="Cover image">
                    <IpfsImageUpload
                        value={form.coverImageURI}
                        onChange={(uri) => setField("coverImageURI", uri)}
                        label="Upload cover image"
                    />
                    <p className="text-xs text-ink-muted mt-1">
                        Optional. Pinned to IPFS. Shown across the top of your discover card. With none, the card shows no picture.
                    </p>
                </FormField>
                {form.coverImageURI && (
                    <FormField label="Cover image description" inputId="profile-cover-alt">
                        <Input
                            id="profile-cover-alt"
                            type="text"
                            placeholder="What the image shows, for a reader who cannot see it"
                            value={form.coverImageAlt}
                            onChange={(e) => setField("coverImageAlt", e.target.value)}
                        />
                    </FormField>
                )}
            </section>

            {/* ── Tokens ────────────────────────────────────────────── */}
            <section
                id="profile-section-accepted-tokens"
                tabIndex={-1}
                aria-labelledby="profile-heading-accepted-tokens"
                className="space-y-6 scroll-mt-20"
            >
                <h3 id="profile-heading-accepted-tokens" className="text-heading-h3 text-ink-heading">Accepted tokens</h3>
                <p className="text-sm text-ink-body">
                    The ERC-20 tokens you accept, each by its contract
                    address. The list is part of your public profile, so
                    buyers read it before they read your catalog.
                </p>
                <p className="text-sm text-ink-body">
                    A buyer pays in any one of the tokens listed
                    here. Your catalog is priced in your default pricing token
                    only; when the buyer pays in another, its checkout states
                    the amount in that token and you sign it or decline. Add
                    at least one token if you want to publish a catalog.
                </p>

                {commonTokens.length > 0 && (
                    <div className="flex flex-wrap items-center gap-2">
                        <span className="text-xs text-ink-muted">Quick-add:</span>
                        {commonTokens.map((token) => (
                            <Button
                                key={token.address}
                                variant="outline"
                                size="compact"
                                type="button"
                                onClick={() => quickAddToken(token)}
                                className="py-1 rounded-full border-default text-ink-heading"
                                title={`${token.name} — ${token.address}`}
                            >
                                + {token.symbol}
                            </Button>
                        ))}
                    </div>
                )}

                <div className="space-y-3">
                    {form.acceptedTokens.map((token, index) => {
                        const lc = token.address.trim().toLowerCase();
                        const isDuplicate =
                            lc.length > 0 &&
                            form.acceptedTokens.some(
                                (other, i) => i !== index && hexEqual(other.address.trim(), lc),
                            );
                        return (
                            <AcceptedTokenRow
                                key={index}
                                value={token}
                                onChange={(next) => setForm((prev) => ({
                                    ...prev,
                                    acceptedTokens: prev.acceptedTokens.map((t, i) => (i === index ? next : t)),
                                }))}
                                onRemove={form.acceptedTokens.length > 1 ? () => removeTokenRow(index) : undefined}
                                hasError={Boolean(errors.acceptedTokens) && !isValidAddress(token.address)}
                                isDuplicate={isDuplicate}
                            />
                        );
                    })}
                    <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={addTokenRow}
                        className="px-0 text-sm text-ink-muted hover:bg-transparent hover:text-ink-heading"
                    >
                        + Add token
                    </Button>
                    {commonTokens.length === 0 && form.acceptedTokens.every((t) => !t.address.trim()) && (
                        <p className="text-xs text-ink-muted">
                            No quick-add tokens registered for this network. Paste an ERC-20 address above to fetch its symbol from the contract.
                        </p>
                    )}
                    {errors.acceptedTokens && (
                        <p className="text-sm text-error-fg" role="alert">{errors.acceptedTokens}</p>
                    )}
                </div>

                {validTokens.length > 0 && (
                    <FormField
                        label="Default pricing token"
                        required
                        error={errors.defaultTokenAddress}
                    >
                        <p className="text-xs text-ink-muted mb-2">
                            Your catalog is priced in this token, and only in
                            this token.
                        </p>
                        <div className="space-y-2">
                            {validTokens.map((token) => (
                                <label
                                    key={token.address}
                                    className="flex items-center gap-3 cursor-pointer text-sm"
                                >
                                    {/* Raw: a radio, which the Input primitive does not model. */}
                                    <input
                                        type="radio"
                                        name="defaultTokenAddress"
                                        value={token.address}
                                        checked={hexEqual(form.defaultTokenAddress, token.address)}
                                        onChange={() => setField("defaultTokenAddress", token.address)}
                                        aria-required="true"
                                    />
                                    <span className="font-semibold text-ink-heading">{token.symbol}</span>
                                    <code className="text-xs text-ink-muted font-mono">{token.address}</code>
                                </label>
                            ))}
                        </div>
                    </FormField>
                )}
            </section>

            {/* ── Nav ───────────────────────────────────────────────── */}
            <div className="space-y-3 pt-4 border-t border-default">
                {errorCount > 0 && (
                    <p className="text-sm text-error-fg" role="alert">
                        {errorCount === 1
                            ? "Fix the highlighted field to continue."
                            : `Fix the ${errorCount} highlighted fields to continue.`}
                    </p>
                )}
                <OnboardingStepFooter
                    error={externalError}
                    backHref={backHref}
                    backLabel={backLabel}
                    submitLabel={submitLabel}
                    submitInFlight={submitInFlight}
                    defaultBackHref="/members"
                    divided={false}
                />
            </div>
        </form>
    );
}

interface AcceptedTokenRowProps {
    value: { address: string; symbol: string };
    onChange: (next: { address: string; symbol: string }) => void;
    onRemove?: () => void;
    hasError?: boolean;
    isDuplicate?: boolean;
}

/**
 * One accepted-token row: just the address input. Symbol is fetched
 * from the contract via `useTokenSymbol(address)` and persisted to
 * state when it resolves. Replaces the previous two-input layout
 * (manual address + manual symbol) — the chain already knows the
 * symbol; users shouldn't have to type it.
 *
 * Validation surfaces in the symbolHint line below the input. Three
 * categories, in priority order:
 *   1. Format / integrity (caught locally): empty, malformed, zero
 *      address, mixed-case with bad EIP-55 checksum, or duplicate
 *      within this member's own list.
 *   2. On-chain check (caught by `useTokenSymbol`): contract doesn't
 *      exist or doesn't expose `symbol()` → not an ERC-20.
 *   3. Success: symbol shown.
 *
 * No central token registry — the chain is the registry. The
 * `symbol()` read is the registry lookup.
 */
function AcceptedTokenRow({ value, onChange, onRemove, hasError = false, isDuplicate = false }: AcceptedTokenRowProps) {
    const integrity = addressIntegrity(value.address);
    const formatOk = isSavableTokenAddress(value.address);
    // Only fetch symbol() once the address passes local checks AND
    // isn't a flagged duplicate — saves an RPC call per bad row. The row's
    // is the one read: the input below shows what it gives and reads nothing.
    const { data: resolvedSymbol, isLoading } = useTokenSymbol(formatOk && !isDuplicate ? value.address : "");

    // When the on-chain symbol resolves, persist it. Guard avoids loops.
    useEffect(() => {
        if (!resolvedSymbol) return;
        if (resolvedSymbol === value.symbol) return;
        onChange({ ...value, symbol: resolvedSymbol });
    }, [resolvedSymbol, value, onChange]);

    let symbolHint: React.ReactNode = null;
    if (integrity === "not-address" && value.address.length > 0) {
        symbolHint = <span className="text-error-fg">Not a valid 20-byte hex address.</span>;
    } else if (integrity === "zero") {
        symbolHint = <span className="text-error-fg">Zero address can&apos;t be a token. Use a real ERC-20 contract address.</span>;
    } else if (integrity === "checksum-invalid") {
        symbolHint = <span className="text-error-fg">Mixed-case address with invalid EIP-55 checksum — likely a typo. Re-paste from the source, or use the all-lowercase form.</span>;
    } else if (isDuplicate) {
        symbolHint = <span className="text-error-fg">You already added this token. Remove one of the duplicate rows.</span>;
    } else if (formatOk) {
        if (isLoading) {
            symbolHint = "Reading symbol from contract…";
        } else if (resolvedSymbol) {
            symbolHint = <>Symbol: <span className="font-semibold text-ink-heading">{resolvedSymbol}</span></>;
        }
        // A failed `symbol()` read shows nothing: it is no verdict on the
        // address, and never a claim that the chain is unreachable.
    }

    const rowHasError =
        hasError ||
        integrity === "zero" ||
        integrity === "checksum-invalid" ||
        isDuplicate;

    return (
        <div className="space-y-1">
            <TokenAddressInput
                value={value.address}
                onChange={(addr) => onChange({ address: addr, symbol: "" })}
                onRemove={onRemove}
                hasError={rowHasError}
                symbol={resolvedSymbol}
                symbolLoading={isLoading}
            />
            {symbolHint && <p className="text-xs text-ink-muted">{symbolHint}</p>}
        </div>
    );
}
