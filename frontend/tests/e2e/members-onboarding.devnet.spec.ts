/**
 * members-onboarding.devnet.spec.ts
 *
 * MEMBER REGISTRATION WIZARD (lifecycle Phase 2) — the UI test that a wallet can
 * register through the real wizard (no welcome — /join owns the pitch):
 * identity → process designs → catalog → buyer → agents → endpoints → review →
 * publish, ending anchored on `MembersRegistry`, pinned to IPFS, and surfacing
 * on `/s/view` and `/discover`. The buyer step subscribes a process design the
 * wallet buys through — the pinned document must carry BOTH halves: the
 * seller's binding and the buyer's subscription.
 *
 * Process designs precede Catalog because the bindings decide which clauses the
 * seller's trades carry, and those clauses decide which item fields the
 * catalog asks for. The walk asserts that direction: on the catalog step,
 * every clause rendered belongs to a clause the BOUND process design
 * composes, and a catalog-authored clause from an unbound process design is
 * absent.
 *
 * The draft is browser-side and wallet-keyed, so the walk reloads mid-wizard
 * and walks Back, asserting the entered values are still there. (The injected
 * provider connects before first paint, so the reload here cannot reproduce
 * the async-reconnect window that used to wipe the draft — that window is
 * covered by tests/lib/onboardingStatePersistence.test.tsx.)
 *
 * Scope: ONE member, the wizard, the on-chain registration. Nothing else. It uses
 * a dedicated wallet (anvil[13]) that no other test registers, so the wizard
 * genuinely runs. The seller side is optional (a profile names a process
 * design on its seller side, its buyer side or both), so the spec asserts
 * that Next with nothing bound is accepted, then binds the SINGLE-ORDER seed
 * process design, discovered from
 * the live registry by SHAPE (one order), never by slug or list position —
 * this wallet's scenario is the bilateral single-order flow (orders-accept
 * orders from it); a multi-order or second binding would gate its checkout
 * behind co-seller designation / the method picker. This test has nothing
 * to do with how other tests get members on-chain: runtime specs DISCOVER
 * sellers from MembersRegistry → IPFS, never from here.
 *
 * Requires Anvil + ./scripts/deploy-local.sh + Kubo + the dev server.
 */
import { clampPublicGeohash } from "@figaro-protocol/sdk/clauses";
import { expect, type Page } from "@playwright/test";
import { test, gotoAsWallet } from "./devnet-multi-test";
import { assertPinnedInIpfs, holdWalletSend, discoverAnchoredProcessDesigns, discoverMembers, discoverSeedProcessDesigns, isBindingOf, primeRegisteredClauseSpecs, readLocalDeploymentConfig, type DiscoveredProcessDesign, membersRegistryAddress, registeredKeys, latestMemberProfileURI, resolveIpfsURI, designerPinnedToken } from "./devnet-helpers";
import { PROCESS_DESIGN_KIND } from '@figaro-protocol/sdk';
// The one place the seller-page route is written — the spec follows the same
// route the site links, never a second copy of the string.
import { sellerPageHref } from '@/lib/registries/memberListing';
import { WIZARD_MEMBER } from './test-helpers';

// The wizard-test member — this test's own input data. anvil[13]: an unlocked
// signer outside the buyer range (0..4) and outside every other test's seller
// set, so the wizard always runs (the wallet is never pre-registered elsewhere).
const SELLER = {
    address: WIZARD_MEMBER,
    name: "Wizard Test Bakery",
    specialty: "test bakery",
    geohash: "9q8yyk8yu",
    product: { name: "Sourdough loaf", price: "1" },
};

async function waitForMembersReady(page: import("@playwright/test").Page) {
    // /members/manage redirects an UNREGISTERED wallet straight to the
    // Identity step; a registered wallet renders the dashboard.
    await page.waitForFunction(
        () => {
            const bodyText = document.body.textContent || "";
            return bodyText.includes("View public profile")
                || window.location.pathname.startsWith("/members/identity");
        },
        null,
        { timeout: 60_000 },
    );
}

/** Walk the registration wizard as the member's wallet and register
 *  on-chain, binding EXACTLY the given process design. */
/** The wizard writes its draft to wallet-scoped localStorage in an effect after
 *  paint; a person cannot reload faster than that, but a spec can. Wait for the
 *  draft to carry `needle` before reloading, so the reload measures persistence
 *  and not the race. */
