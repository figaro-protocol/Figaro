import nextCoreWebVitals from "eslint-config-next/core-web-vitals";
import vitest from "@vitest/eslint-plugin";
import playwright from "eslint-plugin-playwright";

// The calls that count as a test's assertion: the runner's own, and the
// tests' helpers that call `expect` themselves and stand as a case's
// assertion. Those are the helpers named expect… or assert…, and `designLine`
// (tests/lib/graphCorpusDesignedEdges.test.tsx), which asserts the line it reads.
const VITEST_ASSERTIONS = [
    "expect",
    "assert",
    "designLine",
    "expectAbsent",
    "expectAbsenceOnWrongKeyOrBlob",
    "expectBlank",
    "expectBuiltWork",
    "expectCopyHeld",
    "expectDesignerShareSentToDao",
    "expectWithheld",
    "expectFailed",
    "expectFlowOpenedWithNoApproval",
    "expectKeysMoveSelection",
    "expectLabel",
    "expectNoApprovalOfACoveredBond",
    "expectNoneNamed",
    "expectOwnLabel",
    "expectPrivateAndUnreadRefused",
    "expectRefused",
    "expectSellerBondApprovedToCore",
    "expectTabsAre44pxTargets",
    "expectTheErrorOnceSpent",
    "expectTheLogAfter",
    "expectThirdWalletRefused",
];
const PLAYWRIGHT_ASSERTIONS = [
    "expect",
    "assertPinnedInIpfs",
    "assertSelfAuthenticatingLeaf",
    "expectEditsBack",
    "expectLegEdge",
    "expectRelayedOrder",
    "expectReviewStatesTheDesign",
    "expectWorkBack",
];

// The ESLint flat config. Next 16 removed `next lint` and the legacy
// `.eslintrc` format of eslint-config-next; `npm run lint` runs the ESLint CLI
// over app, components, lib, hooks and tests.

const JSON_RULE = {
    selector: "CallExpression[callee.type='MemberExpression'][callee.property.name='json'][arguments.length=0]",
    message:
        "Use safeJsonFromResponse() from @/lib/shared/safeJson instead of .json() to defend against prototype-pollution from network-fetched JSON. If this is a controlled internal endpoint where pollution risk is bounded, add: // eslint-disable-next-line no-restricted-syntax -- <reason>",
};

const INNER_HTML_RULE = {
    selector: "JSXAttribute[name.name='dangerouslySetInnerHTML']",
    message:
        "Raw HTML is the one XSS sink React leaves open, and this app renders permissionless registry and IPFS content. Only components/papers/Math.tsx (KaTeX output of the site's own formulas) and components/ui/ThemeScript.tsx (the theme script, a constant of the build) may use it.",
};

const SIGN_RULE = {
    selector: "CallExpression[callee.type='MemberExpression'][callee.property.name='signTypedData']",
    message:
        "A typed-data signature is requested in three files. lib/checkout/orderCommitmentFlow.ts signs a commitment, behind the sign gate (assertAgreementSignable) and the confirm modal. lib/core/useRelayActions.ts signs the batch path's resolve and attestation. lib/data/handoff/useCeremonyChannel.ts signs a handoff message (primary type HandoffMessage), which names its sender to the counterparty and moves no token.",
};

// The imports no file may take, in two lists. A typed-data signature is
// requested in three files: lib/checkout/orderCommitmentFlow.ts signs a
// commitment, on either path; lib/core/useRelayActions.ts signs the batch
// path's resolve and attestation, the two acts that are a transaction on the
// direct path and a signed operation sent to a relay on the batch path; and
// lib/data/handoff/useCeremonyChannel.ts signs each handoff message under the
// order's own domain, so the counterparty can check who sent it. That
// signature is typed HandoffMessage, which no contract accepts: it commits no
// order and moves no token.
const SIGN_HOOK_IMPORT = [
                        {
                            name: "wagmi",
                            importNames: ["useSignTypedData"],
                            message:
                                "A commitment is signed in lib/checkout/orderCommitmentFlow.ts alone, behind the sign gate and the confirm modal. The batch path's resolve and attestation, which a relay carries, are signed in lib/core/useRelayActions.ts alone.",
                        },
];

const OTHER_RESTRICTED_IMPORTS = [
                        {
                            name: "wagmi/actions",
                            importNames: ["signTypedData"],
                            message: "Typed-data signing lives in lib/checkout/orderCommitmentFlow.ts alone.",
                        },
                        {
                            name: "@wagmi/core",
                            importNames: ["signTypedData"],
                            message: "Typed-data signing lives in lib/checkout/orderCommitmentFlow.ts alone.",
                        },
                        {
                            name: "@/lib/core/useFigaroActions",
                            message:
                                "FigaroCore is written from lib/checkout/orderCommitmentFlow.ts (commit, behind the sign gate) and hooks/useSemanticProcessWorkspace.ts (the buyer's resolve) alone.",
                        },
];

