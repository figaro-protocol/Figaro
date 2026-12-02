/**
 * member-withdraw.devnet.spec.ts
 *
 * MembersRegistry's reclaim path on the registration stake, which is TWO
 * steps and this spec drives both through the UI:
 *
 *   requestWithdrawal()  de-surfaces IMMEDIATELY — the guard clears, discovery
 *                        drops the member, re-registration is allowed at once
 *   withdraw()           releases the ETH, once `withdrawalCooldown` has passed
 *
 * The split is the anti-rage-quit mechanism: a stake reclaimable the instant
 * you left would price nothing, because one stake would serve identity after
 * identity. The local deploy (`scripts/deploy-local.sh` runs
 * `script/Deploy.s.sol`, which calls `_deployRegistries(0.001 ether,
 * 0.001 ether, 0)`) sets the withdrawal wait to 0, so both steps run in one
 * test without warping a chain the frontend shares. The 28 days in
 * `script/DeployBase.s.sol` are the public networks' deploy. The wait's own
 * behavior is covered in Foundry against a non-zero value.
 *
 * `members-onboarding.devnet.spec.ts` covers the register path; this covers
 * leave → claim: /members/manage dashboard → Begin → Confirm and leave → receipt →
 * Continue → pending-stake notice → Reclaim stake → ETH actually moves →
 * reclaim receipt (its hash read back from chain) → Continue → the wizard.
 *
 * Requires: Anvil + ./deploy-local.sh
 *   NEXT_PUBLIC_MEMBERS_REGISTRY must be set in .env.local.
 */
import { test, expect, gotoAsWallet, ANVIL_ACCOUNTS } from './devnet-multi-test';
import {
    createPublicClient,
    http,
    type Hex,
} from 'viem';
import {
    readLocalDeploymentConfig,
    seedRegisteredMember,
    RPC_URL,
    LOCAL_ANVIL,
} from './devnet-helpers';
import { MEMBERS_REGISTRY_ABI } from '@figaro-protocol/sdk';
import { ANVIL_KEYS } from '../anvilAccounts';


// gotoAsWallet connects the page as the dedicated anvil[3] wallet
// with the on-chain registration we seed below.
// anvil[3] — a wallet DEDICATED to this spec: it ends each run de-surfaced,
// which would sabotage any spec that keeps its wallet persistently
// registered (anvil[0] is member-edit-ui's, anvil[1] place-order's).
const SELLER_KEY = ANVIL_KEYS[3];
const SELLER_ADDR = ANVIL_ACCOUNTS[3];

function getRegistryAddress(): Hex {
    const config = readLocalDeploymentConfig();
    const addr = (process.env.NEXT_PUBLIC_MEMBERS_REGISTRY
        ?? config.membersRegistry
        ?? '') as Hex;
    if (!addr || addr.length !== 42) {
        throw new Error('NEXT_PUBLIC_MEMBERS_REGISTRY not set — run ./deploy-local.sh');
    }
    return addr;
}

const publicClient = () => createPublicClient({ chain: LOCAL_ANVIL, transport: http(RPC_URL) });

/** The live-stake guard the RPGF path reads — true only while surfaced. */
async function isSurfaced(): Promise<boolean> {
    return await publicClient().readContract({
        address: getRegistryAddress(),
        abi: MEMBERS_REGISTRY_ABI,
        functionName: 'registered',
        args: [SELLER_ADDR as Hex],
    }) as boolean;
}

