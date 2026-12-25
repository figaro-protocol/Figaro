import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import {
    fetchMemberBranding,
    clearBrandingCache,
} from '@/lib/registries/memberBranding';
import { gatewayServes, uriOfText } from '../support/contentAddress';

/** Serves `doc`'s bytes from the gateway, and gives the URI they answer to. */
function serve(doc: object) {
    const text = JSON.stringify(doc);
    return { uri: uriOfText(text), fetchSpy: gatewayServes(text) };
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

            const { uri } = serve(mockDoc);

            const result = await fetchMemberBranding(uri);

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

            const { uri } = serve(mockDoc);

            const result = await fetchMemberBranding(uri);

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
            vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(null, { status: 404, statusText: 'Not Found' }));

            await expect(fetchMemberBranding('ipfs://QmMissing1111111111111111111111111111111111111')).rejects.toThrow();
        });

        it('rejects when fetch throws: a read that failed, never absence', async () => {
            vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(new Error('Network error'));

            await expect(fetchMemberBranding('ipfs://QmUnreachabke111111111111111111111111111111111')).rejects.toThrow();
        });

        it('returns null for non-object response', async () => {
            vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(JSON.stringify('not an object')));

            const result = await fetchMemberBranding('ipfs://QmNotJson1111111111111111111111111111111111111');
            expect(result).toBeNull();
        });

        it('returns null for array response', async () => {
            vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(JSON.stringify([1, 2, 3])));

            const result = await fetchMemberBranding('ipfs://QmArray111111111111111111111111111111111111111');
            expect(result).toBeNull();
        });

        it('caches results by URI', async () => {
            const mockDoc = { name: 'Cached', branding: { accentColor: '#000' } };
            const { uri, fetchSpy } = serve(mockDoc);

            await fetchMemberBranding(uri);
            await fetchMemberBranding(uri);

            // Only one fetch despite two calls
            expect(fetchSpy).toHaveBeenCalledTimes(1);
        });

        it('clearBrandingCache resets the cache', async () => {
            const mockDoc = { name: 'Cached', branding: {} };
            const { uri, fetchSpy } = serve(mockDoc);

            await fetchMemberBranding(uri);
            clearBrandingCache();
            await fetchMemberBranding(uri);

            expect(fetchSpy).toHaveBeenCalledTimes(2);
        });

        it('handles document with no branding or assets gracefully', async () => {
            const mockDoc = { name: 'Bare Seller' };

            const { uri } = serve(mockDoc);

            const result = await fetchMemberBranding(uri);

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
