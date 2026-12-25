/**
 * probeProcessDesign.ts — shared devnet test helper: register a per-run-unique novel
 * clause and publish a process design carrying it, through the REAL designer canvas.
 *
 * Why a per-run nonce: devnet is a mainnet REHEARSAL — specs leave their state
 * on-chain and DON'T snapshot/revert (lint-no-devnet-revert). Process design identity
 * is the processDesignHash, and the list of keys' `register` reverts on an
 * anchored composition, so a FIXED composition would collide with a prior run.
 * The nonce lives in the spec's name (`figaro-probe-attest-<Date.now()>`), so
 * each run pins different bytes → a fresh clause key → a genuinely unique
 * process design → a fresh processDesignHash, no collision, no revert.
 *
 * One home for the clause-registration + canvas-publish choreography the publish
 * specs share (permissionless-clause, designer-view, published-list-ui).
 */
import {
    type Hex,
} from 'viem';

import { privateKeyToAccount } from 'viem/accounts';
import type { Page } from '@playwright/test';
import { expect } from './devnet-multi-test';
import { pinClauseSpec, localPublicClient, publishOrAdoptReviewed, reviewDraft, canvasOrders, openOrderRegistry, keyRegistryAddress, readKeyBinding, registryClause, openNewDesign } from './devnet-helpers';
import { ANVIL_KEYS } from '../anvilAccounts';
import { KEY_REGISTRY_ABI, CLAUSE_KIND } from '@figaro-protocol/sdk';
import { sendAs } from './devnet-steps';

const PROBE_VERSION = 1;

/** A runtime-attestable lifecycle clause with one enum ladder — modeled on the
 *  SHAPE of merchant-process, but a name nothing in this repo knows. */
export function makeProbeSpec(clauseId: string, title: string, version: number = PROBE_VERSION) {
    return {
        clauseId,
        version,
        title,
        description:
            'A runtime-attestable lifecycle clause that no code in this repo knows — the open-world certification probe.',
        fields: [
            {
                name: 'probeStage',
                type: 'enum',
                values: ['probe-opened', 'probe-advanced', 'probe-closed'],
                valueLabels: {
                    'probe-opened': 'Probe opened',
                    'probe-advanced': 'Probe advanced',
                    'probe-closed': 'Probe closed',
                },
                required: true,
                description: 'Probe lifecycle stage.',
            },
        ],
        // Deliberately MINIMAL block (design.article and the ladder mark
        // only): a third-party spec omitting attributes must still surface —
        // absence degrades to empty values (resolved-empty = absence).
        block: { design: { article: 'attestations' }, runtime: { ladder: 'probeStage' } },
    };
}

/** A WITNESS-declaring clause nothing in this repo knows — a committed policy
 *  field plus a declared `stages[1]` runtime record. Certifies the feedback
 *  loop's open-world property: a never-seen clause declaring witness stages
 *  surfaces the generic rail form, files, decodes, and renders with ZERO
 *  per-clause code. */
export function makeProbeWitnessSpec(clauseId: string, title: string, version: number = PROBE_VERSION) {
    return {
        clauseId,
        version,
        title,
        description:
            'A witness-declaring clause that no code in this repo knows — the open-world feedback-loop probe.',
        fields: [
            {
                name: 'probePolicy',
                type: 'string',
                required: true,
                minLength: 1,
                description: 'Committed probe policy token.',
            },
        ],
        stages: {
            1: [
                {
                    name: 'probeReading',
                    type: 'integer',
                    required: true,
                    min: 0,
                    label: 'Probe reading',
                    description: 'Runtime probe reading — the witness value.',
                },
                {
                    name: 'evidenceUri',
                    type: 'string',
                    required: false,
                    minLength: 0,
                    maxLength: 512,
                    description: 'Optional reference to off-chain evidence.',
                },
            ],
        },
        // Minimal block on purpose — see makeProbeSpec.
        block: { design: { article: 'logistics' } },
    };
}

/** Register a clause spec permissionlessly via
 *  the list of keys' `register(clauseKey, contentURI)` — the documented
 *  registration path the protocol's own clauses use: pin the spec's CANONICAL
 *  bytes, and name the key they hash to. Idempotent: skips an already
 *  registered key (the bytes ARE the identity, so a re-run of the same spec is
 *  the same clause). Returns the clause key. */