test.describe('MembersRegistry leave + claim (devnet)', () => {

    test('leaving de-surfaces at once; the stake is reclaimed separately', async ({ page }) => {
        // Canonical idempotent seeder: this wallet ends each run de-surfaced,
        // so the helper's event-diff check routes re-runs through `register`;
        // a crashed run that left it registered routes through `updateProfile`.
        await seedRegisteredMember({
            walletKey: SELLER_KEY,
            profile: { name: 'Withdraw Spec Seller' },
        });

        await gotoAsWallet(page, SELLER_ADDR, '/members/manage?e2e=devnet');

        // The leave row's Begin button renders only on the registered member's
        // dashboard; the header above it also says "leave the registry", so
        // that text alone does not prove the dashboard is up.
        const begin = page.getByRole('button', { name: /^Begin$/ });
        await begin.waitFor({ state: 'visible', timeout: 30000 });
        await begin.click();

        const registry = getRegistryAddress();
        const client = publicClient();
        const deposit = await client.readContract({
            address: registry, abi: MEMBERS_REGISTRY_ABI, functionName: 'registrationDeposit',
        }) as bigint;
        const registryBefore = await client.getBalance({ address: registry });
        const pendingBefore = (await client.readContract({
            address: registry, abi: MEMBERS_REGISTRY_ABI,
            functionName: 'pendingDeposit', args: [SELLER_ADDR as Hex],
        })) as bigint;

        expect(await isSurfaced(), 'surfaced before leaving').toBe(true);

        // ── Step 1: leave ────────────────────────────────────────────────
        const confirmBtn = page.getByRole('button', { name: /^Confirm and leave$/ });
        await confirmBtn.waitFor({ timeout: 10000 });
        await confirmBtn.click();

        await expect(page.getByText(/You have left the registry/)).toBeVisible({ timeout: 30000 });
        await expect(page.getByText(/^Tx:\s+0x[0-9a-fA-F]+/)).toBeVisible();

        // De-surfaced IMMEDIATELY — this is what ends discovery and RPGF
        // eligibility, and it happens while the ETH is still held.
        expect(await isSurfaced(), 'de-surfaced at request, not at claim').toBe(false);
        expect(
            await client.getBalance({ address: registry }),
            'the stake has NOT moved yet — leaving does not return it',
        ).toBe(registryBefore);
        // DELTA, not absolute: a prior run that left a request unclaimed leaves a
        // balance behind (requests accumulate by design), so an absolute assert
        // would fail on a re-used chain for the wrong reason.
        expect(
            (await client.readContract({
                address: registry, abi: MEMBERS_REGISTRY_ABI,
                functionName: 'pendingDeposit', args: [SELLER_ADDR as Hex],
            })) as bigint - pendingBefore,
            'exactly this registration\'s stake became pending',
        ).toBe(deposit);

        // ── Step 2: claim ────────────────────────────────────────────────
        // Dismissing the receipt drops the wallet to the unregistered view —
        // where the pending-stake notice must still be reachable, or the ETH
        // would be stranded behind a screen this wallet can no longer see.
        await page.getByRole('button', { name: /^Continue$/ }).click();

        const claimBtn = page.getByRole('button', { name: /^Reclaim stake$/ });
        await claimBtn.waitFor({ timeout: 30000 });
        await expect(claimBtn).toBeEnabled(); // the local deploy sets the withdrawal wait to 0
        await claimBtn.click();

        // The claim shows what happened: the receipt holds the reclaimed
        // amount and the transaction, and stays until the member continues.
        const reclaimReceipt = page.getByTestId('stake-reclaim-receipt');
        await expect(reclaimReceipt).toBeVisible({ timeout: 30000 });
        await expect(reclaimReceipt.getByText(/stake is back in your wallet/)).toBeVisible();
        const txLine = reclaimReceipt.getByText(/^Tx:\s+0x[0-9a-fA-F]{64}/);
        await expect(txLine).toBeVisible();
        const claimHash = (await txLine.innerText()).match(/0x[0-9a-fA-F]{64}/)![0] as Hex;
        // The hash the screen shows is a mined, successful withdraw — read
        // out of band, never from the screen that claims it.
        const claimReceipt = await client.getTransactionReceipt({ hash: claimHash });
        expect(claimReceipt.status, 'the reclaim transaction the receipt names succeeded').toBe('success');
        expect(claimReceipt.to?.toLowerCase(), 'the reclaim transaction went to the MembersRegistry').toBe(registry.toLowerCase());

        await expect
            .poll(async () => (await client.getBalance({ address: registry })).toString(), { timeout: 30000 })
            // `withdraw` pays the whole pending sum: this request's stake and
            // any a crashed earlier run left unclaimed.
            .toBe((registryBefore - pendingBefore - deposit).toString());
        expect(
            (await client.readContract({
                address: registry, abi: MEMBERS_REGISTRY_ABI,
                functionName: 'pendingDeposit', args: [SELLER_ADDR as Hex],
            })) as bigint,
            'nothing stays pending after the reclaim',
        ).toBe(0n);

        // Continue refetches; with nothing owed, the wallet goes to the wizard.
        await reclaimReceipt.getByRole('button', { name: /^Continue$/ }).click();
        await expect(page).toHaveURL(/\/members\/identity/, { timeout: 30000 });
    });
});
