# Reference assemblies — the onboarding set

Each file here is a real-world composition a newcomer can recognize, fork, and
bind to on day one, written in the readable shape: one agreement per order
(`agreements[]`), each naming the written agreement it binds (`agreement`, a
file in `agreements/`, the sibling directory) and carrying its own topology
(`follows`, `agreement-<j>` labels); `processClauses` by clause name
(`name@version`) for the terms composed once for the whole design. The
agreements are written first and reused: `agreements/counter-sale.json` is
bound by `pos.json` and `equipment-hire.json`, `freelance-deliverable.json` by
`freelancer.json` and the root of `freelancer-value-chain.json`. The files keep
that shape; the populate path builds the registered shape from it at deploy:
`composeAuthoredAgreement` (in the SDK) composes each written agreement —
names resolved to keys, the key derived — and
`composeAuthoredProcessDesign` builds each assembly over the agreements its agreements
name (each binds the agreement's hash and carries its written `follows`), then the seeding pins and registers each DISTINCT agreement once on
the list of keys' agreement entries (one stake each; a key already registered is skipped) and
registers the assembly on the list of keys under the process design kind. Identity is content-derived
for both kinds (the `agreementHash`, a merkle root over the composed clauses;
the `processDesignHash`, a merkle root over the agreements), first-write-wins,
so re-anchoring is a no-op and independently composing the same design
collapses onto the same on-chain bindings. This directory and `agreements/`
are `clauses/`' siblings: clauses are the vocabulary, agreements the terms of one
order, these the worked sentences.

**This is a user-onboarding surface, distinct from the e2e scenario machinery**
(which exists to prove the frontend generic). Each scenario below is
tested as its row says, and those tests are part of the onboarding story — read them to see
the scenario driven end to end, down to the ERC-20 balance changes
asserted from chain:

| Reference | Composition | The story | Proven by |
|---|---|---|---|
| `pos.json` | 1 order | A buyer and a seller at the counter, both bonded, the payment transferred at the buyer's resolution | `orders-accept.devnet.spec.ts` (single-order accept) |
| `local-commerce.json` | 2 orders | Merchant + gig courier each bonded in its own order with the buyer, both paid at one resolution | `local-commerce.devnet.spec.ts` (full cycle incl. dispute-free resolution) |
| `freelancer.json` | 1 order | A digital deliverable over the encrypted hand-off, paid at the buyer's resolution | `content-delivery.devnet.spec.ts` |
| `freelancer-value-chain.json` | 3 orders | A lead freelancer + contributors, one resolution | `freelancer-chain.devnet.spec.ts` (full cycle: three encrypted deliveries, one resolution) |
| `tradelens.json` | 6 orders | The containerized import chain: shipper → inspection → forwarder → reefer carrier → customs → drayage; every agreement carries the property-transfer clause from signing, so a cargo sold in transit is squared by the parties, attested on each order, and paid as they agreed when the buyer resolves; the title passes by the instrument the parties fingerprint, never on chain | `scenario-tradelens` + `tradelens-runtime` |
| `aerial-survey.json` | 1 order | A credentialed drone operator flies a committed window and route; the flight's co-produced log is part of the service (each party holds its copy) | `data-market.devnet.spec.ts` (full cycle: adopt, dual posture, ERC-20 balance assertions, self-authenticating data-terms leaf) |
| `aerial-survey-open-data.json` | 1 order | The SAME flight with the disclosure regime `open` — one changed design fill, a different processDesignHash: regime variants are sibling assemblies, and whether a market flies open or closed is decided by adoption, never by the protocol | sibling of the above (`data-market.devnet.spec.ts` asserts both siblings anchored under distinct processDesignHashes) |
| `data-stream-subscription.json` | 1 order | A window of licensed access to another member's live data — credential over the encrypted hand-off, every entry a leaf provable against the resolved agreement that produced it; gas is paid once per window, never per data point | `data-market.devnet.spec.ts` (full cycle: license anchored to the resolved flight process, encrypted hand-off evidence, self-authenticating license leaf) |
| `equipment-hire.json` | 1 order | A renter hires equipment straight from its owner — the same shape as the point-of-sale reference, plus the designer's own denomination pinned once for the whole composition, so no token picker ever appears at checkout | `equipment-hire.devnet.spec.ts` (full cycle: no picker, the pin drives the commitment and every value leg, the commerce/pin provenance pair asserted from the committed agreement) |
| `tradelens-florin.json`, `local-commerce-florin.json`, `courier-delivery-florin.json`, `drayage-delivery-florin.json`, `reefer-carriage-florin.json` | 6, 2, 1, 1, 1 orders | The florin-gated twins: each composes its original's agreements unchanged (the single-order ones bind one transport agreement each), plus `figaro-utility-token` pinned to the deployment's `FlorinToken` — a designer's own token as the door to its process, beside the original design or agreement, which stays open to any token | `florin-gated-courier.devnet.spec.ts` (full cycle on the courier twin: no picker, the florin drives the commitment and every value leg, read from chain); `sdk/tests/florinTwins.test.ts` (the sign gate refuses a twin's order in any other token) |

