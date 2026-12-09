import { createHash } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { encodeAbiParameters, encodeEventTopics } from 'viem';
import { MEMBERS_REGISTRY_ABI } from '@figaro-protocol/sdk';

// The join under test: the members registry's logs → the real indexer's
// roster (`getActiveMembers`, the SDK's liveness fold) → the real discovery
// service's catalogs. Neither side is doubled: the only stand-ins are the
// node's log read and the IPFS transport, each answering with what the
// network would hold (encoded logs; documents served under the CID of their
// own bytes).

const cachedGetLogsMock = vi.fn();
const served = new Map<string, string>();

vi.mock('@/lib/core/eventCache', async () => ({
    ...(await import('../support/historyViewMock')).historyViewMock(),
    cachedGetLogs: (...args: unknown[]) => cachedGetLogsMock(...args),
}));

vi.mock('@/lib/registries/contracts', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/lib/registries/contracts')>()),
    REGISTRY_CONTRACTS: {
        membersRegistry: '0x1111111111111111111111111111111111111111',
    },
}));

vi.mock('@/lib/shared/ipfsService', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/lib/shared/ipfsService')>();
    return {
        ...actual,
        fetchCappedBinary: (url: string, options?: Parameters<typeof actual.fetchCappedBinary>[1]) =>
            actual.fetchCappedBinary(url, {
                ...options,
                fetch: async (u: string) => {
                    for (const [cid, body] of served) {
                        if (u.includes(cid)) return new Response(body, { status: 200 });
                    }
                    return new Response('not found', { status: 404 });
                },
            }),
    };
});

/** Pins `body` in the test's store and returns the URI a member records for it. */
function pin(body: unknown): string {
    const bytes = JSON.stringify(body);
    const cid = `f01551220${createHash('sha256').update(bytes).digest('hex')}`;
    served.set(cid, bytes);
    return `ipfs://${cid}`;
}

type EncodedLog = { blockNumber: bigint; logIndex: number; data: `0x${string}`; topics: [`0x${string}`, ...`0x${string}`[]] };

function memberLog(
    eventName: 'MemberRegistered' | 'MemberProfileUpdated' | 'MemberWithdrawalRequested',
    member: string,
    blockNumber: bigint,
    metadataURI = '',
): EncodedLog {
    const topics = encodeEventTopics({
        abi: MEMBERS_REGISTRY_ABI,
        eventName,
        args: { member: member as `0x${string}` },
    } as Parameters<typeof encodeEventTopics>[0]) as EncodedLog['topics'];
    const data = eventName === 'MemberWithdrawalRequested'
        ? encodeAbiParameters([{ type: 'uint256' }, { type: 'uint256' }], [1n, 2n])
        : encodeAbiParameters([{ type: 'string' }], [metadataURI]);
    return { blockNumber, logIndex: 0, data, topics };
}

function chainHolds(events: { registered?: EncodedLog[]; profileUpdated?: EncodedLog[]; withdrawn?: EncodedLog[] }) {
    cachedGetLogsMock.mockImplementation(
        (_chainId: unknown, opts: { eventName: string }) => {
            switch (opts.eventName) {
                case 'MemberRegistered': return Promise.resolve(events.registered ?? []);
                case 'MemberProfileUpdated': return Promise.resolve(events.profileUpdated ?? []);
                case 'MemberWithdrawalRequested': return Promise.resolve(events.withdrawn ?? []);
                default: return Promise.resolve([]);
            }
        },
    );
}

// Three members with three different addresses, in the checksummed form the
// chain's topics decode to; the roster lowercases them.
const STANDING = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8';
const LEAVING = '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC';
const UNBOUND = '0x90F79bf6EB2c4f870365E785982E1f101E93b906';

const ANCHORED_HASH = `0x${'a1'.repeat(32)}`;
const UNANCHORED_HASH = `0x${'b2'.repeat(32)}`;
const ANCHORED = new Set([ANCHORED_HASH]);

function profile(name: string, subjectAddress: string, processDesignHash: string, catalogURI?: string) {
    return {
        name,
        processBindings: [{ bindingId: 'binding-1', subjectAddress, processDesignHash, coSellerBindings: [] }],
        ...(catalogURI ? { catalogURI } : {}),
    };
}

function catalog(subjectAddress: string, itemName: string) {
    return {
        subjectAddress,
        version: '1',
        items: [{ id: 'item-1', name: itemName, price: '0.05', category: 'Goods', available: true }],
    };
}

describe('the discovery catalogs read from the members registry\'s own logs', () => {
    let listCatalogs: (hashes: ReadonlySet<string>) => Promise<{ catalogs: { name: string; address: string; items: { name: string }[] }[] }>;

    beforeEach(async () => {
        cachedGetLogsMock.mockReset();
        served.clear();
        vi.resetModules();
        const { createDiscoveryService } = await import('@/lib/registries/discoveryService');
        const service = createDiscoveryService();
        listCatalogs = (hashes) => service.listCatalogs(31337, hashes) as never;
    });

    it('lists a member under the profile its latest update records, never the one it registered with', async () => {
        const first = pin(profile('First Name', STANDING, ANCHORED_HASH, pin(catalog(STANDING, 'Old Item'))));
        const latest = pin(profile('Latest Name', STANDING, ANCHORED_HASH, pin(catalog(STANDING, 'New Item'))));
        chainHolds({
            registered: [memberLog('MemberRegistered', STANDING, 100n, first)],
            profileUpdated: [memberLog('MemberProfileUpdated', STANDING, 200n, latest)],
        });

        const { catalogs } = await listCatalogs(ANCHORED);

        expect(catalogs).toHaveLength(1);
        expect(catalogs[0].name).toBe('Latest Name');
        expect(catalogs[0].address.toLowerCase()).toBe(STANDING.toLowerCase());
        expect(catalogs[0].items.map((i) => i.name)).toEqual(['New Item']);
    });

    it('lists no member that has requested its stake back, and keeps the one still standing', async () => {
        chainHolds({
            registered: [
                memberLog('MemberRegistered', STANDING, 100n, pin(profile('Standing', STANDING, ANCHORED_HASH))),
                memberLog('MemberRegistered', LEAVING, 110n, pin(profile('Leaving', LEAVING, ANCHORED_HASH))),
            ],
            withdrawn: [memberLog('MemberWithdrawalRequested', LEAVING, 300n)],
        });

        const { catalogs } = await listCatalogs(ANCHORED);

        expect(catalogs.map((c) => c.name)).toEqual(['Standing']);
    });

    it('lists no member whose profile binds only a process design the list of keys does not hold', async () => {
        chainHolds({
            registered: [
                memberLog('MemberRegistered', STANDING, 100n, pin(profile('Standing', STANDING, ANCHORED_HASH))),
                memberLog('MemberRegistered', UNBOUND, 120n, pin(profile('Unbound', UNBOUND, UNANCHORED_HASH))),
            ],
        });

        expect((await listCatalogs(ANCHORED)).catalogs.map((c) => c.name)).toEqual(['Standing']);
        // The same roster under a list of keys that holds the other design.
        expect((await listCatalogs(new Set([UNANCHORED_HASH]))).catalogs.map((c) => c.name)).toEqual(['Unbound']);
    });
});