const eslintConfig = [
    ...nextCoreWebVitals,
    {
        ignores: [".next/**", ".next-e2e/**", "out/**", "node_modules/**", "next-env.d.ts"],
    },
    {
        rules: {
            "no-restricted-syntax": ["error", JSON_RULE, INNER_HTML_RULE, SIGN_RULE],
            "no-restricted-imports": ["error", { paths: [...SIGN_HOOK_IMPORT, ...OTHER_RESTRICTED_IMPORTS] }],
        },
    },
    {
        files: ["lib/shared/safeJson.ts"],
        rules: {
            "no-restricted-syntax": ["error", INNER_HTML_RULE, SIGN_RULE],
        },
    },
    {
        files: ["components/papers/Math.tsx", "components/ui/ThemeScript.tsx"],
        rules: {
            "no-restricted-syntax": ["error", JSON_RULE, SIGN_RULE],
        },
    },
    {
        files: ["lib/checkout/orderCommitmentFlow.ts"],
        rules: {
            "no-restricted-syntax": ["error", JSON_RULE, INNER_HTML_RULE],
            "no-restricted-imports": "off",
        },
    },
    {
        files: ["lib/data/handoff/useCeremonyChannel.ts"],
        rules: {
            "no-restricted-syntax": ["error", JSON_RULE, INNER_HTML_RULE],
        },
    },
    {
        files: ["lib/core/useRelayActions.ts"],
        rules: {
            "no-restricted-imports": ["error", { paths: OTHER_RESTRICTED_IMPORTS }],
        },
    },
    {
        files: ["hooks/useSemanticProcessWorkspace.ts"],
        rules: {
            "no-restricted-imports": "off",
        },
    },
    // React Compiler rules kept off for one file each, where the flagged code
    // cannot change without changing what the page does. Every other file is
    // held to them; `lib/shared/useDepsChanged.ts` is the pattern most fixes
    // took (a reset made during render, on the render its inputs change).
    {
        // `set-state-in-effect`: the state is set from browser storage, or from
        // what a write to it returned, and a render may neither write storage
        // nor read it before hydration ends.
        //  - DesignerCanvas: the mount restores the draft or the autosave
        //    (clearing a stale one), and the autosave stamps its time after
        //    each write.
        //  - ViewProcessDesignClient: the resolution reads the named draft first,
        //    then steps a retry counter kept in a ref through the registry scan.
        //  - PrivateFilingsPanel: the count it shows is what keeping the
        //    confirmed filings in storage returned.
        //  - useCeremonyChannel: "requested this session" is read from the
        //    keypair in sessionStorage when the channel opens.
        //  - onboardingState: the draft is read on a wallet switch, and a
        //    wallet adopts the anonymous draft by writing it and removing the
        //    anonymous copy.
        //  - useMemberProfileEditor: the seed writes the form's draft through
        //    the caller's `update`, and `seeded`, which the render's gate
        //    reads, turns true only after it.
        files: [
            "app/(tools)/processes/designer/_components/DesignerCanvas.tsx",
            "app/(tools)/processes/designer/view/ViewProcessDesignClient.tsx",
            "components/runtime/PrivateFilingsPanel.tsx",
            "lib/data/handoff/useCeremonyChannel.ts",
            "lib/registries/onboardingState.ts",
            "lib/registries/useMemberProfileEditor.ts",
        ],
        rules: { "react-hooks/set-state-in-effect": "off" },
    },
    {
        // `set-state-in-effect`: `asked` must turn true only after the effect
        // has put a failed agreement back in flight; set during render, that
        // agreement would read as absent for one render before its retry.
        files: ["hooks/useProcessAgreements.ts"],
        rules: { "react-hooks/set-state-in-effect": "off" },
    },
    {
        // `refs`: the checkout keeps each order's blinding values in a ref
        // that the render fills and reads: `withCheckoutBlinding` draws a
        // missing value during render and keeps it there, so the value drawn
        // once is the value the commit later signs. Holding it in state would
        // move the draw out of the render that first needs it.
        files: ["app/(app)/s/checkout/_components/CheckoutView.tsx"],
        rules: { "react-hooks/refs": "off" },
    },
    {
        // `static-components`: the string input for a declared format is looked
        // up in the format registry (`getFieldFormatInput`), a module-level
        // map of components registered once. The lookup returns the same
        // component on every render; the compiler cannot see that.
        files: ["components/runtime/FieldControl.tsx"],
        rules: { "react-hooks/static-components": "off" },
    },
    {
        files: ["tests/**/*.{ts,tsx}"],
        rules: {
            "no-restricted-syntax": "off",
            "no-restricted-imports": "off",
        },
    },
    // The rules that refuse a test which cannot fail: a case with no
    // assertion, an assertion that runs only on one branch, an expect that is
    // never awaited or called, a focused case, a commented-out case, and two
    // cases with one title. Vitest's files first, then Playwright's.
    {
        files: ["tests/**/*.test.{ts,tsx}"],
        ignores: ["tests/e2e/**"],
        plugins: { vitest },
        rules: {
            "vitest/expect-expect": ["error", { assertFunctionNames: VITEST_ASSERTIONS }],
            "vitest/no-conditional-expect": "error",
            // Vitest's expect takes the value and an optional message.
            "vitest/valid-expect": ["error", { maxArgs: 2 }],
            "vitest/no-identical-title": "error",
            "vitest/no-focused-tests": "error",
            "vitest/no-commented-out-tests": "error",
        },
    },
    {
        files: ["tests/e2e/**/*.ts"],
        plugins: { playwright },
        rules: {
            "playwright/expect-expect": ["error", { assertFunctionNames: PLAYWRIGHT_ASSERTIONS }],
            "playwright/no-conditional-expect": "error",
            "playwright/valid-expect": "error",
            "playwright/no-identical-title": "error",
            "playwright/no-focused-test": "error",
            "playwright/no-commented-out-tests": "error",
            "playwright/missing-playwright-await": "error",
        },
    },
];

export default eslintConfig;
