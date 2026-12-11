/**
 * member-edit-ui.devnet.spec.ts
 *
 * Phase 4 C4a-d of the e2e remediation plan: UI coverage of the four
 * `/members/edit/<route>` surfaces. The `MembersRegistry.updateProfile`
 * contract path lives in Foundry (MembersRegistryTest) — no Playwright spec
 * duplicates that coverage at the viem tier; this spec instead
 * drives the path through the UI forms so the round-trip
 * (fetch → hydrate → edit → re-pin → tx → redirect) is covered as a
 * single live system.
 *
 * Routes covered:
 *   /members/edit/identity   — change name, submit via OnboardingProfileForm
 *   /members/edit/catalog  — Delete-catalog affordance (clear catalogURI)
 *   /members/edit/agents     — set MCP endpoint, submit
 *   /members/edit/processes — toggle a registered assembly on, submit
 *
 * Each test seeds anvil[23], a wallet no other spec uses, as a registered
 * member with a fresh
 * profile pinned to IPFS, then drives the edit form. Each assertion
 * verifies exactly one new `MemberProfileUpdated` event with a
 * metadataURI distinct from the initial registration URI, then reads the
 * profile that URI pins back from IPFS and asserts the field the form edited
 * carries the value the spec entered (and the fields it did not edit survive).
 *
 * Requires: Anvil + ./deploy-local.sh + Kubo daemon at NEXT_PUBLIC_IPFS_API_URL.
 */
import { test, expect, ANVIL_ACCOUNTS, gotoAsWallet } from './devnet-multi-test';
import {
    createPublicClient,
    http,
    type Hex,
} from 'viem';
import {
    chainProfileReader,
    holdWalletSend,
    isBindingOf,
    latestMemberProfileURI,
    pinJSONToIPFS,
    readLocalDeploymentConfig,
    referenceProcessDesignHash,
    seedRegisteredMember,
    RPC_URL,
    LOCAL_ANVIL,
} from './devnet-helpers';
import { KEY_REGISTRY_ABI, PROCESS_DESIGN_KIND, MEMBERS_REGISTRY_ABI, type MemberProfileMetadata } from '@figaro-protocol/sdk';
import { deriveProcessDesignSlug } from '@/lib/shared/assembly';
import { ANVIL_KEYS } from '../anvilAccounts';
import { ZERO_ADDRESS } from '@/lib/shared/evm';


// A wallet no other spec uses: the edits never touch the suite's default
// buyer's profile.
const SELLER_KEY = ANVIL_KEYS[23];
const SELLER = ANVIL_ACCOUNTS[23] as Hex;

function requireEnv(name: string): Hex {
    const v = process.env[name] as Hex | undefined;
    if (!v || v.length !== 42) throw new Error(`${name} not set — run ./deploy-local.sh`);
    return v;
}

function getMembersRegistry(): Hex {
    const config = readLocalDeploymentConfig();
    return (process.env.NEXT_PUBLIC_MEMBERS_REGISTRY ?? config.membersRegistry ?? '') as Hex;
}

function getProcessRegistry(): Hex {
    const config = readLocalDeploymentConfig();
    return (process.env.NEXT_PUBLIC_KEY_REGISTRY ?? config.keyRegistry ?? '') as Hex;
}

/**
 * Poll the chain for one MemberProfileUpdated event with a metadataURI
 * different from the seeded one. Decoupled from any UI redirect path —
 * the contract event is the system-of-record for "the edit shipped".
 *
 * The SellerEditX components do a post-success refetch + router.push;
 * during that brief window the page renders "Reading registry…" while
 * navigation is pending. If the navigation hangs (which has happened on
 * some routes here, mid-migration), the redirect-based test waits
 * indefinitely while the actual on-chain tx has already confirmed. This
 * helper checks the actual proof.
 */
