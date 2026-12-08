import { createHash } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { createDiscoveryService } from '@/lib/registries/discoveryService';

const getActiveMembersMock = vi.fn();
const fetchDocumentMock = vi.fn();

vi.mock('@/lib/registries/membersRegistryIndexer', () => ({
    getActiveMembers: (...args: unknown[]) => getActiveMembersMock(...args),
}));

// The member documents are read through the shared cached fetchers
// (`fetchMemberProfile` / `fetchMemberCatalog`); the transport under them is
// the mock, size-capped by the real reader.
vi.mock('@/lib/shared/ipfsService', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/lib/shared/ipfsService')>();
    return {
        ...actual,
        fetchCappedBinary: (url: string, options?: Parameters<typeof actual.fetchCappedBinary>[1]) =>
            actual.fetchCappedBinary(url, { ...options, fetch: (u: string) => fetchDocumentMock(u) }),
    };
});

vi.mock('@/lib/registries/contracts', () => ({
    REGISTRY_CONTRACTS: {
        membersRegistry: '0x1111111111111111111111111111111111111111',
    },
}));

function makeJsonResponse(body: unknown): Response {
    return new Response(JSON.stringify(body), { status: 200 });
}

/** The URI a member records for `body`: the raw CIDv1 (base16) of the exact bytes served for it. */
function uriOf(body: unknown): string {
    return `ipfs://f01551220${createHash('sha256').update(JSON.stringify(body)).digest('hex')}`;
}

// The list of keys' anchored assembly hashes the surfacing rule
// cross-checks against (applied evenly across every projection).
const ANCHORED_HASH = `0x${'a1'.repeat(32)}`;
const ANCHORED = new Set([ANCHORED_HASH]);

function anchoredBinding(subjectAddress: string) {
    return [{
        bindingId: 'binding-1',
        subjectAddress,
        processDesignHash: ANCHORED_HASH,
        coSellerBindings: [],
    }];
}