async function draftCarries(page: Page, needle: string): Promise<void> {
    await expect
        .poll(
            () => page.evaluate(
                (n: string) => Object.keys(window.localStorage).some((k) => (window.localStorage.getItem(k) ?? "").includes(n)),
                needle,
            ),
            { timeout: 15_000, message: `the wizard draft carries ${needle}` },
        )
        .toBe(true);
}

async function onboardViaWizard(
    page: import("@playwright/test").Page,
    processDesign: DiscoveredProcessDesign,
) {
    const slug = processDesign.slug;
    // The registry call's URI exists only once the profile is pinned: its
    // send is held while the review is read for its gas cost.
    const held = await holdWalletSend(page, membersRegistryAddress());
    await gotoAsWallet(page, SELLER.address, "/members/manage");
    await waitForMembersReady(page);
    await page.goto("/members/identity", { waitUntil: "domcontentloaded" });

    // Identity
    await expect(page.locator("#profile-name")).toBeVisible({ timeout: 30_000 });
    await page.locator("#profile-name").fill(SELLER.name);
    await page.locator("#profile-specialty").fill(SELLER.specialty);
    await page.locator("#profile-geohash").fill(SELLER.geohash);
    await page.getByRole("button", { name: /\+ MOCK$/ }).click();
    // The second devnet token joins acceptedTokens — a denomination the
    // buyer may pick, and a token either party may fund its bond from
    // (swap-funded-checkout orders from this seller). Default stays MOCK.
    await page.getByRole("button", { name: /\+ MPMT$/ }).click();
    await page.locator('input[name="defaultTokenAddress"]').first().check();
    await page.getByRole("button", { name: /^Next/ }).click();
    await expect(page).toHaveURL(/\/members\/processes/);

    // The draft is the seller's work: a reload must not cost them it. Reload
    // here, walk Back, and read the identity fields off the restored form.
    await draftCarries(page, SELLER.specialty);
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(page).toHaveURL(/\/members\/processes/);
    await page.getByRole("link", { name: /^← Back/ }).click();
    await expect(page).toHaveURL(/\/members\/identity/);
    await expect(page.locator("#profile-name")).toHaveValue(SELLER.name, { timeout: 30_000 });
    await expect(page.locator("#profile-specialty")).toHaveValue(SELLER.specialty);
    // The profile geohash is PUBLIC: the form clamps it to the neighborhood
    // grain on persist (the SDK's `clampPublicGeohash`), so the restored value is the
    // clamped one, never the door-grade string that was typed.
    await expect(page.locator("#profile-geohash")).toHaveValue(clampPublicGeohash(SELLER.geohash));
    await page.getByRole("button", { name: /^Next/ }).click();
    await expect(page).toHaveURL(/\/members\/processes/);

    // Process designs come BEFORE the catalog: the bindings decide which clauses
    // the seller's trades carry, and those clauses decide which item fields
    // the catalog step asks for. An update-mode run hydrates
    // the wallet's prior bindings — clear them first: this scenario's premise
    // is EXACTLY ONE single-order binding (the bilateral flow orders-accept
    // consumes), and the cleared state also makes the empty seller side
    // assertable.
    const rows = page.locator('[data-testid^="seller-process-design-row-"]');
    await rows.first().waitFor({ state: 'visible', timeout: 30_000 });
    // The binding surface tells a seller what a designer's token pin means
    // before it binds: every payment and bond under the process design moves in
    // that token. Discovered from chain — the anchored process design whose
    // process-design-scoped terms pin a token, read by its declared field — and
    // read off its row, with the pinned address verbatim.
    await primeRegisteredClauseSpecs();
    const pinned = (await discoverAnchoredProcessDesigns()).find((a) => designerPinnedToken(a) !== undefined);
    expect(pinned, 'an anchored process design whose designer pinned its token').toBeDefined();
    await expect(page.getByTestId(`seller-process-design-pinned-token-${pinned!.slug}`)).toContainText(designerPinnedToken(pinned!)!);
    // A process design with no pin carries no such note.
    const open = (await discoverAnchoredProcessDesigns()).find((a) => designerPinnedToken(a) === undefined);
    if (open) await expect(page.getByTestId(`seller-process-design-pinned-token-${open.slug}`)).toHaveCount(0);
    const checkedBoxes = page.locator('[data-testid^="seller-process-design-row-"] input[type="checkbox"]:checked');
    while (await checkedBoxes.count() > 0) {
        await checkedBoxes.first().uncheck();
    }
    // The seller side is optional: Next with nothing selected moves on to
    // the buyer step, and Back returns here to bind.
    await page.getByRole("button", { name: /^Next/ }).click();
    await expect(page).toHaveURL(/\/members\/buyer/);
    await page.goBack({ waitUntil: "domcontentloaded" });
    await expect(page).toHaveURL(/\/members\/processes/);
    await rows.first().waitFor({ state: 'visible', timeout: 30_000 });
    // Then bind the single-order seed process design, by slug from shape discovery.
    const processDesignRow = page.getByTestId(`seller-process-design-row-${slug}`);
    await processDesignRow.waitFor({ state: 'visible', timeout: 30_000 });

    // The row must read as its designer WROTE it — the name and the summary
    // from the pinned process design, compared against the process design read
    // out-of-band, with the slug secondary. A picker of bare slugs is how a
    // seller binds the wrong process design.
    if (processDesign.name) {
        await expect(processDesignRow).toContainText(processDesign.name);
    }
    if (processDesign.summary) {
        await expect(
            page.getByTestId(`seller-process-design-summary-${slug}`),
        ).toHaveText(processDesign.summary);
    }
    await expect(processDesignRow).toContainText(slug);

    await processDesignRow.locator('input[type="checkbox"]').first().check();
    // The binding survives a reload: it is the seller's declaration, held in
    // this browser under this wallet until they publish it. The binding the
    // draft holds names the process design by its full hash.
    await draftCarries(page, processDesign.processDesignHash);
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(
        page.getByTestId(`seller-process-design-row-${slug}`).locator('input[type="checkbox"]').first(),
    ).toBeChecked({ timeout: 30_000 });

    await page.getByRole("button", { name: /^Next/ }).click();
    await expect(page).toHaveURL(/\/members\/buyer/);

    // Buy through: subscribe a process design the wallet buys through. Subscribing is
    // the buying posture's verb (a profile declaration), distinct from the
    // BINDING on the step before.
    const buyerRow = page.getByTestId(`buyer-process-design-row-${slug}`);
    await buyerRow.waitFor({ state: 'visible', timeout: 30_000 });
    const buyerCheckbox = buyerRow.locator('input[type="checkbox"]').first();
    if (!(await buyerCheckbox.isChecked())) {
        await buyerCheckbox.check();
    }
    await page.getByRole("button", { name: /^Next/ }).click();
    await expect(page).toHaveURL(/\/members\/catalog/);

    // Catalog: one product. The clauses on an item derive from the
    // process designs bound on the Sell through step, so a member who binds none sees none.
    await page.locator('[id^="item-"][id$="-name"]').first().fill(SELLER.product.name);
    await page.locator('[id^="item-"][id$="-price"]').first().fill(SELLER.product.price);

    // The items survive a reload too. The restored values also mean the step
    // has hydrated, so the clauses below are read after the process design
    // process designs have had their chance to resolve.
    await draftCarries(page, SELLER.product.name);
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(page.locator('[id^="item-"][id$="-name"]').first())
        .toHaveValue(SELLER.product.name, { timeout: 30_000 });
    await expect(page.locator('[id^="item-"][id$="-price"]').first())
        .toHaveValue(SELLER.product.price);

    // Every clause on the item belongs to a clause the BOUND process design
    // composes — computed from the anchored process design, never a name list. A
    // seller of one item bound to a counter-sale process design is asked for no
    // freight class, no hazmat number, no cold-chain range.
    const composed = new Set(processDesign.agreements.flatMap((a) => Object.keys(a.clauses ?? {})));
    // The clause GROUPS are the direct children of the item's clause;
    // the field controls nest below them.
    const renderedClauseKeys = await page
        .locator('[data-testid^="item-"][data-testid$="-clauses"] > [data-testid]')
        .evaluateAll((nodes) =>
            nodes
                .map((n) => (n.getAttribute("data-testid") ?? "").split("-clause-")[1])
                .filter((key): key is string => !!key),
        );
    for (const clauseKey of renderedClauseKeys) {
        expect(
            composed.has(clauseKey),
            `the catalog asks for "${clauseKey}", which the bound process design does not compose`,
        ).toBe(true);
    }

    // And the filter BITES: a catalog-authored clause composed by some OTHER
    // anchored process design, but not by this one, has no clause here.
    const unboundClause = (await discoverAnchoredProcessDesigns())
        .filter((a) => a.slug !== slug)
        .flatMap((a) => a.agreements.flatMap((ag) => Object.keys(ag.clauses ?? {})))
        .find((clauseKey) => !composed.has(clauseKey));
    if (unboundClause) {
        await expect(page.locator(`[data-testid$="-clause-${unboundClause}"]`)).toHaveCount(0);
    }

    await page.getByRole("button", { name: /^Next/ }).click();
    await expect(page).toHaveURL(/\/members\/agents/);

    // Agents: skip
    await page.getByRole("button", { name: /^Next/ }).click();
    await expect(page).toHaveURL(/\/members\/endpoints/);

    // Endpoints: skip (device config, optional)
    await page.getByRole("button", { name: /^Next/ }).click();
    await page.waitForURL(/\/members\/review/, { timeout: 30_000 });

    // Review + publish (pin catalog + profile → register tx)
    await expect(page.getByText(SELLER.name)).toBeVisible();

    // The route the review step PROMISES the seller must be the route the site
    // serves: read the promise off the screen and hold it — the caller follows
    // it once the profile is published.
    const promisedRoute = (await page.getByTestId("review-seller-page-route").innerText()).trim();
    expect(
        promisedRoute,
        "the review step must name the seller page by the route the site serves",
    ).toBe(sellerPageHref("<address>"));
    const promisedHref = promisedRoute.replace("<address>", SELLER.address);

    await expect(page.getByTestId("review-publish-gas-cost")).toHaveCount(0);
    await page.getByTestId("review-confirm-publish").click();
    await held.whileHeld(async () => {
        await expect(page.getByTestId("review-publish-gas-cost-figure"), "the registry call's gas cost shows while the wallet asks").toBeVisible({ timeout: 30_000 });
    });
    await expect(page.getByRole("heading", { name: /Registered\.|Profile updated/i }))
        .toBeVisible({ timeout: 60_000 });
    // The receipt's own link is the same promise, as a real href. Next's
    // trailingSlash and the checksummed address are spellings, not routes:
    // compare the route (path without the trailing slash + the seller param).
    const sameRoute = (href: string) => {
        const u = new URL(href, "http://e2e");
        return `${u.pathname.replace(/\/$/, "")}?seller=${(u.searchParams.get("seller") ?? "").toLowerCase()}`;
    };
    const receiptHref = await page.getByRole("link", { name: /View public profile/ }).getAttribute("href");
    expect(sameRoute(receiptHref ?? ""), "the receipt link is the route the review promised").toBe(sameRoute(promisedHref));
    await page.getByRole("button", { name: /Continue to dashboard/ }).click();
    await page.waitForURL(/\/members\/manage\/?(\?|$)/, { timeout: 15_000 });
    await expect(page.getByRole("heading", { level: 1, name: SELLER.name })).toBeVisible({ timeout: 15_000 });
    // BOTH calls visible on the dashboard: the
    // profile view/edit above, and the onboarding wizard entry.
    await expect(page.getByTestId("link-onboarding-wizard")).toBeVisible();
    return promisedHref;
}

