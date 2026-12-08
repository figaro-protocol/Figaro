import { createHash } from 'node:crypto';
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import {
    fetchMemberBranding,
    clearBrandingCache,
} from '@/lib/registries/memberBranding';

/** The URI a member records for `text`: its raw CIDv1 in base16, the form the fetcher recomputes. */
function uriOf(text: string): string {
    return `ipfs://f01551220${createHash('sha256').update(text).digest('hex')}`;
}

/** Every gateway answers with `text`, a fresh body per request. */
function gatewayServes(text: string) {
    return vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(text, { status: 200 }));
}

describe('memberBranding', () => {

    describe('fetchMemberBranding', () => {
        beforeEach(() => {
            clearBrandingCache();
        });

        afterEach(() => {
            vi.restoreAllMocks();
        });

        it('returns null for an empty URI', async () => {
            const result = await fetchMemberBranding('');
            expect(result).toBeNull();
        });

        it('extracts branding fields from a valid metadata document', async () => {
            const mockDoc = {
                name: "Bob's Repair Shop",
                branding: {
                    displayName: "Bob's Pizza",
                    logoURI: 'ipfs://QmLogo1231111111111111111111111111111111111111',
                    heroImageURI: 'ipfs://QmHero4561111111111111111111111111111111111111',
                    accentColor: '#c2410c',
                    themeClass: 'seller-pizza',
                },
                assets: {
                    imageBaseURI: 'ipfs://QmImages/',
                },
            };

            gatewayServes(JSON.stringify(mockDoc));

            const result = await fetchMemberBranding(uriOf(JSON.stringify(mockDoc)));

            expect(result).not.toBeNull();
            expect(result!.branding.logoURI).toBe('ipfs://QmLogo1231111111111111111111111111111111111111');
            expect(result!.logoURI).toBe('ipfs://QmLogo1231111111111111111111111111111111111111'); // raw locator; render layer resolves once via resolveMemberDocumentUri
            expect(result!.name).toBe("Bob's Repair Shop");
        });

        it('returns branding when only the asset base URI exists (no logo)', async () => {
            const mockDoc = {
                name: 'Minimal Seller',
                assets: {
                    imageBaseURI: 'ipfs://QmBase1111111111111111111111111111111111111111',
                },
            };

            gatewayServes(JSON.stringify(mockDoc));

            const result = await fetchMemberBranding(uriOf(JSON.stringify(mockDoc)));

            expect(result).not.toBeNull();
            expect(result!.assets.imageBaseURI).toBe('ipfs://QmBase1111111111111111111111111111111111111111');
            expect(result!.branding.logoURI).toBeUndefined();
            expect(result!.logoURI).toBeUndefined();
        });

        it('reads an http(s) metadataURI as absent, without a request to the host it names', async () => {
            const fetchSpy = vi.spyOn(globalThis, 'fetch');

            expect(await fetchMemberBranding('https://tracker.example/metadata.json')).toBeNull();
            expect(await fetchMemberBranding('http://tracker.example/metadata.json')).toBeNull();
            expect(fetchSpy).not.toHaveBeenCalled();
        });

        it('rejects when the gateway answers an error status: no gateway answered with the document', async () => {
            vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
                ok: false,
                status: 404,
                statusText: 'Not Found',
            } as Response);

            await expect(fetchMemberBranding('ipfs://QmMissing1111111111111111111111111111111111111')).rejects.toThrow();
        });

        it('rejects when fetch throws: a read that failed, never absence', async () => {
            vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(new Error('Network error'));

            await expect(fetchMemberBranding('ipfs://QmUnreachabke111111111111111111111111111111111')).rejects.toThrow();
        });

        it('returns null for non-object response', async () => {
            vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
                ok: true,
                json: () => Promise.resolve('not an object'),
                text: () => Promise.resolve(JSON.stringify('not an object')),
            } as Response);

            const result = await fetchMemberBranding('ipfs://QmNotJson1111111111111111111111111111111111111');
            expect(result).toBeNull();
        });

        it('returns null for array response', async () => {
            vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
                ok: true,
                json: () => Promise.resolve([1, 2, 3]),
                text: () => Promise.resolve(JSON.stringify([1, 2, 3])),
            } as Response);

            const result = await fetchMemberBranding('ipfs://QmArray111111111111111111111111111111111111111');
            expect(result).toBeNull();
        });

        it('caches results by URI', async () => {
            const mockDoc = { name: 'Cached', branding: { accentColor: '#000' } };
            const fetchSpy = gatewayServes(JSON.stringify(mockDoc));

            await fetchMemberBranding(uriOf(JSON.stringify(mockDoc)));
            await fetchMemberBranding(uriOf(JSON.stringify(mockDoc)));

            // Only one fetch despite two calls
            expect(fetchSpy).toHaveBeenCalledTimes(1);
        });

        it('clearBrandingCache resets the cache', async () => {
            const mockDoc = { name: 'Cached', branding: {} };
            const fetchSpy = gatewayServes(JSON.stringify(mockDoc));

            await fetchMemberBranding(uriOf(JSON.stringify(mockDoc)));
            clearBrandingCache();
            await fetchMemberBranding(uriOf(JSON.stringify(mockDoc)));

            expect(fetchSpy).toHaveBeenCalledTimes(2);
        });

        it('handles document with no branding or assets gracefully', async () => {
            const mockDoc = { name: 'Bare Seller' };

            gatewayServes(JSON.stringify(mockDoc));

            const result = await fetchMemberBranding(uriOf(JSON.stringify(mockDoc)));

            expect(result).not.toBeNull();
            expect(result!.branding).toEqual({
                displayName: undefined,
                logoURI: undefined,
                heroImageURI: undefined,
                accentColor: undefined,
                themeClass: undefined,
            });
            expect(result!.assets).toEqual({
                imageBaseURI: undefined,
            });
            expect(result!.name).toBe('Bare Seller');
        });
    });
});