describe('discoveryService', () => {
    let discoveryService: ReturnType<typeof createDiscoveryService>;

    beforeEach(async () => {
        getActiveMembersMock.mockReset();
        fetchDocumentMock.mockReset();
        // Fresh modules per test: the fetchers' URI caches start empty.
        vi.resetModules();
        const { createDiscoveryService } = await import('@/lib/registries/discoveryService');
        discoveryService = createDiscoveryService();
    });

    it('returns an empty result when the registry has no members', async () => {
        getActiveMembersMock.mockResolvedValueOnce([]);

        const result = await discoveryService.listCatalogs({} as never, 31337, ANCHORED);

        expect(result.catalogs).toHaveLength(0);
    });

    it('maps a MemberCatalogMetadata document into a discovery restaurant', async () => {
        const catalogDoc = {
            subjectAddress: '0x70997970C51812dc3A010C7d01b50e0d17dc79C8',
            name: 'Merchant A',
            description: 'Test merchant',
            specialty: 'Italian',
            location: { geohash: 'dr5reg' },
            items: [
                {
                    id: 'pizza',
                    name: 'Pizza',
                    description: 'Slice',
                    price: '0.01',
                    category: 'Pizza',
                    available: true,
                },
            ],
            acceptedTokens: [{ address: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48', symbol: "FLORIN" }],
            defaultTokenAddress: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
            processBindings: anchoredBinding('0x70997970C51812dc3A010C7d01b50e0d17dc79C8'),
            version: '1.0.0',
        };
        getActiveMembersMock.mockResolvedValueOnce([
            { address: '0x70997970c51812dc3a010c7d01b50e0d17dc79c8', role: 1, metadataURI: uriOf(catalogDoc) },
        ]);
        fetchDocumentMock.mockResolvedValueOnce(makeJsonResponse(catalogDoc));

        const result = await discoveryService.listCatalogs({} as never, 31337, ANCHORED);
        expect(result.catalogs).toHaveLength(1);
        expect(result.catalogs[0]).toEqual(expect.objectContaining({
            name: 'Merchant A',
            specialty: 'Italian',
        }));
    });

    it('maps a member profile document into a discovery restaurant and follows catalogURI', async () => {
        const catalogDoc = {
            subjectAddress: '0xaabbccddaabbccddaabbccddaabbccddaabbccdd',
            version: '1',
            items: [
                { id: 'taco-1', name: 'Al Pastor', price: '0.05', category: 'Tacos', available: true },
            ],
        };
        const profileDoc = {
            name: 'Street Tacos',
            description: 'Local taco stand',
            acceptedTokens: [
                { address: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48', symbol: 'USDC' },
            ],
            defaultTokenAddress: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
            processBindings: anchoredBinding('0xaabbccddaabbccddaabbccddaabbccddaabbccdd'),
            catalogURI: uriOf(catalogDoc),
        };
        getActiveMembersMock.mockResolvedValueOnce([
            { address: '0xaabbccddaabbccddaabbccddaabbccddaabbccdd', role: 1, metadataURI: uriOf(profileDoc) },
        ]);
        // First fetch: member profile
        fetchDocumentMock.mockResolvedValueOnce(makeJsonResponse(profileDoc));
        // Second fetch: catalog document
        fetchDocumentMock.mockResolvedValueOnce(makeJsonResponse(catalogDoc));

        const result = await discoveryService.listCatalogs({} as never, 31337, ANCHORED);
        expect(result.catalogs[0]).toEqual(expect.objectContaining({
            name: 'Street Tacos',
        }));
        expect(result.catalogs[0].items).toHaveLength(1);
        expect(result.catalogs[0].items[0].name).toBe('Al Pastor');
    });

    it('surfaces nothing of a catalog document that does not parse: the member lists with no items', async () => {
        // No subjectAddress or version, and an item with no price: not a member catalog.
        // It is served under its own CID, so its absence comes from the parse.
        const badCatalogDoc = {
            items: [{ id: 'taco-1', name: 'Al Pastor', available: true }],
        };
        const profileDoc = {
            name: 'Street Tacos',
            processBindings: anchoredBinding('0xaabbccddaabbccddaabbccddaabbccddaabbccdd'),
            catalogURI: uriOf(badCatalogDoc),
        };
        getActiveMembersMock.mockResolvedValueOnce([
            { address: '0xaabbccddaabbccddaabbccddaabbccddaabbccdd', role: 1, metadataURI: uriOf(profileDoc) },
        ]);
        fetchDocumentMock.mockResolvedValueOnce(makeJsonResponse(profileDoc));
        fetchDocumentMock.mockResolvedValueOnce(makeJsonResponse(badCatalogDoc));

        const result = await discoveryService.listCatalogs({} as never, 31337, ANCHORED);
        expect(result.catalogs).toHaveLength(1);
        expect(result.catalogs[0].items).toHaveLength(0);
    });

    it('surfaces nothing of a profile document that does not parse', async () => {
        // No name: not a member profile. Served under its own CID.
        const profileDoc = {
            processBindings: anchoredBinding('0xaabbccddaabbccddaabbccddaabbccddaabbccdd'),
        };
        getActiveMembersMock.mockResolvedValueOnce([
            { address: '0xaabbccddaabbccddaabbccddaabbccddaabbccdd', role: 1, metadataURI: uriOf(profileDoc) },
        ]);
        fetchDocumentMock.mockResolvedValueOnce(makeJsonResponse(profileDoc));

        const result = await discoveryService.listCatalogs({} as never, 31337, ANCHORED);
        expect(result.catalogs).toHaveLength(0);
    });

    it('reads an http(s) metadataURI as absent: no request leaves for the member-chosen host', async () => {
        getActiveMembersMock.mockResolvedValueOnce([
            {
                address: '0xaabbccddaabbccddaabbccddaabbccddaabbccdd',
                role: 1,
                metadataURI: 'https://member-chosen.example/profile.json',
            },
        ]);

        const result = await discoveryService.listCatalogs({} as never, 31337, ANCHORED);
        expect(result.catalogs).toHaveLength(0);
        expect(fetchDocumentMock).not.toHaveBeenCalled();
    });

    it('reads an http(s) catalogURI as absent: the profile lists with an empty menu and the catalog is never requested', async () => {
        const profileDoc = {
            name: 'Street Tacos',
            processBindings: anchoredBinding('0xaabbccddaabbccddaabbccddaabbccddaabbccdd'),
            catalogURI: 'https://member-chosen.example/catalog.json',
        };
        getActiveMembersMock.mockResolvedValueOnce([
            { address: '0xaabbccddaabbccddaabbccddaabbccddaabbccdd', role: 1, metadataURI: uriOf(profileDoc) },
        ]);
        fetchDocumentMock.mockResolvedValueOnce(makeJsonResponse(profileDoc));

        const result = await discoveryService.listCatalogs({} as never, 31337, ANCHORED);
        expect(result.catalogs).toHaveLength(1);
        expect(result.catalogs[0].items).toHaveLength(0);
        expect(fetchDocumentMock).toHaveBeenCalledTimes(1);
        expect(String(fetchDocumentMock.mock.calls[0][0])).toMatch(/\/ipfs\/f01551220/);
    });

    it('maps a member profile without a catalogURI into a restaurant with an empty menu', async () => {
        const profileDoc = {
            name: 'Ghost Kitchen',
            processBindings: anchoredBinding('0xaabbccddaabbccddaabbccddaabbccddaabbccdd'),
        };
        getActiveMembersMock.mockResolvedValueOnce([
            { address: '0xaabbccddaabbccddaabbccddaabbccddaabbccdd', role: 1, metadataURI: uriOf(profileDoc) },
        ]);
        fetchDocumentMock.mockResolvedValueOnce(makeJsonResponse(profileDoc));

        const result = await discoveryService.listCatalogs({} as never, 31337, ANCHORED);
        expect(result.catalogs[0].name).toBe('Ghost Kitchen');
        expect(result.catalogs[0].items).toHaveLength(0);
        expect(fetchDocumentMock).toHaveBeenCalledTimes(1);
    });

    it('rejects when the members registry read fails, never an empty list of members', async () => {
        getActiveMembersMock.mockRejectedValueOnce(new Error('indexer offline'));

        await expect(discoveryService.listCatalogs({} as never, 31337, ANCHORED)).rejects.toThrow('indexer offline');
    });

    it('leaves out a member whose catalog no gateway answered with, never listing it with no items', async () => {
        const WALLET = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8';
        const profileDoc = {
            subjectAddress: WALLET,
            name: 'Kitchen',
            catalogURI: 'ipfs://f01551220' + 'cd'.repeat(32),
            processBindings: anchoredBinding(WALLET),
        };
        getActiveMembersMock.mockResolvedValueOnce([
            { address: WALLET.toLowerCase(), role: 1, metadataURI: uriOf(profileDoc) },
        ]);
        fetchDocumentMock.mockImplementation(async (u: string) =>
            (u.includes('cdcdcd') ? new Response('', { status: 504 }) : makeJsonResponse(profileDoc)));

        const result = await discoveryService.listCatalogs({} as never, 31337, ANCHORED);

        expect(result.catalogs).toHaveLength(0);
    });

    it('excludes sellers without an anchored assembly binding (surfacing rule, applied evenly)', async () => {
        // Parses fine as a profile — but binds nothing anchored in the
        // the list of keys (process design kind), so this frontend does not surface it anywhere.
        const profileDoc = {
            subjectAddress: '0x70997970C51812dc3A010C7d01b50e0d17dc79C8',
            name: 'Unbound Seller',
            processBindings: [{
                bindingId: 'binding-x',
                subjectAddress: '0x70997970C51812dc3A010C7d01b50e0d17dc79C8',
                processDesignHash: `0x${'b2'.repeat(32)}`,
                coSellerBindings: [],
            }],
        };
        getActiveMembersMock.mockResolvedValueOnce([
            { address: '0x70997970c51812dc3a010c7d01b50e0d17dc79c8', role: 1, metadataURI: uriOf(profileDoc) },
        ]);
        fetchDocumentMock.mockResolvedValueOnce(makeJsonResponse(profileDoc));

        const result = await discoveryService.listCatalogs({} as never, 31337, ANCHORED);

        expect(result.catalogs).toHaveLength(0);
    });

    it('excludes sellers whose documents cannot be fetched', async () => {
        getActiveMembersMock.mockResolvedValueOnce([
            {
                address: '0x70997970c51812dc3a010c7d01b50e0d17dc79c8',
                role: 1,
                metadataURI: 'ipfs://Qmbad11111111111111111111111111111111111111111',
            },
        ]);
        fetchDocumentMock.mockResolvedValueOnce({ ok: false } as Response);

        const result = await discoveryService.listCatalogs({} as never, 31337, ANCHORED);

        expect(result.catalogs).toHaveLength(0);
    });

    describe('member logo is read IPFS-only', () => {
        const WALLET = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8';
        async function catalogWithLogo(logoURI: string) {
            const doc = {
                subjectAddress: WALLET,
                name: 'Logo Merchant',
                branding: { logoURI },
                processBindings: anchoredBinding(WALLET),
                version: '1.0.0',
            };
            getActiveMembersMock.mockResolvedValueOnce([
                { address: WALLET.toLowerCase(), role: 1, metadataURI: uriOf(doc) },
            ]);
            fetchDocumentMock.mockResolvedValueOnce(makeJsonResponse(doc));
            const result = await discoveryService.listCatalogs({} as never, 31337, ANCHORED);
            return result.catalogs[0];
        }

        it('reads an http(s) logo as absence', async () => {
            const catalog = await catalogWithLogo('https://example.com/logo.png');
            expect(catalog.name).toBe('Logo Merchant');
            expect(catalog.image).toBeUndefined();
        });

        it('keeps an ipfs:// logo', async () => {
            const uri = 'ipfs://Qmaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
            const catalog = await catalogWithLogo(uri);
            expect(catalog.image).toBe(uri);
        });
    });
});
