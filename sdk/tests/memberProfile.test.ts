import { describe, expect, it } from "vitest";

import {
    acceptedPaths,
    checkSellerBindsProcess,
    parseMemberProfileDocument,
    profileRelayUrl,
    profileSealingKey,
    projectAgentServices,
    tryParseMemberProfileDocument,
    type MemberProfileMetadata,
} from "../src/memberProfile.js";
import { deriveProcessDesignSlug } from "../src/process.js";
import { secp256k1 } from "@noble/curves/secp256k1";
import { bytesToHex } from "@noble/hashes/utils";
import type { Agreement } from "../src/agreement.js";

describe("member profile metadata parser", () => {
    const VALID_DOC = {
        name: "Bob Pizza",
        description: "Authentic NY-style",
        specialty: "Italian",
        location: { geohash: "dr5reg", addressText: "Manhattan, NY" },
        catalogURI: "ipfs://QmCatalog123",
        acceptedTokens: [
            { address: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48", symbol: "USDC", name: "USD Coin" },
            { address: "0x70997970C51812dc3A010C7d01b50e0d17dc79C8", symbol: "FLORIN" },
        ],
        defaultTokenAddress: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48",
        services: {
            mcp: "https://example.com/mcp",
            a2a: "https://example.com/a2a",
            rest: "https://example.com/v1",
            did: "did:web:example.com",
            ens: "example.figaro.eth",
        },
        branding: {
            displayName: "Bob's Pizza",
            logoURI: "ipfs://QmLogo",
            accentColor: "#c2410c",
            themeClass: "seller-pizza",
        },
        assets: {
            imageBaseURI: "ipfs://QmImages/",
        },
        version: "1.0.0",
    };

    describe("parseMemberProfileDocument (strict)", () => {
        it("parses a fully-populated profile", () => {
            const result = parseMemberProfileDocument(VALID_DOC);

            expect(result.name).toBe("Bob Pizza");
            expect(result.description).toBe("Authentic NY-style");
            expect(result.acceptedTokens).toHaveLength(2);
            expect(result.acceptedTokens?.[0]?.address).toBe("0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48");
            expect(result.services?.mcp).toBe("https://example.com/mcp");
        });

        it("keeps the member's cover image and its words beside the logo", () => {
            const result = parseMemberProfileDocument({
                ...VALID_DOC,
                branding: { logoURI: "ipfs://QmLogo", coverImageURI: "ipfs://QmCover", coverImageAlt: "The workshop floor" },
            });
            expect(result.branding?.logoURI).toBe("ipfs://QmLogo");
            expect(result.branding?.coverImageURI).toBe("ipfs://QmCover");
            expect(result.branding?.coverImageAlt).toBe("The workshop floor");
        });

        it("parses a profile whose branding names no cover, and leaves the cover absent", () => {
            const result = parseMemberProfileDocument(VALID_DOC);
            expect(result.branding?.logoURI).toBe("ipfs://QmLogo");
            expect(result.branding?.coverImageURI).toBeUndefined();
            expect(result.branding?.coverImageAlt).toBeUndefined();
        });

        it("refuses a cover locator that is not a string", () => {
            expect(() => parseMemberProfileDocument({ name: "Bob", branding: { coverImageURI: 42 } }))
                .toThrow(/branding\.coverImageURI/);
        });

        it("parses a minimal profile with only name", () => {
            const result = parseMemberProfileDocument({ name: "Minimal Seller" });

            expect(result.name).toBe("Minimal Seller");
            expect(result.description).toBeUndefined();
            expect(result.acceptedTokens).toBeUndefined();
            expect(result.services).toBeUndefined();
        });

        it("throws when name is missing", () => {
            expect(() => parseMemberProfileDocument({}))
                .toThrow(/name must be a string/);
        });

        it("throws when name is not a string", () => {
            expect(() => parseMemberProfileDocument({ name: 42 }))
                .toThrow(/name must be a string/);
        });

        it("throws when acceptedTokens carries a malformed address", () => {
            expect(() => parseMemberProfileDocument({
                name: "Bob",
                acceptedTokens: [{ address: "not-an-address", symbol: "BAD" }],
            })).toThrow(/acceptedTokens\[0\]\.address must be a 20-byte hex address/);
        });

        it("keeps a transport it does not know and skips a value that is not an endpoint string, without failing the profile", () => {
            // The transport set is open (docs/OPEN_WORLD.md § 1): a key this
            // runtime never saw is kept when its value is an endpoint; a value
            // of another shape is skipped, never a reason to drop the member.
            const result = parseMemberProfileDocument({
                name: "Bob",
                services: {
                    mcp: "https://example.com/mcp",
                    nostr: { relay: "wss://relay.example", npub: "npub1example" },
                    xmtp: null,
                    matrix: "https://matrix.example",
                },
            });

            expect(result.services?.mcp).toBe("https://example.com/mcp");
            expect(result.services?.matrix).toBe("https://matrix.example");
            expect(result.services?.nostr).toBeUndefined();
            expect(result.services?.xmtp).toBeUndefined();
        });

        it("throws when services is not an object", () => {
            expect(() => parseMemberProfileDocument({
                name: "Bob",
                services: "not-an-object",
            })).toThrow(/services must be an object/);
        });

        it("parses services with only some fields", () => {
            const result = parseMemberProfileDocument({
                name: "Bob",
                services: { mcp: "https://example.com/mcp" },
            });

            expect(result.services?.mcp).toBe("https://example.com/mcp");
            expect(result.services?.a2a).toBeUndefined();
        });

        it("round-trips a parsed document back into the parser", () => {
            const first = parseMemberProfileDocument(VALID_DOC);
            const second = parseMemberProfileDocument(first);

            expect(second).toEqual(first);
        });
    });

    describe("acceptedTokens and defaultTokenAddress", () => {
        const USDC = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48";
        const FLORIN = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";

        it("a document whose accepted token carries poolFeeTier parses, and the field is dropped", () => {
            const parsed = parseMemberProfileDocument({
                name: "Bob",
                acceptedTokens: [
                    { address: USDC, symbol: "USDC" },
                    { address: FLORIN, symbol: "FLORIN", poolFeeTier: 3000 },
                ],
                defaultTokenAddress: USDC,
            });
            expect(parsed.acceptedTokens?.[1]).toEqual({ address: FLORIN, symbol: "FLORIN" });
            expect(parsed.acceptedTokens?.[1]).not.toHaveProperty("poolFeeTier");
        });

        it("accepted tokens without a default token are refused — the catalog is priced in one of them", () => {
            expect(() => parseMemberProfileDocument({
                name: "Bob",
                acceptedTokens: [{ address: USDC, symbol: "USDC" }],
            })).toThrow(/defaultTokenAddress is required when acceptedTokens is set/);
        });

        it("a default token outside the accepted set is refused", () => {
            expect(() => parseMemberProfileDocument({
                name: "Bob",
                acceptedTokens: [{ address: USDC, symbol: "USDC" }],
                defaultTokenAddress: FLORIN,
            })).toThrow(/must be one of acceptedTokens/);
        });
    });

    describe("buyerProcessDesigns (buyer-side subscriptions)", () => {
        const HASH = `0x${"cd".repeat(32)}`;

        it("parses a subscription list and round-trips it", () => {
            const doc = {
                name: "Bob Pizza",
                buyerProcessDesigns: [{ processDesignHash: HASH }],
            };
            const first = parseMemberProfileDocument(doc);

            expect(first.buyerProcessDesigns).toHaveLength(1);
            expect(first.buyerProcessDesigns?.[0]?.processDesignHash).toBe(HASH);

            const second = parseMemberProfileDocument(first);
            expect(second).toEqual(first);
        });

        it("absent stays absent — subscriptions are independent of bindings", () => {
            const result = parseMemberProfileDocument({
                name: "Bob",
                processBindings: [{
                    bindingId: "b-1",
                    subjectAddress: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48",
                    processDesignHash: HASH,
                }],
            });

            expect(result.buyerProcessDesigns).toBeUndefined();
            expect(result.processBindings).toHaveLength(1);
        });

        it("throws on a malformed processDesignHash", () => {
            expect(() => parseMemberProfileDocument({
                name: "Bob",
                buyerProcessDesigns: [{ processDesignHash: "0x1234" }],
            })).toThrow(/buyerProcessDesigns\[0\]\.processDesignHash must be a 32-byte hex hash/);
        });

        it("throws when the field is not an array", () => {
            expect(() => parseMemberProfileDocument({
                name: "Bob",
                buyerProcessDesigns: { processDesignHash: HASH },
            })).toThrow(/buyerProcessDesigns must be an array/);
        });
    });

    describe("legacy location strings", () => {
        it("a legacy string that is not a geohash yields no location", () => {
            const result = parseMemberProfileDocument({ name: "Bob", location: "Manhattan, NY" });
            expect(result.location).toBeUndefined();
        });

        it("a legacy string that is a geohash yields that geohash, never an empty one", () => {
            const result = parseMemberProfileDocument({ name: "Bob", location: "dr5reg" });
            expect(result.location).toEqual({ geohash: "dr5reg" });
        });
    });

    describe("agent services are an open set of transports", () => {
        it("the strict parse keeps every transport the profile declares", () => {
            const result = parseMemberProfileDocument({
                name: "Bob",
                services: { mcp: "https://example.com/mcp", nostr: "wss://relay.example.com" },
            });
            expect(result.services).toEqual({ mcp: "https://example.com/mcp", nostr: "wss://relay.example.com" });
        });

        it("the projection keeps every transport the profile declares and drops only non-strings", () => {
            const result = projectAgentServices({
                services: { a2a: "https://example.com/a2a", xmtp: "0xabc", broken: 42 },
            });
            expect(result.services).toEqual({ a2a: "https://example.com/a2a", xmtp: "0xabc" });
            expect(Object.keys(result.services)).toEqual(["a2a", "xmtp"]);
        });
    });

    describe("the published sealing key", () => {
        const SCHEME = "figaro:sealed-message:v1";
        // A key computed outside the module: the compressed public key of private key 1.
        const KEY = bytesToHex(secp256k1.getPublicKey(new Uint8Array(32).fill(0).map((_, i) => (i === 31 ? 1 : 0)), true));
        const withKey = (handoffSealingKey: unknown) => ({ name: "Bob", handoffSealingKey });
        const EXPECT = { member: "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266", chainId: 31337 };

        it("a compressed key in its one spelling parses; unsigned, the reader takes it for no member", async () => {
            expect(KEY).toBe("0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798");
            const profile = parseMemberProfileDocument(withKey({ scheme: SCHEME, publicKeyHex: KEY }));
            expect(profile.handoffSealingKey).toEqual({ scheme: SCHEME, publicKeyHex: KEY });
            expect(await profileSealingKey(profile, EXPECT)).toEqual({ status: "unbound", reason: "unsigned" });
        });

        it("a signature that is not 65 bytes of hex is refused, never rewritten", () => {
            for (const signature of ["0x" + "ab".repeat(64), "ab".repeat(65), 7]) {
                expect(() => parseMemberProfileDocument(withKey({ scheme: SCHEME, publicKeyHex: KEY, signature }))).toThrow(/handoffSealingKey\.signature/);
            }
        });

        it("any other spelling of the key is refused, never rewritten", async () => {
            const uncompressed = bytesToHex(secp256k1.ProjectivePoint.fromHex(KEY).toRawBytes(false));
            const offCurve = "02" + "00".repeat(32);
            for (const spelling of ["0x" + KEY, KEY.toUpperCase(), uncompressed, offCurve, KEY.slice(0, 64), 7, undefined]) {
                expect(() => parseMemberProfileDocument(withKey({ scheme: SCHEME, publicKeyHex: spelling }))).toThrow(/handoffSealingKey\.publicKeyHex/);
                expect(tryParseMemberProfileDocument(withKey({ scheme: SCHEME, publicKeyHex: spelling }))).toBeNull();
                // A profile built by hand with that spelling yields no key.
                expect(await profileSealingKey({ handoffSealingKey: { scheme: SCHEME, publicKeyHex: spelling as string } }, EXPECT)).toEqual({ status: "absent" });
            }
        });

        it("a key under a scheme this reader does not know is left out, and the profile still parses", async () => {
            const profile = parseMemberProfileDocument(withKey({ scheme: "x25519-later", publicKeyHex: "anything" }));
            expect(profile.handoffSealingKey).toBeUndefined();
            expect(await profileSealingKey(profile, EXPECT)).toEqual({ status: "absent" });
            expect(await profileSealingKey({ handoffSealingKey: { scheme: "x25519-later", publicKeyHex: KEY } }, EXPECT)).toEqual({ status: "absent" });
        });

        it("a profile with no key has none, and a field that is not an object is refused", async () => {
            expect(await profileSealingKey(parseMemberProfileDocument({ name: "Bob" }), EXPECT)).toEqual({ status: "absent" });
            expect(() => parseMemberProfileDocument(withKey(KEY))).toThrow();
            expect(() => parseMemberProfileDocument(withKey({ publicKeyHex: KEY }))).toThrow(/scheme/);
        });
    });

    describe("tryParseMemberProfileDocument (lenient)", () => {
        it("returns null on a missing name", () => {
            expect(tryParseMemberProfileDocument({})).toBeNull();
        });

        it("returns null on non-object input", () => {
            expect(tryParseMemberProfileDocument(null)).toBeNull();
            expect(tryParseMemberProfileDocument("string")).toBeNull();
            expect(tryParseMemberProfileDocument([])).toBeNull();
        });

        it("returns the parsed shape on a valid document", () => {
            const result = tryParseMemberProfileDocument(VALID_DOC);
            expect(result?.name).toBe("Bob Pizza");
        });

        it("returns null when acceptedTokens is malformed (does not throw)", () => {
            expect(tryParseMemberProfileDocument({
                name: "Bob",
                acceptedTokens: [{ address: "malformed", symbol: "BAD" }],
            })).toBeNull();
        });
    });

    describe("projectAgentServices", () => {
        it("returns reachable=false when no services key is present", () => {
            const result = projectAgentServices({ name: "Bob" });
            expect(result.reachable).toBe(false);
            expect(result.services).toEqual({});
            expect(result.capabilities).toEqual([]);
        });

        it("returns reachable=true even without a name (services-only docs)", () => {
            const result = projectAgentServices({
                services: { mcp: "https://example.com/mcp" },
            });
            expect(result.reachable).toBe(true);
            expect(result.services.mcp).toBe("https://example.com/mcp");
        });

        it("returns reachable=false when input is not an object", () => {
            expect(projectAgentServices(null).reachable).toBe(false);
            expect(projectAgentServices("string").reachable).toBe(false);
            expect(projectAgentServices([]).reachable).toBe(false);
        });

        it("drops non-string capability entries", () => {
            const result = projectAgentServices({
                services: { mcp: "https://example.com" },
                capabilities: ["valid", 42, null, "also-valid"],
            });
            expect(result.capabilities).toEqual(["valid", "also-valid"]);
        });
    });

    describe("assembly bindings carry the full processDesignHash", () => {
        const HASH = `0x${"ab".repeat(32)}`;
        const SUBJECT = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48";

        it("parses a binding's processDesignHash and round-trips it", () => {
            const first = parseMemberProfileDocument({
                name: "Bob",
                processBindings: [{ bindingId: "b-1", subjectAddress: SUBJECT, processDesignHash: HASH }],
            });
            expect(first.processBindings?.[0]?.processDesignHash).toBe(HASH);
            expect(parseMemberProfileDocument(first)).toEqual(first);
        });

        it("refuses a binding that names its assembly by anything but a 32-byte processDesignHash", () => {
            expect(() => parseMemberProfileDocument({
                name: "Bob",
                processBindings: [{ bindingId: "b-1", subjectAddress: SUBJECT }],
            })).toThrow(/processBindings\[0\]\.processDesignHash must be a 32-byte hex hash/);
            expect(() => parseMemberProfileDocument({
                name: "Bob",
                processBindings: [{ bindingId: "b-1", subjectAddress: SUBJECT, processDesignHash: deriveProcessDesignSlug(HASH as `0x${string}`) }],
            })).toThrow(/processBindings\[0\]\.processDesignHash must be a 32-byte hex hash/);
        });
    });

    describe("a binding declares the paths its seller accepts orders on", () => {
        const HASH = `0x${"ab".repeat(32)}` as const;
        const OTHER = `0x${"cd".repeat(32)}` as const;
        const SUBJECT = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48";
        const withPaths = (paths: unknown) => ({
            name: "Bob",
            processBindings: [{ bindingId: "b-1", subjectAddress: SUBJECT, processDesignHash: HASH, paths }],
        });

        it("parses both paths and round-trips them", () => {
            const first = parseMemberProfileDocument(withPaths(["direct", "batch"]));
            expect(first.processBindings?.[0]?.paths).toEqual(["direct", "batch"]);
            expect(parseMemberProfileDocument(first)).toEqual(first);
            expect(acceptedPaths(first, HASH)).toEqual(["direct", "batch"]);
        });

        it("a binding that declares none accepts the direct path alone", () => {
            const first = parseMemberProfileDocument({
                name: "Bob",
                processBindings: [{ bindingId: "b-1", subjectAddress: SUBJECT, processDesignHash: HASH }],
            });
            expect(first.processBindings?.[0]?.paths).toBeUndefined();
            expect(acceptedPaths(first, HASH)).toEqual(["direct"]);
            expect(acceptedPaths(parseMemberProfileDocument(withPaths([])), HASH)).toEqual(["direct"]);
        });

        it("an assembly the profile does not bind is accepted on no path", () => {
            expect(acceptedPaths(parseMemberProfileDocument(withPaths(["batch"])), OTHER)).toEqual([]);
        });

        it("keeps a path this reader does not know out of the set, and refuses a malformed list", () => {
            expect(parseMemberProfileDocument(withPaths(["batch", "another", "batch"])).processBindings?.[0]?.paths).toEqual(["batch"]);
            expect(() => parseMemberProfileDocument(withPaths("batch"))).toThrow(/processBindings\[0\]\.paths must be an array/);
            expect(() => parseMemberProfileDocument(withPaths([7]))).toThrow(/processBindings\[0\]\.paths\[0\] must be a string/);
        });

        it("a profile names a relay among its services", () => {
            const profile = parseMemberProfileDocument({ name: "Bob", services: { relay: "https://relay.example/", rest: "https://x" } });
            expect(profileRelayUrl(profile)).toBe("https://relay.example/");
            expect(profileRelayUrl(parseMemberProfileDocument({ name: "Bob" }))).toBeNull();
        });
    });

    describe("a co-seller binding may name one item in each co-seller's own catalog", () => {
        const HASH = `0x${"ab".repeat(32)}`;
        const SUBJECT = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48";
        const CLAUSE = `0x${"cd".repeat(32)}`;
        const SWIFT = "0x14dC79964da2C08b23698B3D3cc7Ca32193d9955";
        const ROSSO = "0x976EA74026E726554dB657fA54763abd0C3a0aa9";
        const profileWith = (coSeller: Record<string, unknown>) => ({
            name: "Bob",
            processBindings: [{ bindingId: "b-1", subjectAddress: SUBJECT, processDesignHash: HASH, coSellerBindings: [coSeller] }],
        });

        it("parses the item map keyed by the lowercased address and round-trips it", () => {
            const first = parseMemberProfileDocument(profileWith({
                clauseKey: CLAUSE, addresses: [SWIFT, ROSSO], itemIds: { [SWIFT.toLowerCase()]: "kit-fastening" },
            }));
            const binding = first.processBindings?.[0]?.coSellerBindings?.[0];
            expect(binding?.itemIds).toEqual({ [SWIFT.toLowerCase()]: "kit-fastening" });
            expect(parseMemberProfileDocument(first)).toEqual(first);
        });

        it("without the map, the binding parses and round-trips with no item map", () => {
            const first = parseMemberProfileDocument(profileWith({ clauseKey: CLAUSE, addresses: [SWIFT] }));
            const binding = first.processBindings?.[0]?.coSellerBindings?.[0];
            expect(binding?.itemIds).toBeUndefined();
            expect(parseMemberProfileDocument(first)).toEqual(first);
        });

        it("refuses an item named for an address the binding does not designate", () => {
            expect(() => parseMemberProfileDocument(profileWith({
                clauseKey: CLAUSE, addresses: [SWIFT], itemIds: { [ROSSO.toLowerCase()]: "kit-housing" },
            }))).toThrow(/coSellerBindings\[0\]\.itemIds key .* is not one of the binding's addresses/);
        });

        it("refuses an item id that is not a string", () => {
            expect(() => parseMemberProfileDocument(profileWith({
                clauseKey: CLAUSE, addresses: [SWIFT], itemIds: { [SWIFT.toLowerCase()]: 7 },
            }))).toThrow(/itemIds\.0x14dc.* must be a string/);
        });
    });
});

describe("checkSellerBindsProcess — the seller's own bound assemblies, read at the edge", () => {
    const SELLER = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8" as const;
    const BUYER = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266" as const;
    const BOUND = `0x${"11".repeat(32)}` as const;
    const OTHER = `0x${"22".repeat(32)}` as const;
    const KEY = `0x${"33".repeat(32)}` as const;

    const agreementUnder = (processDesignHash?: `0x${string}`): Agreement => ({
        version: "a1",
        buyer: BUYER,
        seller: SELLER,
        clauses: [],
        ...(processDesignHash ? { provenance: { agreementHash: KEY, processDesignHash } } : {}),
    });
    const profileBinding = (processDesignHash: `0x${string}`): MemberProfileMetadata => ({
        name: "Seller",
        processBindings: [{ bindingId: "b", subjectAddress: SELLER, processDesignHash }],
    });

    it("accepts an order under an assembly the seller's profile binds", async () => {
        const reads: string[] = [];
        const check = await checkSellerBindsProcess(agreementUnder(BOUND), SELLER, async (member) => {
            reads.push(member);
            return profileBinding(BOUND);
        });
        expect(check).toEqual({ ok: true });
        // The seller's OWN profile is the one read.
        expect(reads).toEqual([SELLER]);
    });

    it("refuses a batch-path order under a binding that declares only the direct path, and accepts it where the binding declares the batch path", async () => {
        const directOnly = await checkSellerBindsProcess(agreementUnder(BOUND), SELLER, async () => profileBinding(BOUND), "batch");
        expect(directOnly.ok).toBe(false);
        expect(directOnly.reason).toMatch(/does not accept the batch path/);
        const both: MemberProfileMetadata = {
            name: "Seller",
            processBindings: [{ bindingId: "b", subjectAddress: SELLER, processDesignHash: BOUND, paths: ["direct", "batch"] }],
        };
        expect(await checkSellerBindsProcess(agreementUnder(BOUND), SELLER, async () => both, "batch")).toEqual({ ok: true });
        expect(await checkSellerBindsProcess(agreementUnder(BOUND), SELLER, async () => both, "direct")).toEqual({ ok: true });
    });

    it("takes a null path as a path the binding does not accept, never as none named", async () => {
        const check = await checkSellerBindsProcess(agreementUnder(BOUND), SELLER, async () => profileBinding(BOUND), null as never);
        expect(check.ok).toBe(false);
        expect(check.reason).toMatch(/does not accept the null path/);
    });

    it("matches the binding case-insensitively", async () => {
        const upper = `0x${"AB".repeat(32)}` as const;
        const check = await checkSellerBindsProcess(agreementUnder(upper.toLowerCase() as `0x${string}`), SELLER, async () => profileBinding(upper));
        expect(check.ok).toBe(true);
    });

    it("refuses an order under an assembly the seller has not bound, naming it by slug and full hash", async () => {
        const check = await checkSellerBindsProcess(agreementUnder(OTHER), SELLER, async () => profileBinding(BOUND));
        expect(check.ok).toBe(false);
        expect(check.reason).toContain(deriveProcessDesignSlug(OTHER));
        expect(check.reason).toContain(OTHER);
        expect(check.reason).toMatch(/has not bound/);
    });

    it("refuses an order whose agreement carries no provenance leaf — every process instantiates an assembly", async () => {
        const check = await checkSellerBindsProcess(agreementUnder(), SELLER, async () => profileBinding(BOUND));
        expect(check.ok).toBe(false);
        expect(check.reason).toMatch(/names no assembly/);
    });

    it("refuses when no profile reader is given", async () => {
        const check = await checkSellerBindsProcess(agreementUnder(BOUND), SELLER, undefined);
        expect(check.ok).toBe(false);
        expect(check.reason).toMatch(/no member-profile reader/);
    });

    it("refuses when the seller publishes no profile (null) or its profile cannot be read (a throw)", async () => {
        const absent = await checkSellerBindsProcess(agreementUnder(BOUND), SELLER, async () => null);
        expect(absent.ok).toBe(false);
        expect(absent.reason).toMatch(/publishes no member profile/);
        expect(absent.reason).toContain(BOUND);
        const thrown = await checkSellerBindsProcess(agreementUnder(BOUND), SELLER, async () => { throw new Error("gateway down"); });
        expect(thrown.ok).toBe(false);
        expect(thrown.reason).toMatch(/could not be read/);
    });

    it("refuses a profile that binds nothing", async () => {
        const check = await checkSellerBindsProcess(agreementUnder(BOUND), SELLER, async () => ({ name: "Seller" }));
        expect(check.ok).toBe(false);
        expect(check.reason).toMatch(/has not bound/);
    });
});

describe("member profile — the edges of each check", () => {
    const HASH = `0x${"ab".repeat(32)}` as const;
    const HIGHER = `0x${"cd".repeat(32)}` as const;
    const SUBJECT = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48";
    const CLAUSE = `0x${"cd".repeat(32)}`;
    const SWIFT = "0x14dC79964da2C08b23698B3D3cc7Ca32193d9955";
    const binding = (extra: Record<string, unknown> = {}) => ({ bindingId: "b-1", subjectAddress: SUBJECT, processDesignHash: HASH, ...extra });
    const coSeller = (extra: Record<string, unknown>) => ({ name: "Bob", processBindings: [binding({ coSellerBindings: [{ clauseKey: CLAUSE, addresses: [SWIFT], ...extra }] })] });

    it("keeps each field's own value, never its label", () => {
        const parsed = parseMemberProfileDocument({
            name: "Bob",
            subjectAddress: SUBJECT,
            specialty: "Italian",
            catalogURI: "ipfs://QmCatalog123",
            location: { geohash: "dr5reg", addressText: "Manhattan, NY" },
            assets: { imageBaseURI: "ipfs://QmImages/" },
            acceptedTokens: [SWIFT],
            defaultTokenAddress: SWIFT,
            processBindings: [binding()],
        });
        expect(parsed.subjectAddress).toBe(SUBJECT);
        expect(parsed.specialty).toBe("Italian");
        expect(parsed.catalogURI).toBe("ipfs://QmCatalog123");
        expect(parsed.location).toEqual({ geohash: "dr5reg", addressText: "Manhattan, NY" });
        expect(parsed.assets).toEqual({ imageBaseURI: "ipfs://QmImages/" });
        // A bare address reads as that address with no symbol.
        expect(parsed.acceptedTokens).toEqual([{ address: SWIFT, symbol: "" }]);
        expect(parsed.processBindings?.[0]?.bindingId).toBe("b-1");
    });

    it("refuses null where a field is an object, a list or an address: null is no absence", () => {
        for (const field of ["subjectAddress", "location", "branding", "assets", "acceptedTokens", "profileClauseValues", "processBindings", "buyerProcessDesigns", "services", "handoffSealingKey"]) {
            expect(() => parseMemberProfileDocument({ name: "Bob", [field]: null }), field).toThrow();
        }
        expect(() => parseMemberProfileDocument({ name: "Bob", processBindings: [binding({ paths: null })] })).toThrow(/paths must be an array/);
        expect(() => parseMemberProfileDocument({ name: "Bob", processBindings: [binding({ coSellerBindings: null })] })).toThrow();
        expect(() => parseMemberProfileDocument(coSeller({ itemIds: null }))).toThrow();
    });

    it("names what is wrong with a co-seller binding's addresses and its item ids", () => {
        expect(() => parseMemberProfileDocument(coSeller({ addresses: "none" }))).toThrow(/coSellerBindings\[0\]\.addresses must be an array of addresses/);
        expect(() => parseMemberProfileDocument(coSeller({ itemIds: { [SWIFT.toLowerCase()]: undefined } }))).toThrow(/itemIds\.0x14dc.* must be a string/);
    });

    it("leaves out a path it does not know wherever its name sorts, and refuses an entry that is no string", () => {
        const paths = (list: unknown) => parseMemberProfileDocument({ name: "Bob", processBindings: [binding({ paths: list })] }).processBindings?.[0]?.paths;
        expect(paths(["zzz", "batch"])).toEqual(["batch"]);
        expect(paths(["zzz"])).toBeUndefined();
        expect(() => paths([undefined])).toThrow(/paths\[0\] must be a string/);
    });

    it("a sealing key under an unknown scheme is left out wherever the scheme's name sorts, and a null signature is refused", () => {
        for (const scheme of ["!", "~"]) {
            expect(parseMemberProfileDocument({ name: "Bob", handoffSealingKey: { scheme, publicKeyHex: "not a key" } }).handoffSealingKey).toBeUndefined();
        }
        const publicKeyHex = bytesToHex(secp256k1.getPublicKey(secp256k1.utils.randomPrivateKey(), true));
        const key = { scheme: "figaro:sealed-message:v1", publicKeyHex };
        expect(parseMemberProfileDocument({ name: "Bob", handoffSealingKey: key }).handoffSealingKey).toEqual(key);
        expect(() => parseMemberProfileDocument({ name: "Bob", handoffSealingKey: { ...key, signature: null } })).toThrow(/signature must be a 65-byte signature/);
    });

    it("an empty list of accepted tokens needs no default, and a default is refused unless it is one of them", () => {
        expect(parseMemberProfileDocument({ name: "Bob", acceptedTokens: [] }).acceptedTokens).toEqual([]);
        const low = "0x0000000000000000000000000000000000000001";
        const high = "0xffffffffffffffffffffffffffffffffffffffff";
        expect(() => parseMemberProfileDocument({ name: "Bob", acceptedTokens: [low, high], defaultTokenAddress: SWIFT })).toThrow(/defaultTokenAddress must be one of acceptedTokens/);
    });

    it("keeps only the services and the capabilities that are strings, and reads services from a plain object alone", () => {
        expect(Object.keys(parseMemberProfileDocument({ name: "Bob", services: { relay: "https://r", other: undefined } }).services!)).toEqual(["relay"]);
        const projected = projectAgentServices({ services: { relay: "https://r", other: undefined }, capabilities: ["quote", undefined] });
        expect(Object.keys(projected.services)).toEqual(["relay"]);
        expect(projected.capabilities).toEqual(["quote"]);
        const unreachable = { services: {}, capabilities: [], reachable: false };
        for (const services of [null, "x", 7, ["https://r"]]) expect(projectAgentServices({ services })).toEqual(unreachable);
        expect(projectAgentServices(Object.assign(() => 0, { services: { relay: "https://r" } }))).toEqual(unreachable);
        expect(projectAgentServices(Object.assign([], { services: { relay: "https://r" } }))).toEqual(unreachable);
    });

    it("reads the paths of the binding that names the design, not of one whose hash sorts after it", () => {
        const profile: Pick<MemberProfileMetadata, "processBindings"> = {
            processBindings: [
                { bindingId: "b-0", subjectAddress: SUBJECT, processDesignHash: HIGHER, paths: ["batch"] },
                { bindingId: "b-1", subjectAddress: SUBJECT, processDesignHash: HASH },
            ],
        };
        expect(acceptedPaths(profile, HASH)).toEqual(["direct"]);
    });

    it("a relay that is blank, or no string, is no relay", () => {
        expect(profileRelayUrl({ services: { relay: "   " } })).toBeNull();
        expect(profileRelayUrl({ services: { relay: 7 as never } })).toBeNull();
        expect(profileRelayUrl({ services: { relay: " https://r " } })).toBe("https://r");
    });

    it("a seller that binds only a design whose hash sorts after the order's has not bound the order's", async () => {
        const seller = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8" as const;
        const agreement: Agreement = {
            version: "a1", buyer: "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266", seller, clauses: [],
            provenance: { agreementHash: `0x${"33".repeat(32)}`, processDesignHash: HASH },
        };
        const check = await checkSellerBindsProcess(agreement, seller, async () => ({
            name: "Seller", processBindings: [{ bindingId: "b", subjectAddress: seller, processDesignHash: HIGHER }],
        }));
        expect(check.ok).toBe(false);
        expect(check.reason).toMatch(/has not bound/);
    });
});