async function waitForOneUpdateEvent(
    seller: Hex,
    blockBefore: bigint,
    initialURI: string,
    timeoutMs = 60_000,
): Promise<{ metadataURI: string }> {
    const registry = getMembersRegistry();
    const publicClient = createPublicClient({ chain: LOCAL_ANVIL, transport: http(RPC_URL) });
    // eth_getLogs is fromBlock-INCLUSIVE, and `blockBefore` (the pre-test
    // head) is usually the exact block carrying the PREVIOUS test's or
    // repeat-iteration's update event. Including it let a foreign distinct
    // event satisfy the exactly-one check instantly (a false pass) — or,
    // when this test's own tx mined before the first poll, push the count
    // to two and deadlock the poll into its timeout (the assemblies-toggle
    // flake, root-caused from the persisted chain's block
    // timestamps). This test's events all mine strictly after blockBefore.
    const fromBlock = blockBefore + 1n;
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        const events = await publicClient.getContractEvents({
            address: registry, abi: MEMBERS_REGISTRY_ABI,
            eventName: 'MemberProfileUpdated',
            args: { member: seller },
            fromBlock,
        });
        // On the PERSISTED devnet the idempotent seeder itself emits an
        // updateProfile event carrying initialURI — exclude it, then require
        // exactly ONE distinct update (the UI edit; no double-fire).
        const uiUpdates = events.filter((e) => e.args.metadataURI !== initialURI);
        if (uiUpdates.length === 1) {
            return { metadataURI: uiUpdates[0].args.metadataURI as string };
        }
        if (uiUpdates.length > 1) {
            // A genuine double-fire is a failure NOW, not a poll condition —
            // waiting can never un-emit an event.
            throw new Error(
                `Expected exactly one MemberProfileUpdated distinct from ${initialURI}, found ${uiUpdates.length}`,
            );
        }
        await new Promise((r) => setTimeout(r, 1000));
    }
    throw new Error(
        `Timed out after ${timeoutMs}ms waiting for MemberProfileUpdated event distinct from ${initialURI}`,
    );
}

/**
 * The profile the UI's update anchored, read back out of band: the latest
 * metadataURI MembersRegistry holds for the member must be the one the UI's
 * event carried, and the document it pins must parse. The caller asserts the
 * edited field on what this returns.
 */
async function anchoredProfile(seller: Hex, metadataURI: string): Promise<MemberProfileMetadata> {
    expect(await latestMemberProfileURI(seller), 'the UI update is the anchored profile').toBe(metadataURI);
    const profile = await chainProfileReader()(seller);
    expect(profile, `the profile pinned at ${metadataURI} parses`).not.toBeNull();
    return profile!;
}