// Wizard + IPFS pin + register tx + multi-page reads.
test.setTimeout(240_000);

test.describe("member registration wizard (devnet)", () => {
    test("a wallet registers through the wizard — anchored on MembersRegistry, pinned, surfacing", async ({ page }) => {
        const config = readLocalDeploymentConfig();

        // The single-order seed process design, discovered from the live registry by
        // SHAPE (never a hardcoded slug): the blank one-order composition.
        // This wallet's scenario premise is the bilateral flow — exactly this
        // one binding.
        const singleOrderProcessDesign = (await discoverSeedProcessDesigns()).blank;
        expect(singleOrderProcessDesign, 'a single-order process design is anchored (run populate-test-data)').toBeTruthy();

        // Mainnet semantics: a member registers ONCE and persists. Walk the
        // wizard when this wallet isn't registered yet — or when its CURRENT
        // profile doesn't match the scenario premise (exactly the single-order
        // binding): the wizard runs in update mode and repairs the bindings.
        const latestProfileURI = () => latestMemberProfileURI(SELLER.address);
        const uriBefore = await latestProfileURI();
        let conformant = false;
        if (uriBefore) {
            const doc = await (await fetch(resolveIpfsURI(uriBefore))).json();
            const bindings = (doc.processBindings ?? []) as Array<{ processDesignHash?: string }>;
            // Premise: exactly the single-order binding AND both devnet tokens
            // accepted (the permit token is the swap-funded leg's input set —
            // an older single-token profile gets repaired in update mode).
            const acceptedTokens = (doc.acceptedTokens ?? []) as Array<{ address?: string }>;
            const permitToken = (config.permitTokenAddress ?? "").toLowerCase();
            // The buyer half is part of the premise: at least one subscription.
            // An older seller-only profile gets repaired in update mode.
            const buyerSubs = (doc.buyerProcessDesigns ?? []) as Array<{ processDesignHash: string }>;
            conformant = bindings.length === 1 && isBindingOf(bindings[0], singleOrderProcessDesign!.processDesignHash)
                && !!permitToken
                && acceptedTokens.some((t) => t.address?.toLowerCase() === permitToken)
                && buyerSubs.length >= 1;
        }
        let promisedSellerPage: string | undefined;
        if (!uriBefore || !conformant) {
            promisedSellerPage = await onboardViaWizard(page, singleOrderProcessDesign!);
        }

        // ── Anchored on MembersRegistry, profile URI on IPFS ─────────────────
        const profileURI = await latestProfileURI();
        expect(profileURI).toMatch(/^ipfs:\/\//);

        // ── Pinned in IPFS — proof of persistence ───────────────────────────
        await assertPinnedInIpfs(profileURI!.slice("ipfs://".length));

        // ── The buyer half landed in the pinned document — read OUT-OF-BAND
        // from IPFS, never from the screen that claims to have written it.
        {
            const doc = await (await fetch(resolveIpfsURI(profileURI!))).json();
            const buyerSubs = (doc.buyerProcessDesigns ?? []) as Array<{ processDesignHash: string }>;
            expect(buyerSubs.length, "the buyer's process design subscription is in the pinned profile").toBeGreaterThanOrEqual(1);
            const tokens = (doc.acceptedTokens ?? []) as Array<{ address?: string }>;
            const permitToken = (readLocalDeploymentConfig().permitTokenAddress ?? "").toLowerCase();
            expect(
                tokens.some((t) => t.address?.toLowerCase() === permitToken),
                "the second accepted token is in the pinned profile",
            ).toBe(true);
            expect(
                buyerSubs.some((s) => s.processDesignHash.toLowerCase() === singleOrderProcessDesign!.processDesignHash.toLowerCase()),
                "the subscription is the process design the buyer step subscribed",
            ).toBe(true);
        }

        // ── Surfaces where a buyer finds it: its page + /discover ───────────
        // Follow the route the review step promised — the seller's page must
        // be there. On the conformant-skip path there was no promise to read,
        // so the route comes from the helper the promise is rendered from.
        const sellerPage = promisedSellerPage ?? sellerPageHref(SELLER.address);
        await page.goto(`${sellerPage}&e2e=devnet`, { waitUntil: "domcontentloaded" });
        const detail = page.getByTestId("member-detail-view");
        // No reload: a member that shows only after one is the discovery defect, not a pass.
        await detail.waitFor({ state: "visible", timeout: 30000 });
        await expect(detail).toContainText(SELLER.name);
        await expect(detail).toContainText(SELLER.product.name);

        await page.goto("/discover?e2e=devnet", { waitUntil: "domcontentloaded" });
        const cards = page.getByTestId("member-card");
        await expect(cards.first()).toBeVisible({ timeout: 30000 });
        await expect(
            cards.filter({ hasText: SELLER.name }).first(),
            `seller "${SELLER.name}" should surface on /discover`,
        ).toBeVisible({ timeout: 15000 });

        // ── The live stake is the one surfacing condition: every member
        // with a live stake lists, whether or not its profile binds a process
        // design the list of keys holds. Computed from chain — never a name
        // roster: a member WITHOUT an anchored binding must be present too.
        const [published, allSellers] = await Promise.all([
            registeredKeys(PROCESS_DESIGN_KIND),
            discoverMembers(),
        ]);
        const anchoredHashes = new Set(published.map((e) => (e.args.key as string).toLowerCase()));
        const unbound = allSellers.filter(
            (s) => !s.processBindings.some((b) => anchoredHashes.has(b.processDesignHash?.toLowerCase())),
        );
        for (const member of unbound.slice(0, 5)) {
            await expect(
                cards.filter({ hasText: member.name }).first(),
                `member "${member.name}" (no anchored binding, live stake) must surface on /discover`,
            ).toBeVisible({ timeout: 15000 });
        }

        // ── /members/manage dashboard carries BOTH calls:
        // the profile view/edit, and the onboarding-wizard entry. Runs on
        // every pass, including the conformant-skip path.
        await gotoAsWallet(page, SELLER.address, "/members/manage?e2e=devnet");
        await expect(page.getByRole("heading", { level: 1, name: SELLER.name })).toBeVisible({ timeout: 30_000 });
        await expect(page.getByTestId("link-onboarding-wizard")).toBeVisible();
    });
});
