/**
 * THE PUBLIC REGISTRIES, READ ONLY — the walletless half of the public
 * rehearsal. No key, no stake, no ETH: it discovers every registered clause,
 * registered agreement, anchored process design, and registered member from the chain (chunked scans from
 * the deployment block — a public gateway caps one eth_getLogs) and holds the
 * registry explorer to it: exactly those rows, and every row's pinned content
 * RESOLVED through the site's gateway chain (a name, an article, a profile —
 * never an identity standing in for content the gateway has not served).
 * The explorer renders a row only once its content has resolved
 * (`components/registries/RegistryExplorer.tsx`: a clause without its spec,
 * an agreement without its document, a process design that did not hydrate
 * and a member without a profile are skipped), so a row set equal to the
 * chain's is a set of resolved rows; `registry-loading` gone says the
 * registry read has finished.
 * Runs against Sepolia with E2E_CHAIN=sepolia (the sepolia project) and
 * against the devnet without it (the same spec, the local node), so the
 * check itself is rehearsed before it is trusted on the public network. The
 * devnet CI lane runs it on the bare genesis `scripts/deploy-local.sh` leaves
 * (clauses, the reference process designs' agreements, the reference process designs;
 * no member), before any test population. Free to run any time — a nudge
 * lands, this says whether the site shows it.
 */
import { test, expect } from '@playwright/test';
import { KEY_REGISTRY_ABI, CLAUSE_KIND, AGREEMENT_KIND, PROCESS_DESIGN_KIND, MEMBERS_REGISTRY_ABI, agreementHashOf } from '@figaro-protocol/sdk';
import { deriveProcessDesignSlug } from '@/lib/shared/processDesign';
import { E2E_CHAIN, readRegisteredAgreementDocument, scanContractEvents, localPublicClient, keyRegistryAddress, membersRegistryAddress, isRegisteredMember } from './devnet-helpers';