`documents/` ships the raw bytes of every document an assembly affixes (consent
anchors commit the document's keccak256 and `ipfs://` locator INSIDE the
agreement — the bytes must pin byte-identical on any network for the
`agreementHash`, and so the assembly hash, to reproduce; the populate path
pins them first).

A reference that composes `figaro-utility-token` (`equipment-hire.json` and the
florin-gated twins) is the one exception to "re-anchoring is a no-op over the checked-in bytes": the
clause's `currency` is a live ERC-20 address, new on every fresh deploy, so the
written file leaves the pin unfilled (`"figaro-utility-token": {}` — a required
field missing, which the format refuses to sign) and the populate path fills
the deployment's token into it before anchoring (the SDK's
`fillDeployTimeCurrency`, which reads the pin by the spec's shape: an
assembly-scoped clause of the denomination article, its designer-filled
`address-hex` field) — the anchored processDesignHash is over the FILLED assembly,
never the written one. A written file may instead name the deployment's own
address that fills its pin — `"deployTimeCurrency": { "deployment": "florinToken" }`,
as the florin-gated twins do — and the seeding fills that address in place of
the deployment's token (the SDK's `deployTimeCurrencyOf`; the populate path
reads the deployment record named by `DEPLOYMENT_RECORD`). The key is the
written form's only: the build drops it, so it enters no hash. A spec that wants this reference's slug hashes the
filled assembly too (`referenceAssemblySlugWithLiveCurrency`,
`devnet-helpers.ts`), not the raw file.

The written shape is published as a JSON Schema beside the clause's,
`sdk/src/process-design.schema.json`, which also describes the pinned form;
`sdk/tests/documents/schema-conformance.test.ts` keeps that `.schema.json` and
`composeAuthoredProcessDesign` in lockstep over these files.
Conformance: `frontend/tests/lib/referenceAssemblies.test.ts` — every written
agreement names itself, says what it is and is bound by a reference assembly;
every assembly parses, hashes, resolves its topology, composes only registered
clauses, carries on every order exactly the clauses its written agreement names,
carries its editorial
identity (the name/summary/description a stranger reads first), and every
affixed document reproduces its committed hash from the shipped bytes.

Each document may carry a `faq`: the questions a party to that assembly asks and
the designer's answers (where orders come from, what a party needs in hand, how
and when each side is paid). It is editorial, excluded from the assembly hash,
and the users' FAQ renders every published assembly's entries from the registry at
runtime — the site never lists them.

Editorial prose here is audience-owned (the general-public register). Adding a
reference: write its agreements in `agreements/` (or name ones already there),
compose the assembly over them (the designer canvas or by hand), verify with
the conformance test, and give it the story a newcomer would recognize.
