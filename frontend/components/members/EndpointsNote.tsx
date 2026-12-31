/** What an unfilled endpoint means, said wherever the endpoints are set. */
export function EndpointsNote() {
    return (
        <>
            An empty chain RPC field uses the site&apos;s free public endpoint, a courtesy for a
            first look; if you need more, bring your own access. Publishing
            needs an IPFS node or a pinning service of your own, unless
            this site names a node.
        </>
    );
}