test.describe('PUBLIC REGISTRIES — the explorer shows exactly what the chain holds, content resolved', () => {
    test.setTimeout(E2E_CHAIN === 'sepolia' ? 600_000 : 300_000);
    // Public gateways: seconds through the dedicated gateway, minutes if a
    // fresh pin has to come through the fallback; the local node: instant.
    const RESOLVE_TIMEOUT = E2E_CHAIN === 'sepolia' ? 300_000 : 60_000;

    test('clauses, agreements, process designs, members: row set == chain, every row resolved', async ({ page }) => {
        const publicClient = localPublicClient();
        /** The keys the key registry logged under `kind` for one of its events, scanned from the deployment block. */
        const keysLogged = async (eventName: 'Registered' | 'DepositWithdrawn', kind: `0x${string}`) =>
            (await scanContractEvents(publicClient, { address: keyRegistryAddress(), abi: KEY_REGISTRY_ABI, eventName, args: { kind } }))
                .map((e) => (e.args as { key?: `0x${string}` }).key);
        const lowered = (keys: readonly (string | undefined)[]) => new Set(keys.map((key) => String(key ?? '').toLowerCase()).filter(Boolean));
        const slugsOf = (keys: readonly (`0x${string}` | undefined)[]) => new Set(keys.map((key) => deriveProcessDesignSlug(key as `0x${string}`)));
        /** The explorer's rows, each named by its `attribute` less `prefix`, are exactly `expected`, and the registry read has finished. */
        const expectRowSet = async (attribute: 'id' | 'data-testid', prefix: string, expected: ReadonlySet<string>, { lowercase = false } = {}) => {
            const rows = page.locator(`li[${attribute}^="${prefix}"]`);
            await expect.poll(async () => (await rows.evaluateAll(
                (els, [attr, pre, lower]) => els.map((e) => (e.getAttribute(attr) ?? '').replace(pre, '')).map((id) => (lower ? id.toLowerCase() : id)),
                [attribute, prefix, lowercase] as const,
            )).sort(), { timeout: 60_000 }).toEqual([...expected].sort());
            await expect(page.getByTestId('registry-loading'), 'the registry read has finished').toHaveCount(0, { timeout: RESOLVE_TIMEOUT });
        };

        // ── Truth: the four event streams, from the deployment block ──
        const clauseKeys = lowered(await keysLogged('Registered', CLAUSE_KIND));
        const agreementHashes = lowered(await keysLogged('Registered', AGREEMENT_KIND));
        const slugs = slugsOf(await keysLogged('Registered', PROCESS_DESIGN_KIND));
        // A registration whose stake is withdrawn keeps its binding readable (a
        // row in the explorer, never cleared), and nothing about its content is
        // asserted here — on the public network a withdrawn registration's
        // document may be keyed under another format than the one in force, so
        // it need not key to its registration and a process design over it need not
        // hydrate.
        // A clause whose stake is withdrawn leaves the explorer's default view,
        // which is the live-stake set, and stays in the `stake=all` view: its
        // binding is permanent and a key registers once, so withdrawn is final.
        const withdrawnClauses = lowered(await keysLogged('DepositWithdrawn', CLAUSE_KIND));
        const liveClauseKeys = new Set([...clauseKeys].filter((key) => !withdrawnClauses.has(key)));
        const withdrawnAgreements = lowered(await keysLogged('DepositWithdrawn', AGREEMENT_KIND));
        const withdrawnSlugs = slugsOf(await keysLogged('DepositWithdrawn', PROCESS_DESIGN_KIND));
        const memberEvents = await scanContractEvents(publicClient, { address: membersRegistryAddress(), abi: MEMBERS_REGISTRY_ABI, eventName: 'MemberRegistered' });
        const members = new Set(memberEvents.map((e) => String((e.args as { member?: string }).member ?? '').toLowerCase()).filter(Boolean));
        expect(clauseKeys.size, 'the registry holds clauses').toBeGreaterThan(0);
        expect(agreementHashes.size, 'the registry holds agreements').toBeGreaterThan(0);
        expect(slugs.size, 'the registry holds process designs').toBeGreaterThan(0);
        // The members with a live stake: `MembersRegistry.registered` reads the
        // live stake, which a withdrawal request ends at once. The public
        // network's genesis registers the founder's and the DAO's profiles; a
        // bare devnet genesis registers none, so only the public network must
        // hold one.
        const liveMembers = new Set<string>();
        for (const member of members) {
            if (await isRegisteredMember(member as `0x${string}`)) liveMembers.add(member);
        }
        expect(liveMembers.size, E2E_CHAIN === 'sepolia' ? 'the registry holds members with a live stake' : 'the member count is read')
            .toBeGreaterThanOrEqual(E2E_CHAIN === 'sepolia' ? 1 : 0);

        // ── Clauses: the default view is the chain's live-stake set, and the
        //    `stake=all` view is every registration the chain holds, the
        //    withdrawn ones included; every spec resolved; every heading a real
        //    article ──
        await page.goto('/registries?family=clauses');
        await expectRowSet('id', 'clause-', liveClauseKeys, { lowercase: true });
        await expect(page.getByTestId('registry-count')).toContainText(`${liveClauseKeys.size} of ${liveClauseKeys.size} clauses with a live stake`);
        await page.goto('/registries?family=clauses&stake=all');
        await expectRowSet('id', 'clause-', clauseKeys, { lowercase: true });
        const headings = await page.getByRole('heading', { level: 3 }).allTextContents();
        for (const h of headings) expect(h, 'a heading is an article, not a content state').not.toMatch(/content (not served|unavailable)/);

        // ── Agreements: each registration's pinned document, fetched through the
        //    gateway chain out of band, re-keys to the registry's key; the
        //    explorer shows exactly the chain's registrations, each with its key
        //    and its designer of record (the binding, read by key — a scan
        //    discovers, a state read decides). ──
        const agreementBindings = new Map<string, `0x${string}`>();
        for (const key of agreementHashes) {
            const read = await readRegisteredAgreementDocument(key as `0x${string}`);
            expect(read, `${key} is bound on the list of keys under the agreement kind`).not.toBeNull();
            if (withdrawnAgreements.has(key)) continue; // withdrawn: the binding stands, its content is not held to the key
            expect(agreementHashOf(read!.document).toLowerCase(), `the document pinned for ${key} keys to it`).toBe(key);
            agreementBindings.set(key, read!.binding.registeredBy);
        }
        await page.goto('/registries?family=agreements&stake=all');
        await expectRowSet('data-testid', 'agreement-row-', agreementHashes);
        for (const [key, registeredBy] of agreementBindings) {
            const row = page.getByTestId(`agreement-row-${key}`);
            await expect(row.getByTestId(`agreement-hash-${key}`)).toHaveText(new RegExp(key, 'i'));
            await expect(row, `${key} names its designer of record`).toContainText(new RegExp(registeredBy.slice(0, 6), 'i'));
        }

        // ── Process designs: every anchored composition, each named from its resolved process design ──
        // Every anchored composition, the withdrawn ones included: the row set is the chain's.
        await page.goto('/registries?family=process-designs&stake=all');
        await expectRowSet('id', 'process-design-', slugs);
        for (const slug of slugs) {
            if (withdrawnSlugs.has(slug)) continue; // withdrawn: the row stands, its process design is not held to resolve
            const name = (await page.getByTestId(`process-design-view-${slug}`).textContent())?.trim();
            expect(name, `${slug} is named from its process design, not by its slug`).not.toBe(slug);
        }

        // ── Members: every registered wallet, each profile resolved. The count
        //    line renders only once the registry read has finished, so it holds
        //    the explorer to the chain's set even where that set is empty (the
        //    devnet genesis registers no member). ──
        // The explorer's default view is the live-stake set.
        await page.goto('/registries?family=members');
        await expect(page.getByTestId('registry-count')).toContainText(`${liveMembers.size} of ${liveMembers.size} members with a live stake`, { timeout: 60_000 });
        await expectRowSet('data-testid', 'member-row-', liveMembers);
    });
});