export async function registerProbeClause(spec: unknown): Promise<Hex> {
    const registry = keyRegistryAddress();
    const { clauseKey, uri } = await pinClauseSpec(spec);
    if ((await readKeyBinding(CLAUSE_KIND, clauseKey)).registeredAt > 0n) return clauseKey;

    // Registering = staked intent (K4): the probe posts the registry's
    // deposit like any registeredBy.
    const deposit = await localPublicClient().readContract({
        address: registry, abi: KEY_REGISTRY_ABI, functionName: 'registrationDeposit',
    });
    await sendAs(privateKeyToAccount(ANVIL_KEYS[0] as Hex), {
        address: registry, abi: KEY_REGISTRY_ABI, functionName: 'register', args: [CLAUSE_KIND, clauseKey, uri],
    }, deposit);
    return clauseKey;
}


export interface PublishedProbe {
    slug: string;
    name: string;
    /** The probe clause's key — the hash of the bytes it pinned. */
    clauseKey: Hex;
    /** The probe spec's own name and version (presentation). */
    clauseId: string;
    version: number;
}

/** The canvas chip a node shows for a composed clause, located by the clause
 *  KEY (`OrderNode`: `node-clause-<orderId>-<clauseKey>`; its title reads
 *  `<clauseId> v<version> · <clauseKey>`). Scoped to one order's chips when
 *  `orderId` is given, else to every node's. */
export function composedClauseChip(page: Page, clauseKey: Hex, orderId?: string) {
    return orderId === undefined
        ? page.locator(`[data-testid^="node-clauses-"] [data-testid^="node-clause-"][data-testid$="-${clauseKey.toLowerCase()}"]`)
        : page.getByTestId(`node-clause-${orderId}-${clauseKey.toLowerCase()}`);
}

/**
 * Register a per-run-unique probe clause, then author + publish a process
 * design carrying it on every order through the REAL canvas (select node →
 * drawer → check the novel clause → name → review → confirm-publish). With
 * `orders: 2` the root gains one sub-order on the canvas, and the drawer
 * composes the probe clause on each. Returns the content-derived slug, the
 * editorial name, and the clause key. No snapshot/revert — the nonce
 * guarantees a fresh slug.
 */
export async function publishProbeProcessDesign(page: Page, opts: { orders?: 1 | 2 } = {}): Promise<PublishedProbe> {
    const orderCount = opts.orders ?? 1;
    const nonce = `${Date.now()}`;
    const clauseId = `figaro-probe-attest-${nonce}`;
    const name = `Probe process design ${nonce}`;
    const clauseKey = await registerProbeClause(makeProbeSpec(clauseId, `Probe attestation ${nonce}`));

    await openNewDesign(page);

    const canvas = canvasOrders(page);
    await canvas.openRoot();
    // A second order: added under the root; the drawer then shows one tab
    // per order (it renders the tab row only with two or more).
    const orderIds: (string | undefined)[] = [undefined];
    if (orderCount === 2) {
        const [rootId] = await canvas.ids();
        orderIds.splice(0, 1, rootId, await canvas.addUnder(rootId));
    }
    for (const id of orderIds) {
        await openOrderRegistry(page, id);
        const novel = registryClause(page, clauseKey);
        await expect(novel, 'the drawer surfaces the just-registered probe clause').toHaveCount(1, { timeout: 20000 });
        await novel.check();
    }

    const handle = await reviewDraft(page, {
        name: name,
        summary: 'Publish-flow coverage: a unique probe process design.',
        description: `${orderCount === 2 ? 'Two-order' : 'Single-node'} process design carrying a per-run probe clause.`,
    });

    // BEFORE any reload: the review screen must state the composition the
    // canvas holds. This is the client-side transition, the one a designer
    // actually takes, and the last reading before an irreversible anchor —
    // publishing terms the review did not show is the failure this catches.
    await expect(
        page.locator('[data-testid^="node-clauses-empty-"]'),
        'no order reviews as termless when the drawer composed its terms',
    ).toHaveCount(0, { timeout: 30000 });
    await expect(
        composedClauseChip(page, clauseKey),
        'the review names the clause the drawer composed, on every order',
    ).toHaveCount(orderCount, { timeout: 30000 });

    // And again on the publish screen, immediately before confirming: what is
    // about to be anchored is what is on screen.
    const slug = await publishOrAdoptReviewed(page, handle, async () => {
        await expect(
            composedClauseChip(page, clauseKey),
            'the reviewed composition still names the composed clause at the moment of publish',
        ).toHaveCount(orderCount, { timeout: 30000 });
    });

    return { slug, name, clauseKey, clauseId, version: PROBE_VERSION };
}