test.describe('Seller edit UI surfaces (devnet)', () => {
    // PERSISTED, like mainnet: no chain snapshot/revert. Each test re-seeds
    // anvil[23]'s profile to its baseline via the idempotent seeder (register
    // once, updateProfile thereafter) and leaves its edits behind.
    let blockBefore: bigint;

    test.beforeEach(async () => {
        const publicClient = createPublicClient({ chain: LOCAL_ANVIL, transport: http(RPC_URL) });
        blockBefore = await publicClient.getBlockNumber();
    });

    // IPFS pin + register + form mount + tx + receipt + IPFS re-pin add up.
    test.setTimeout(180_000);

    test('/members/edit/identity — change name, submit, MemberProfileUpdated emits', async ({ page }) => {
        const seller = SELLER;
        const tokenAddress = requireEnv('NEXT_PUBLIC_TOKEN_ADDRESS');
        const seeded = await seedRegisteredMember({
            walletKey: SELLER_KEY,
            profile: {
                name: 'Initial Name',
                description: 'Initial description.',
                acceptedTokens: [{ address: tokenAddress, symbol: 'MOCK', chainId: 31337 }],
                defaultTokenAddress: tokenAddress,
            },
        });
        expect(seeded.address.toLowerCase()).toBe(seller.toLowerCase());

        // The update's URI exists only once the save has pinned the profile:
        // its send is held while the page is read for its gas cost.
        const held = await holdWalletSend(page, getMembersRegistry());
        await gotoAsWallet(page, SELLER, '/members/edit/identity?e2e=devnet', { waitUntil: 'domcontentloaded' });

        // Wallet auto-connects via ?e2e=devnet. The form mounts once the
        // existing-profile IPFS fetch + onboarding-state seed complete —
        // we gate on the name input becoming editable with the seeded value.
        await expect(page.locator('#profile-name')).toHaveValue('Initial Name', { timeout: 30000 });
        // No gas cost before the click: the call does not exist yet.
        await expect(page.getByTestId('member-profile-update-gas-cost')).toHaveCount(0);

        // Edit the name. Submit kicks off re-pin → updateProfile → on-chain event.
        await page.locator('#profile-name').fill('Renamed Seller');
        await page.getByRole('button', { name: 'Save changes' }).click();
        await held.whileHeld(async () => {
            await expect(page.getByTestId('member-profile-update-gas-cost-figure'), "updateProfile's gas cost shows while the wallet asks").toBeVisible({ timeout: 30000 });
        });

        const { metadataURI } = await waitForOneUpdateEvent(seller, blockBefore, seeded.profileURI);
        expect(metadataURI).toMatch(/^ipfs:\/\/[A-Za-z0-9]+/);

        // Out-of-band: the pinned profile carries the name the spec typed.
        const profile = await anchoredProfile(seller, metadataURI);
        expect(profile.name).toBe('Renamed Seller');

        // On a confirmed update the success effect redirects to /members/manage.
        await expect(page).toHaveURL(/\/members\/manage\/?(\?|$)/, { timeout: 30_000 });
    });

    test('/members/edit/catalog — Delete-catalog affordance dispatches updateProfile', async ({ page }) => {
        const seller = SELLER;
        const tokenAddress = requireEnv('NEXT_PUBLIC_TOKEN_ADDRESS');

        // Pin a catalog document so `existingProfile.catalogURI` is set.
        // MemberCatalogMetadata shape per `parseMemberCatalogDocument`:
        // every menu item requires `id`, `name`, `price`, `category`, `available`.
        const { uri: catalogURI } = await pinJSONToIPFS({
            subjectAddress: seller,
            items: [{
                id: 'item-1',
                name: 'Test item',
                price: '1.00',
                category: 'Test',
                available: true,
            }],
            version: '1.0.0',
        });
        const seeded = await seedRegisteredMember({
            walletKey: SELLER_KEY,
            profile: {
                name: 'Seller with Catalog',
                catalogURI,
                acceptedTokens: [{ address: tokenAddress, symbol: 'MOCK', chainId: 31337 }],
                defaultTokenAddress: tokenAddress,
            },
        });

        await gotoAsWallet(page, SELLER, '/members/edit/catalog?e2e=devnet', { waitUntil: 'domcontentloaded' });

        // Form mounts when the catalog load resolves. The Delete
        // affordance is at the bottom — its first state is a muted link.
        const deleteToggle = page.getByRole('button', { name: 'Delete catalog entirely' });
        await expect(deleteToggle).toBeVisible({ timeout: 30000 });
        await deleteToggle.click();

        // Confirm-delete reveals; click it to fire `updater.save({}, {clear:['catalogURI']})`.
        await page.getByRole('button', { name: 'Confirm delete' }).click();

        // The on-chain event is the system-of-record that the edit shipped.
        const { metadataURI } = await waitForOneUpdateEvent(seller, blockBefore, seeded.profileURI);

        // Out-of-band: the pinned profile no longer points at the catalog the
        // spec seeded, and the rest of the profile survived the clear.
        const profile = await anchoredProfile(seller, metadataURI);
        expect(profile.catalogURI, `the profile still points at ${catalogURI}`).toBeUndefined();
        expect(profile.name).toBe('Seller with Catalog');

        // On a confirmed update the success effect redirects to /members/manage.
        await expect(page).toHaveURL(/\/members\/manage\/?(\?|$)/, { timeout: 30_000 });
    });

    test('/members/edit/agents — set MCP endpoint, submit, MemberProfileUpdated emits', async ({ page }) => {
        const consoleErrors: string[] = [];
        page.on('console', (m) => {
            if (m.type() === 'error') consoleErrors.push(m.text());
        });
        const seller = SELLER;
        const tokenAddress = requireEnv('NEXT_PUBLIC_TOKEN_ADDRESS');
        const seeded = await seedRegisteredMember({
            walletKey: SELLER_KEY,
            profile: {
                name: 'Agent Seller',
                acceptedTokens: [{ address: tokenAddress, symbol: 'MOCK', chainId: 31337 }],
                defaultTokenAddress: tokenAddress,
            },
        });

        await gotoAsWallet(page, SELLER, '/members/edit/agents?e2e=devnet', { waitUntil: 'domcontentloaded' });

        await expect(page.locator('#agent-mcp')).toBeVisible({ timeout: 30000 });
        const mcpUrl = 'https://agent.example.com/mcp';
        await page.locator('#agent-mcp').fill(mcpUrl);
        await page.getByRole('button', { name: 'Save changes' }).click();
        const { metadataURI } = await waitForOneUpdateEvent(seller, blockBefore, seeded.profileURI);

        // Out-of-band: the pinned profile carries the MCP endpoint the spec typed.
        const profile = await anchoredProfile(seller, metadataURI);
        expect(profile.services?.mcp).toBe(mcpUrl);
        expect(profile.name).toBe('Agent Seller');

        // On a confirmed update the success effect redirects to /members/manage.
        await expect(page).toHaveURL(/\/members\/manage\/?(\?|$)/, { timeout: 30_000 });

        // Diagnostic: confirm the render-loop bug is fixed. Pre-fix, the
        // `MemberEditAgents` component fired "Maximum update depth
        // exceeded" repeatedly after click. Post-fix (memoized refetch +
        // setData dedupe in `useMemberProfile`), no such warning.
        const loopErrors = consoleErrors.filter((e) => /Maximum update depth/i.test(e));
        expect(loopErrors, `Expected no Maximum-update-depth warnings; saw: ${loopErrors.join(' | ')}`).toEqual([]);
    });

    test('/members/edit/processes — toggle published assembly on, submit, MemberProfileUpdated emits', async ({ page }) => {
        const seller = SELLER;
        const tokenAddress = requireEnv('NEXT_PUBLIC_TOKEN_ADDRESS');

        // 1. The process design to bind: the point-of-sale reference the deploy
        //    anchors, whose stake is live (read out of band), never the last
        //    design another spec registered, which may be withdrawn.
        const publicClient = createPublicClient({ chain: LOCAL_ANVIL, transport: http(RPC_URL) });
        const processDesignHash = referenceProcessDesignHash('pos.json');
        const [registeredBy, , withdrawn] = await publicClient.readContract({
            address: getProcessRegistry(), abi: KEY_REGISTRY_ABI, functionName: 'standing', args: [PROCESS_DESIGN_KIND, processDesignHash],
        });
        expect(registeredBy, 'the point-of-sale process design is registered — run the deploy and the seeding first').not.toBe(ZERO_ADDRESS);
        expect(withdrawn, 'its stake is live, so the edit form offers it').toBe(false);
        const slug = deriveProcessDesignSlug(processDesignHash);

        // 2. Register the seller (separate from the assembly author —
        //    same key here, fine). Seller starts with no bindings.
        const seeded = await seedRegisteredMember({
            walletKey: SELLER_KEY,
            profile: {
                name: 'Assemblies Seller',
                acceptedTokens: [{ address: tokenAddress, symbol: 'MOCK', chainId: 31337 }],
                defaultTokenAddress: tokenAddress,
            },
        });

        await gotoAsWallet(page, SELLER, '/members/edit/processes?e2e=devnet', { waitUntil: 'domcontentloaded' });

        // The assembly row carries `seller-assembly-row-<slug>` testid.
        const assemblyRow = page.getByTestId(`seller-assembly-row-${slug}`);
        await expect(assemblyRow).toBeVisible({ timeout: 30000 });
        await assemblyRow.locator('input[type="checkbox"]').first().check();

        await page.getByRole('button', { name: 'Save changes' }).click();
        const { metadataURI } = await waitForOneUpdateEvent(seller, blockBefore, seeded.profileURI);

        // Out-of-band: the pinned profile binds the assembly the spec toggled on.
        const profile = await anchoredProfile(seller, metadataURI);
        expect(
            (profile.processBindings ?? []).some((b) => isBindingOf(b, processDesignHash)),
            `the pinned profile binds ${processDesignHash}`,
        ).toBe(true);
        expect(profile.name).toBe('Assemblies Seller');

        // On a confirmed update the success effect redirects to /members/manage.
        await expect(page).toHaveURL(/\/members\/manage\/?(\?|$)/, { timeout: 30_000 });
    });
});
