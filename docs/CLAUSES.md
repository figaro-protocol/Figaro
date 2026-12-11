# Clauses — the spec, its validation, and how to add one

A clause is data: a JSON spec, registered publicly, that defines one term of an
agreement. Its content is validated off the chain against the spec: by a
signer's tool before signing, and by a reader against a disclosed content. The
published format (`sdk/src/clauses/clause-spec.schema.json`) states the rules
for any tool in any language; this project's SDK (`@figaro-protocol/sdk/clauses`)
is one such tool. The chain registers the
clause's key — `keccak256` of the canonical bytes of the spec without its
top-level `block`, its identity and its content hash at once — and binds each attestation to the signed
agreement; it validates no content shape. The batch path binds the same
hashes: a batched attestation carries the coordinator's `clauseDataHash`,
inclusion proof and `contentRef`, and the proof program reads no spec
(`SCALING_STRATEGY.md` § "The proof program reads no clause").
Both paths keep the property that matters: a never-seen clause is attestable,
and batch-resolvable, with zero per-clause on-chain code.

This file owns the spec format and the seam inside it, the lockstep between
spec and registration, the design rules for clauses, and the checklist for
adding one. The list of clauses is the directory `clauses/`; each spec's
`description` says what it carries.

## Every clause is a merkle leaf

Every clause is a merkle leaf under `checkoutHash`. The commitment
struct (`src/core/kernel/CommitmentTypes.sol`, struct `Commitment`) carries
what every order must carry: the parties, the token (`token`), the
`payment`, `runningTotal`, the `checkoutHash`, the salt and the
`commitDeadline`. Both parties sign that struct, and it names the merkle root, so
the struct and the clauses are signed together. No term that every order
carries is a registered clause, and no clause restates a field of the
struct: `figaro-commerce` declares only `lineItems`, and a clause carrying
`payment` or `currency` beside them declares a field its spec does not, which
the sign gate refuses. Every reader takes the payment and the token from the
commitment (or from `OrderCommitted`, which carries both), never from a
clause. The one comparison the gate makes across the two is the
denomination pin: where an assembly composes a clause whose spec declares one
(`specDenominationPinField`: assembly-scoped, of the denomination article,
with exactly one designer-filled `address-hex` field, whatever its name;
`figaro-utility-token`'s `currency` is the reference one), the gate requires
the commitment's token to equal it. The lines a clause marks as priced
(`block.checkout.pricedLines`, § "Clause-spec format") are never compared with
the payment: a review shows their sum beside it and says the two are not held
equal.

Beside the clause leaves, the agreement format carries one reserved leaf: the
**provenance leaf**, the link from an order to the registered agreement and the
assembly it instantiated. Its key is `keccak256("figaro-agreement-provenance")`
(`0x26dc18a2251a8f4629ada6df88b7c98553e011c08682d28ce5bb51a441227dc6`), its
committed content is exactly the canonical JSON
`{"agreementHash":"0x<64 lowercase hex>","processDesignHash":"0x<64 lowercase hex>"}`,
and its leaf follows the clause-leaf convention,
`keccak256(keccak256(key ‖ keccak256(content)))`, the same convention as a
clause, whose leaf key is the clause key. The provenance key is a
constant of the format, distinct from every clause key under keccak256's
second-preimage resistance: no spec describes the leaf, no reader resolves it
as a clause or an agreement, and no key is credited from it:
`UsageCounter.recordUse` and the guest's `apply_usage_claims`
(`prover/lib/src/kernel.rs`) read it from a process's first order to attribute
the process to the process design it names. Checkout writes the leaf from the
agreement the order instantiates — the agreement's `agreementHash` and the process
design's `processDesignHash`; an agreement that names no process design carries no
provenance leaf. The SDK owns the format (`PROVENANCE_LEAF_KEY`,
`provenanceLeafBytes`, `computeProvenanceLeaf`, `agreementLeaves`,
`buildProvenanceInclusionProof`, `provenanceLeafAttestation` in
`sdk/src/agreement.ts`); `UsageCounter.provenanceLeaf` and the guest's
`PROVENANCE_LEAF_KEY` hold the same constant. The guest accepts an
attestation of the leaf on inclusion alone, as the coordinator does, and
rebuilds the leaf from a usage claim's `agreementHash` and `processDesignHash`
only at the claim (`apply_usage_claims`). `decodeProvenanceContent(bytes)` returns `{ agreementHash,
processDesignHash }` or `null`.

The agreement format carries a second leaf of its own: the **topology leaf**,
the orders this order follows (`Agreement.follows`, their FigaroCore order
hashes, in the order the design names them, `[]` for the root of its
process). A tool without the SDK rebuilds it from these bytes:

- the label is the string `figaro-agreement-topology`, and the domain is
  its `keccak256`, `TOPOLOGY_LEAF_DOMAIN` =
  `0xbb19ab0597c6d28223160cd73f765e7ab09fb47de53be100cb982aec5ebc63af`;
- the committed content is the canonical JSON `{"follows":[…]}`, each edge
  `"0x<64 lowercase hex>"`, in the order given, no whitespace; a root's is
  `{"follows":[]}`;
- the data hash is `keccak256(content)`;
- the leaf is `keccak256(keccak256(TOPOLOGY_LEAF_DOMAIN ‖ uint256(n) ‖
  dataHash))`, `n` the number of edges as a 32-byte big-endian word: an
  inner preimage of 96 bytes. A root's leaf is
  `0xa17e1e2abf5a5709c413cce584db7e38200a19361ad5e98542a85c44a06b8709`.

The `checkoutHash` is the merkle root over every leaf of the agreement: one per
clause (an agreement naming one clause key twice is refused), the provenance
leaf when the agreement names a design, and the topology leaf when it carries
`follows`. A tool without the SDK rebuilds the root by these rules
(`sortLeaves`, `hashPair` and `buildMerkleRoot` in `sdk/src/agreement.ts`):

- the leaves are sorted in ascending order of their 32-byte values read as
  unsigned integers (the SDK compares their lowercase hex, which gives the
  same order);
- each layer pairs its nodes left to right, the first with the second, the
  third with the fourth, and so on, and a pair hashes as
  `keccak256(min(a,b) ‖ max(a,b))`, the smaller value first, a 64-byte
  preimage;
- a node left without a partner at the end of a layer goes up to the next
  layer unchanged; it is never hashed with itself;
- the root is the one node left: a one-leaf tree's root is its leaf, and an
  empty tree's is `bytes32(0)`.

An assembly's root is built by the same rules over the assembly tree's leaves
(`processDesignHashOf`, `sdk/src/process.ts`).

The inner preimage of a clause leaf, and of the provenance leaf, is 64 bytes,
a key and a data hash. No pair of a 32-byte key and a 32-byte data hash
reproduces a 96-byte preimage's hash, so no clause key opens the topology
leaf: no key exists to register in the list of keys under the clause kind, no attestation can name
it (`AttestationCoordinator` rebuilds the clause shape), and no usage claim
counts it. Why a reserved key in the clause-leaf shape would not do is
`docs/DESIGN_DECISIONS.md` § 31. An assembly leaf's inner
preimage is also 96 bytes (domain, key, data hash), and it is kept apart from
the topology leaf by its first word, the domain: `PROCESS_LEAF_DOMAIN` =
`keccak256("figaro-process-design-leaf")` =
`0x802449f757d31bc3c9c7249e801c5412cb58fc141bc7f054d74cfbf85417b3c5`, against
`TOPOLOGY_LEAF_DOMAIN` = `keccak256("figaro-agreement-topology")` =
`0xbb19ab0597c6d28223160cd73f765e7ab09fb47de53be100cb982aec5ebc63af`. A
field leaf of a private clause's data hash is no leaf of the agreement's
tree: it is a leaf of the clause's own field tree, from whose root and name
list the clause's data hash is made, and its inner preimage is 128 bytes under the domain
`keccak256("figaro-clause-field")` (§ "Clause-spec format", "One field of a
private set"). The edges are fixed at
commit and have no later stage, so no attestation of them is lost. The leaf stays
double-hashed, so it never passes as an internal node.

Checkout writes `follows` from the assembly entry the order instantiates,
each label mapped to the order hash of that entry's order, as it writes the
provenance. Every agreement built from a design carries the leaf, an empty
list included, so absence never reads as "no edges"; an agreement built
without a design leaves it absent. The sign gate refuses an agreement that
names a design (its provenance) and carries no topology leaf, and any
topology leaf whose edges are not distinct 32-byte hashes
(`validateCommitmentAgreement`). It also refuses an order whose leaf names
another number of orders than the design entry it matches follows entries,
and a commitment that opens a process (`processId` zero) whose leaf names
any order. It does not check which orders the edges name: an order hash
depends on that order's parties, payment and salt, which no design carries,
so the counter-signer checks them against the chain before it signs
(`followedOrderIssues`; `docs/DATA_LAYER.md`, the paragraph "The
counter-signer is the first reader of the edges"). The SDK owns the format (`TOPOLOGY_LEAF_LABEL`,
`TOPOLOGY_LEAF_DOMAIN`, `topologyLeafBytes`, `topologyContentRef`,
`computeTopologyLeaf`, `agreementLeaves` in `sdk/src/agreement.ts`); no
contract and no proof program holds the constant.

## The registered agreement and the assembly — units above the clause

Three design-time objects, one list of keys, each under its own kind: a clause is its spec
(the clause kind), a registered agreement is an agreement at design time, its
registered design and not a second object beside the agreement completed at checkout
(the lexicon has one entry for both) — a merkle tree of clauses, one leaf per composed
clause with the designer's fills, value-free, keyed by its root, the `agreementHash`
(the agreement kind), and an
assembly is a merkle tree of agreements, each binding a registered agreement by
its `agreementHash`, plus the assembly-scoped terms (the process design kind). Assemblies use agreements, agreements use clauses, and
neither knows what uses it; every arrow is off-chain, in the pinned documents.
The list of keys checks nothing about a process design's agreements, and the
designer rewards read entries of the process design kind alone: only a process design earns. Each document's published
shape is a JSON Schema beside the clause's: `sdk/src/agreement.schema.json` and
`sdk/src/process-design.schema.json`, each covering the written form (clauses and
agreements by name, as `agreements/` and `process-designs/` are written) and the
registered or pinned form (by key), each `.schema.json` kept in lockstep with the
composer and the builder over the reference files by
`sdk/tests/documents/schema-conformance.test.ts` beside `sdk/src/agreement.schema.json`.

**The agreement.** The reusable unit a designer composes an assembly
from. Its document, `RegisteredAgreement`, is `{ name?, summary?, description?,
clauses }`, where `clauses` maps each clause key to the designer's fills —
value-free, and with no topology, because who follows whom belongs to the
assembly entry; one registered agreement can therefore sit in any entry of
any assembly. It composes at least one clause: an empty one's key is
`bytes32(0)`, which the list of keys' `register` refuses
(`ZeroKey`). Its key is the merkle root over one leaf per
composed clause, each leaf `keccak256(keccak256(clauseKey ‖ keccak256(fills)))`
under the agreement format's own leaf convention (`agreementHashOf(doc)` in the
SDK; a one-clause agreement's hash is its leaf), so a clause's membership in a
registered agreement is a merkle proof (`buildRegisteredClauseInclusionProof`); the
editorial fields are excluded from it. The designer pins the document and registers the key with
the list of keys' `register(kind, key, contentURI)`, under the agreement kind with the `agreementHash` as the key, under a stake.
The design-time `agreementHash` is never the runtime `checkoutHash`: the first
names the value-free composition, the second is the merkle root of one filled
order.

**Hydration.** A reader fetches the document from the binding's `contentURI`,
parses it, and requires `agreementHashOf(doc)` to equal the registered key
(`anchorRegisteredAgreement(raw, agreementHash)`, as `anchorProcessDesign` recomputes
an assembly's root). The check is on the key, not the raw bytes, because the
editorial fields sit outside the key. A failed fetch, a failed parse or a
mismatch is absence: the agreement, and so the assembly, is not offered, and
nothing falls back to a bundled or inline copy. Bindings are never cleared,
so a withdrawn stake leaves the agreement hydratable — an assembly composed
from it keeps working — while the drawer offers only live agreements for a new
composition. A registered agreement earns nothing from the designers' reserve.

**The assembly.** The assembly document is `{ name?, summary?, description?,
faq?, processClauses?, agreements: [{ id: "agreement-<i>", agreementHash,
clauses, follows }] }`. Each entry of `agreements` is an agreement (`ProcessDesignAgreement`):
a position that holds one registered agreement, the fills that belong to
the position (`clauses`, `{}` when it fills none), and `follows`, the labels
`["agreement-<j>", …]` of the entries it follows (`[]` or absent on the
root). The topology is never a clause: at design time it is the entry's
`follows`, at runtime the signed agreement's topology leaf. The
assembly's key, `processDesignHash`, is the merkle root built with the clause-leaf
convention above over one leaf per agreement `i` (0-based, assembly order) — key
the agreement's `agreementHash`, content the canonical JSON
`{"agreement":i,"clauses":{…},"follows":[…]}` (object keys sorted, arrays in
assembly order, `follows` `[]` when absent) — and, when any clause that
binds the whole process design (`scope: "process"`) is composed, one process clauses leaf, key
`PROCESS_CLAUSES_LEAF_KEY = keccak256("figaro-process-clauses")`, content the
canonical JSON of `processClauses`. A one-leaf tree's root is its leaf.
Agreements are ordered, so one registered agreement may hold two. The
editorial fields are excluded from the root. Membership of an agreement in an
assembly is a membership proof: the sorted-pair proof of its agreement leaf under
`processDesignHash` (`buildAgreementInclusionProof(assembly, i)`, with
`agreementLeafBytes(entry, i)` giving the content and `agreementContentHash` its
hash). Every leaf of the assembly tree, the agreement leaves and the process clauses leaf,
is built in the assembly tree's own shape,
`keccak256(keccak256(processLeafDomain ‖ key ‖ dataHash))` with
`processLeafDomain = keccak256("figaro-process-design-leaf")`, where the agreement format's leaf is
`keccak256(keccak256(key ‖ dataHash))`: a tree over agreements and a tree over
clauses never share one shape, so no agreement root opens an assembly
leaf. The SDK owns the format (`processDesignHashOf`, `computeProcessLeaf`,
`PROCESS_LEAF_DOMAIN`, `ProcessDesignAgreement`, `PROCESS_CLAUSES_LEAF_KEY` in
`sdk/src/process.ts`); no contract and no guest holds it, since none proves an
agreement's membership in a process design (`DESIGN_DECISIONS.md` § 47).

**Two reserved keys.** `PROVENANCE_LEAF_KEY` and `PROCESS_CLAUSES_LEAF_KEY` are
constants of the format, never a clause key and never an `agreementHash` a
reader resolves. No registry refuses them: the list of keys
(`src/registries/KeyRegistry.sol`) reserves no key but zero under any kind, and no contract credits a key, so a registration
under either is a listing no reader hydrates. The SDK refuses a clause entry
under the provenance key or the topology leaf's domain
(`agreementLeaves` `sdk/src/agreement.ts:714`), and refuses both reserved
keys as an `agreementHash` in a process design or a composed clause key
(`assertNotReservedKey` `sdk/src/process.ts:307`, called at `assertNotReservedKey` `sdk/src/process.ts:58` and
`assertNotReservedKey` `sdk/src/process.ts:318`).

**An agreement carries the clauses its designer composed, and no other.**
No clause is written into an agreement by the tooling: `composeOrderAgreement`
(`sdk/src/projection.ts`) keeps exactly the designer's selection and refuses
only an agreement composing no clause. `figaro-commerce` is a clause like any
other, composed where the parties commit the list of line items, or left out.
No clause is required: the topology is the agreement format's own leaf, and
the commitment carries the payment and the token, so an agreement that
composes no clause marking priced lines still carries its payment; what it
does not commit is the list of what the payment buys. The designer's review
screen names each such order before publishing. A reference agreement file
(`agreements/*.json`) names its clauses by name. Checkout fills
values and writes the topology; it never adds or drops a clause. Each order's agreement is the agreement's hydrated
registered agreement with the agreement's own fills merged over it (the agreement's fill
wins for the keys it names) and the assembly-scoped clauses beside it; the
values are filled, the entry's `follows` labels are mapped to order hashes
and written as the topology leaf, the provenance leaf is written from the
agreement, and the merkle root of the result is the order's `checkoutHash`.

## The SDK's validation

`@figaro-protocol/sdk/clauses` exposes one generic engine; `sdk/README.md` is
its manual.

- `parseClauseSpec(json)` — validates a spec against the published clause-spec definition
  (`sdk/src/clauses/clause-spec.schema.json`): a closed subset of JSON Schema
  (`string`, `integer`, `bigint` as a decimal string, `boolean`, `enum`,
  `array`, `object`). An `enum` field names at most 256 values, since a
  value encodes as its `uint8` position; a spec with more is refused at
  parse. A string field's `format` is an open axis: any non-empty
  string is a valid value; the validator enforces the formats it knows
  and treats the rest as plain strings; an interface may map a known format to
  a richer input. It applies the private set's rules (§ "Clause-spec format",
  "Public and private fields, and the blinding field"): a set that declares a
  private field declares exactly one blinding field, of one shape, at its top
  level, and no set mixes public and private fields. The attribute is present
  only as `true`: a field carrying `"blinding": false` is refused. A
  `disposition` other than `"public"` or `"private"`, and a `formatFromField`
  that is not a non-empty string, are refused too. The verdicts are pinned
  case by case in `sdk/tests/clauses/engineVectors.test.ts`, and
  `sdk/tests/clauses/clauseFuzz.test.ts` runs the parser and the validator on
  generated specs and content.
- `validateContent(content, spec, { stage? })` — validates a value against a
  parsed spec; rejects unknown fields; applies `spec.stages[stage]` when a
  stage is named. It applies the grain cap, cap(disposition,
  geocodeStandard) (`sdk/src/clauses/grain.ts`), to the resolved format,
  static or named by a sibling (`resolveInputFormat`): a string field's
  static `format`, or, when it declares `formatFromField`, the named
  sibling's committed value, then that sibling's default, then `format`. A
  stage field's `formatFromField` names a field of the same stage, and
  resolves among that stage's fields only. When two fields share the
  sibling's name, the first gives the default. The validator reads the
  defaults from a map it builds once per object, so a set of n fields costs
  n lookups. The cap knows four standards, by
  their format value, and reads the grain each one writes in its code:

  | Format | The grain it reads | Public cap | Private cap |
  |---|---|---|---|
  | `geohash` | the length in characters | 6 | 12 |
  | `h3` | the resolution of the cell index, written in hex | 8 | 15 |
  | `s2` | the level of the cell token, written in hex | 13 | 30 |
  | `olc` | the Open Location Code's length, its significant digits | 6 | 15 |

  Each public cap is the finest grade whose cells are, on average, no
  smaller than a six-character geohash cell at 45 degrees of latitude
  (about 0.53 km²): H3 resolution 8 averages 0.74 km², S2 level 13 1.27 km²,
  and an Open Location Code of length 6 is 0.05 degrees a side, where length 8
  is about 0.05 km². Each private cap is the standard's own finest grade,
  except geohash's, which stops at 12 characters. Under one of these formats,
  a value finer than its disposition's cap is refused. Under `h3`, `s2` and
  `olc`, so is a value that is no code of the standard (an H3 index whose mode is not a cell, an S2
  token whose lowest set bit is at an odd position or above bit 60, an Open
  Location Code with odd padding), because no grain can be read from it. A
  geohash's grain is its length alone, and its characters are not checked: a
  value of the right length that is no geohash passes the cap, which still
  holds, since a geohash cell is no finer than its length (`grainOf`,
  `sdk/src/clauses/grain.ts`). A field that must hold a geohash declares a
  `pattern`. The field's
  `maxLength` stays the structural ceiling. An array whose item spec declares
  one of these formats caps each item by the array field's disposition. A
  standard it carries no grain knowledge of is bounded by `maxLength` only. The
  reference clause `figaro-geolocation` declares `geocodeStandard` as an
  `enum` of the four, so under it every public endpoint is capped
  (`docs/DESIGN_DECISIONS.md` § 37). An
  `integer` value is a JSON number inside the safe range
  (±(2^53 − 1)), however the text writes it (`5`, `5.0` and `5e0` are one
  integer, read exactly in any language); a `bigint` value is an unsigned decimal string inside the
  uint256 word. Content that validates encodes. Every
  integer a spec itself declares (`version`, a bound, a length, an item
  count) is inside the safe range too.
- A string field's `pattern` is a regex written in the **portable core** —
  the constructs that regex libraries in different languages read alike
  (JavaScript's and Rust's `regex` crate among them), so every reader of the
  published format gives one verdict. The published format states the core
  (`sdk/src/clauses/clause-spec.schema.json`, `pattern`), and
  `isPortablePattern` (`sdk/src/clauses/safeRegex.ts`) is the SDK's statement
  of it: printable ASCII, at most 256 characters; literals, `.`, classes,
  groups `(...)` and `(?:...)`, `\d \D \w \W \s \S`, escaped punctuation,
  `^ $ \b \B`, alternation, and the quantifiers `* + ? {n} {n,} {n,m}` with
  counts up to 64, each optionally lazy. The pattern's **expanded size**
  (`portablePatternSize`) is one integer, computed with integer arithmetic, so
  it is exact in any language. Each atom and each
  assertion counts one, and each `|` counts one. A group counts one more
  than what it holds, and `*`, `+` and `?` count one more than what they
  follow. A counted quantifier counts what it follows plus one, times `m`
  for `{n,m}`, `n` for `{n}` and `n + 1` for `{n,}`. The size counts every
  state an automaton holds, so nesting cannot hide cost: `(?:(?:a)*)*`
  counts five. The domain-name pattern `^([a-z0-9-]+\.)+[a-z]{2,}$` counts
  13, and the longest in `clauses/`, `^[A-Za-z0-9][A-Za-z0-9 ./-]{0,63}$`,
  counts 129.
- A pattern whose expanded size is past 4,096 (`MAX_PATTERN_EXPANSION`)
  does not parse. Nested counts multiply, so a short
  pattern such as `(?:(?:(?:(?:a{64}){64}){64}){64})` stands for millions of
  states. Under the limit the SDK's automaton holds at most three
  instructions per unit of size, and the SDK builds it when the spec parses,
  so a pattern that cannot be built is a parse refusal. A value under a
  pattern the SDK cannot run, as in a spec built in code, is refused with the
  reason "cannot be run", never counted as matching. A spec whose pattern is
  outside the core does not parse. A patterned field's
  value is printable ASCII; a value outside it does not validate.
- A pattern is untrusted, since anyone registers a spec, and the SDK never
  runs it by backtracking. It never runs a spec's pattern on JavaScript's
  `RegExp`, which takes
  exponential time on a pattern such as `(a+)+$` or `^(a|a)*$`: it compiles
  the pattern once, into a Thompson automaton over the portable core, and
  runs it as a state set, so a value is matched in time linear in its length
  (`portablePatternMatches`, `sdk/src/clauses/safeRegex.ts`). It reads the
  classes in ASCII, with no Unicode tables.
- The work of matching a value is its length in UTF-16 units times its
  pattern's expanded size. A value whose work is past 4,194,304
  (`MAX_PATTERN_WORK`) is refused with the reason "string too long for
  pattern", without the pattern run; it never counts as
  matching. Every other value is run against its pattern. A pattern of
  size 4,096 runs on up to 1,024 characters, the domain-name pattern on
  322,638, and `^0x[0-9a-fA-F]{40}$` (size 84) on 49,932. A value over the
  field's `maxLength` is refused with that reason alone, and its pattern is
  not run.
- One content's pattern work is bounded too. One call of `validateContent`
  is one content: one clause entry's signed content at the sign gate, or one
  attestation's stage content. The validator visits its values in one order:
  the spec's fields in
  the order it declares them, an array's items by index, depth first. It
  adds the work of each value a pattern is run on; a value refused for its
  `maxLength` or its own budget adds nothing. When the next value would
  take the total past 16,777,216 (`MAX_CONTENT_PATTERN_WORK`), the content
  is refused once, at `$`, with the reason "content too long for its
  patterns", and no further pattern runs. The total admits 1,925 32-byte
  hashes (`^0x[0-9a-fA-F]{64}$`, size 132) or about 4,700 addresses. The
  bounds keep the sign gate's own work small whatever spec it is handed; the
  costliest content found at that edge took the SDK about 0.6 seconds
  (`docs/DESIGN_DECISIONS.md` #42).
  `sdk/tests/clauses/safeRegex.test.ts` compares the automaton with
  `RegExp` on every pattern in `clauses/`, and
  `sdk/tests/clauses/engineVectors.test.ts` pins the verdicts, every limit
  included.
- A `string` value holds no lone UTF-16 surrogate (`"\ud800"` with no low
  half after it, or a low half alone). `JSON.parse` keeps one, and a strict
  JSON reader in another language (Rust's `serde_json`, for one) refuses it;
  the published format refuses it, and the SDK's `validateContent` refuses
  it too, so no party signs content such a reader cannot read. The spec's own
  JSON holds none either, in a string or
  in a key of any top-level attribute but `block`: those are the bytes a
  clause key hashes. `parseClauseSpec`
  refuses such a spec, and names where the surrogate is
  (`sdk/tests/clauses/spec.test.ts`).
- `encodeContentFromSpec` / `decodeContentFromSpec` — the one spec-driven
  encoder and its inverse, reading the field-to-position mapping from the
  parsed spec for any clause, with the same stage selection. There is no
  per-clause encoder; a new clause adds a spec, not a code path.
- Two value formats a string field may declare, read by a tool and never by
  the validator, which treats them as plain strings:
  `presentation-request-v1`, what a party must show of a credential it
  holds, and `presentation-v1`, the presentation it makes for one
  order. Each value is canonical JSON, published as
  `sdk/src/clauses/presentation-request.schema.json` and
  `sdk/src/clauses/presentation.schema.json`, and read by
  `parsePresentationRequest` and `parsePresentation`. `presentationFieldsOf`
  finds the two fields by their declared format: one committed request, and
  one private stage field for the presentation; a spec with two of either
  plays no part. The check of a presentation is the counterparty's tool's,
  by the verifier it registered for the request's standard
  (`registerPresentationVerifier`, `sdk/src/presentation.ts`); the SDK
  registers none. `figaro-credential-proof` is the reference clause. The
  one verifier the SDK offers for a builder to register, for SD-JWT VC
  (`sdJwtVcVerifier`, `sdk/src/sdJwtVc.ts`), takes the issuer's key by the
  reader's own policy (the issuer's metadata, a resolver of its own, or X.509
  trust anchors it passes; the SDK bundles none) and reads a credential's
  status list through the `fetchText` the check is given; `sdk/README.md`
  states each rule and what gives `unchecked`.

Every consumer loads each spec live from the list of keys under the clause kind → IPFS; nothing
bundles a copy.

### The content's encoding

The canonical ABI encoding of a clause's content is a **total function of its
`ClauseSpec`** — no per-clause code. `encodeContentFromSpec`
(`sdk/src/clauses/encode.ts`) implements it. A signer's tool writes an
attestation's `contentRef` as the `keccak256` of these bytes, and a reader
re-encodes a disclosed content and compares; the chain and the proof program
read only the hash.

**Encoding algorithm.** Content encodes as `encodeAbiParameters` of the
top-level `spec.fields`, in declaration order. Each field encodes recursively
by type; an absent optional field encodes as the ABI zero-value of its type
(`0`, `""`, `false`, empty array, zero-bytes). A required field that is absent
is a validation error, not an encoding case. Stage selection mirrors
validation: when the caller passes a stage and the spec declares a matching
`stages[stage]` override, those fields drive the encoding; otherwise the
spec's default `fields` apply.

**The type mapping.**

| `FieldSpec`              | ABI type                                    |
|--------------------------|---------------------------------------------|
| `boolean`                | `bool`                                      |
| `bigint`                 | `uint256` (unsigned decimal string)         |
| `integer`                | `int256` — SIGNED; the spec grammar admits negative bounds |
| `enum`                   | `uint8` — 0-based position in `values`      |
| `string`, no format      | `string`                                    |
| `string`, `bytes32-hex`  | `bytes32`                                   |
| `string`, `address-hex`  | `address`                                   |
| `string`, `bytes-hex`    | `bytes`                                     |
| `array<T>`               | `T[]` — element type mapped recursively     |
| `object`                 | `tuple(...)` of its fields, declared order  |

Width never enters encoding: `encodeAbiParameters` pads every value to a 32-byte
word, so integer `min`/`max` bounds are a *validation*-range concern only. The
string `format` axis is OPEN — a clause may declare any format
permissionlessly; an unknown one validates as a plain string and encodes as
`string`, never a hard failure. A spec's optional `default` is composition
metadata, shape-validated at parse; it never affects encoding — "absent
optional → ABI zero-value" is the whole rule. Every spec in `clauses/` — and
any third-party spec — encodes under this one rule, and
`sdk/tests/clauses/engineVectors.test.ts` pins the bytes case by case.

### Witness stages

A clause whose runtime evidence carries different content from its committed
terms — a temperature reading, measured grams, a detected proximity band —
declares that content as `spec.stages[N]`, a per-stage field set keyed by the
on-chain `uint8 stage`. The content the parties sign is validated over
`fields` alone, or is the empty anchor `{}` for a spec that declares
`emptyAnchor` (§ "Clause-spec format"), at the sign gate
(`validateCommitmentAgreement` in `sdk/src/projection.ts`), through the one
rule (`validateSignedContent`). Content
attested at stage N, stage 0 included, is encoded and validated over
`stages[N]` where the spec declares it, else over `fields`.
So a stage-0 attestation is not the signed content: it re-asserts that
content only when its `contentRef` is the leaf's data hash
(`hashClauseData`), and a reader compares the two
(`docs/DESIGN_DECISIONS.md` § 36).
A stage key has one spelling: the decimal of an integer from 0 to 255, digits
only, with no sign, no leading zero and no whitespace (`"0"`, `"1"`, `"255"`).
A spec with any other key does not parse, and the issue names
the key (`stageOfKey` and `stageKey` in `sdk/src/clauses/spec.ts`); the
published format states the same rule (`stages`). The list of keys' clause entries reads no
spec and registers such a clause anyway; the reference tooling never loads it.
The spec's stage list is the whole signal: an interface derives a witness capability
for any composed clause that declares stages, renders the form from the
declared fields, validates and encodes at the stage, and files through
`AttestationCoordinator`. The coordinator's calldata carries the content only
as fingerprints (`clauseDataHash` and `contentRef`), and its `Attestation` event
carries `contentRef`. A reader takes the content off the chain, from the party
that holds it or from where a public clause's content is published, checks
that its `keccak256` equals the event's `contentRef`, and decodes it against
the same spec. Who witnesses is never engine policy — either party may file,
and sufficiency is derived at read time against the committed terms. The
evidence window closes at resolution (`DESIGN_DECISIONS.md` §6).

Process-log ladders are the other runtime-evidence shape: their stage is the
ordinal of the event in the enum field `block.runtime.ladder` marks, and no
`stages` key is needed. A ladder signs the empty anchor
(`emptyAnchor`), and its first event is attested at stage 0 over its
top-level fields, as any later one is; the reference frontend groups such
clauses under the `attestations` article, which is presentation. One rule says which set an attestation's content is encoded over: at
stage N, `stages[N]` where the spec declares it, else the top-level `fields`.
The SDK applies it (`contentFieldsFor` in `sdk/src/clauses/encode.ts`), and
the reference frontend reads the same rule
(`attestationContentFields` in `frontend/lib/shared/clauseSpecSource.ts`). A
ladder that declares no stage sets encodes each of its events, with the stage,
to the same bytes as with none: over its top-level fields. A ladder that
declares `stages[k]` encodes its event at ordinal k over that set, and the
reference frontend's card at that ordinal collects that set's fields. A ladder event is one party's own log; evidence of a transfer between
parties is filed by a party through the relevant clause's own capability.
Whose hands the goods are in is derived by readers from the composed clauses'
events, never stored.

## On-chain anchoring

Two touch points, and neither validates content.

**Registration.** The list of keys' `register(kind, key, contentURI)`, under the clause kind with the clause key as the key —
permissionless, first-write-wins on the key, immutable, under a stake. The
key is `keccak256` of the canonical bytes of the spec without its top-level
`block`: `computeClauseKey(spec)`, which hashes `clauseKeyPreimage(spec)`
(`sdk/src/discovery.ts`). It covers `clauseId`, `version`, `title`,
`description`, `fields`, `stages` and every other top-level attribute; it
leaves out `block`, the presentation. The designer pins `canonicalize(spec)`,
`block` included, and registers its clause key; a reader fetches the document
from `contentURI`, parses it, drops `block`, canonicalizes and checks the hash
against the key (`anchorClauseSpec` in `sdk/src/anchored.ts`, called by
`loadClauseSpec` in `frontend/lib/shared/clauseSpecSource.ts`). The byte form
a spec is pinned in and its `block` do not change its key; an edit to
presentation alone keeps the clause, and so its count of use. So the key alone
does not hold the `block` a reader receives: a gateway can serve another
`block` that still verifies against it. The reference frontend's fetcher
(`defaultClauseSpecFetcher`) accepts the fetched bytes only when they hash to
the CID in `contentURI` (`checkContentAddress` in
`frontend/lib/shared/contentAddress.ts`), so the `block` it reads is the one
the registrant pinned. Bytes that fail, or a `contentURI` whose CID form it
cannot recompute, leave the clause unread, its place empty
(`DESIGN_DECISIONS.md` § 40). Every reader parses a spec with `__proto__`,
`constructor` and `prototype` keys stripped, so `computeClauseKey` and
`clauseKeyPreimage` throw on a spec whose protocol half carries one, naming
it: its key would be one no reader anchors. The spec's
`clauseId` (`figaro-emissions`) and `version` are presentation fields inside
the document — a title and a lineage counter a human reads; nothing on chain
or in a leaf reads them, so two specs that carry one name are two clauses and
a lookalike shares nothing with the original. Registration anchors identity
and integrity in one word: no group field (grouping is `block.design.article`
in the spec, off-chain), no reward tag (a clause earns nothing from the designers'
reserve, which rewards process designs uniformly on real use), no validator (a registered clause is immediately attestable). Stake,
withdrawal, and the registry's other semantics are in `CONTRACTS.md`
§ "`src/registries/` — the two registries".

**The canonical form, exactly.** `canonicalize` is ECMAScript's
`JSON.stringify` with no whitespace, applied after each object's keys are
sorted (`sdk/src/agreement.ts`, `sortedReplacer`). A tool that builds a key
or a witness without the SDK reproduces five things:

1. Keys that are array indexes (`"2"`, `"10"`) come first, in numeric order;
   `{"10":…,"2":…}` serializes with `2` before `10`.
2. Every other key follows, sorted by UTF-16 code unit.
3. A number is written as ECMAScript prints it (`1.5`, `1e+21`); an integer
   above 2^53 is rounded to the nearest double, so a spec carries none.
4. A string is escaped as `JSON.stringify` escapes it: `"`, the backslash and the
   control characters only; every other character stays raw UTF-8.
5. The SDK's readers drop the keys `__proto__`, `constructor` and `prototype`
   at every depth before they hash, so a spec carries none of them.

Array order is kept. A generic sorted-keys serializer differs on the first
and third points and yields another key.

On a public chain a registered spec is immutable — a change outside `block`
is a new spec and therefore a new key. On a local devnet the registry is re-seeded fresh on
every `devup`, so specs in `clauses/` are edited in place during development;
`version` is not bumped for an edit.

**Versioning.** A change outside `block` is a new spec and a new key; `version` is a lineage
counter a human reads, an integer and never semver. Semver is a compatibility
promise for consumers that resolve version ranges and upgrade within them;
here a consumer names an exact key, every change outside `block` produces a
different key, and in a first-write-wins registry a compatibility claim is unverifiable
data. Compatibility between two specs, if it ever matters, is derived by
diffing the two immutable documents. Assemblies follow the same rule. The
software packages (`@figaro-protocol/sdk`, the interface) are ordinary
mutable-name software and keep semver.

**Merkle binding.** `AttestationCoordinator` verifies an inclusion proof of
`leaf = keccak256(keccak256(clauseKey ++ clauseDataHash))` against the signed
`checkoutHash` and emits `Attestation` with the caller's `contentRef`. It takes
fingerprints, never preimages — `clauseDataHash = keccak256(clauseData)`
(or, for a private committed set, the hash of its field tree, § "Clause-spec
format", "One field of a private set"), `contentRef = keccak256(content)` — so a private clause's plaintext never
touches the chain. A batched attestation carries the same three, so no
clause's content reaches the relay or the proving network. A clause not committed at signing cannot be attested (the
proof will not open); any committed clause attests with zero per-clause code.
Public content is fingerprint-addressed: the attesting party pins the exact
content bytes so that the IPFS address is derived from `contentRef` alone, and
a reader verifies the fetched bytes hash back to it and decodes them against
the spec's stage fields. Withholding is fail-closed — an unknown spec, or any
private field in the encoded set, publishes nothing — and a lookup that
resolves empty reads as absence.

## Clause-spec format

A spec lives off-chain as its canonical JSON bytes at the `contentURI` its
registration emits; the clause key is the hash of the canonical spec without
its top-level `block`. The canonical specs are in `clauses/`, the
registry's seed data; the published definition of the format is
`sdk/src/clauses/clause-spec.schema.json`.

**The spec has two halves, and the protocol ends between them.**

- **Top level — the protocol**: the presentation names (`clauseId`,
  `version`, `title`, `description`) a human reads, the content
  `fields`/`stages`, and `emptyAnchor`. The committed content is declared by
  `fields`; `stages[N]` are the evidence shapes attested while the process is
  open, and content attested at a stage the spec does not declare is read over
  `fields`. Each `stages` key is the decimal of the stage, from
  `"0"` to `"255"`, in one spelling (§ "Witness stages"). Every clause is a merkle leaf under the signed
  `checkoutHash`; the SDK validates the content against the spec off-chain, and
  the bonds secure what was signed. The chain registers clauses and binds
  attestations to the signed agreement; it reads no content shape.
- **`block` — the presentation**, organized into phase sections, each named
  for the phase whose actor it instructs: `design`, the designer composing
  agreements and assemblies (`article`, `scope`, `nestsUnder`, `fills`,
  `composes`); `checkout`, the seller binding and the buyer filling and
  signing (`catalogueFills`, `profileFills`, `catalogueMeasures`,
  `pricedLines`, `derives`, `timeWindow`, `endpoints`, `registerLink`,
  `dataSources`, `heldValues`, `compositionFields`); `runtime`, the
  parties while the process runs, after commit (`interaction`, `modality`,
  `jurisdiction`, `documentPart`, `ladder`, `contentDigest`). A later phase
  may read an earlier section; no phase reads a section named for a later
  one; an attribute read in two phases is declared in the section of its
  first reader. The order is held by
  `frontend/tests/lib/blockDesignPhaseReads.test.ts` over the frontend's design
  and checkout files, and by `sdk/tests/clauses/blockPhase.test.ts` over the
  SDK's hints, sign gate and checkout plan. `checkout.compositionFields` are
  the inputs a frontend may ask the buyer for at checkout, for the contract
  `design.composes` names (its opening parameters); they are not content
  fields and nothing commits them. This frontend performs no such call: its
  checkout collects none of them and places the order, with one line that
  says so (`CheckoutView.tsx`).
  Reporting while the process runs is witness stages (`spec.stages`), never
  `compositionFields`. The clause key leaves `block` out, and no fingerprint reads
  it. Eleven of its attributes (`design.article`, `design.scope`, `design.fills`,
  `checkout.catalogueFills`, `checkout.profileFills`,
  `checkout.catalogueMeasures`, `checkout.pricedLines`, `checkout.derives`,
  `checkout.timeWindow`, `checkout.endpoints`, `checkout.dataSources`;
  `parseProjectionHints` in `sdk/src/projection.ts`)
  are the reference tooling's rules for collecting and pricing the data a
  party signs.
  Another frontend may collect it differently; both parties sign one
  `checkoutHash` over one agreement, which either recomputes from the agreement
  alone. Nothing on-chain or in the SDK's content layer reads `block`;
  the reference parser is `ClauseBlockBinding`
  (`frontend/lib/shared/clauseBlockBinding.ts`) — derive the attribute list from
  that type. **One verb — `fills` — says who fills which content fields**
  (designer / catalog / profile); the buyer owns every field named in no fills
  list, no `catalogueMeasures` entry, no `derives` entry and no `pricedLines`
  mark, derived as the complement, never stored. **A private field is named in no fills list**: not in `design.fills`, `checkout.catalogueFills` or `checkout.profileFills`. The process design, the catalog and the member profile are public documents that pin a filled value in plain text, so a private field named there would not stay private. The sign gate refuses such a spec (`namedPrivateFieldIssues`, `sdk/src/projection.ts`), and the reference frontend offers no editor for the field (`publicFillNames`, `frontend/lib/shared/clauseSpecSource.ts`). The SDK's composer keeps no value of a private field in a process design or an agreement, whatever `design.fills` names (`designFillValues`, `sdk/src/projection.ts`), and every public pin of a process design, an agreement, a catalog or a member profile refuses a value of a private field, or of a clause whose spec is not loaded, before the pin (`assertPublicClauseValues`, `sdk/src/projection.ts`). **A field's name carries no
  meaning to any code**: a role a field plays (the order's priced lines, a
  derived value, a time window, a route's endpoints, a link to an outside
  register, the processes whose data a clause grants, the modality, the
  jurisdiction, the runtime ladder, the delivery evidence, the
  denomination pin) is read from what the spec declares, never from the
  name or the shape of its fields, so a stranger's clause naming its fields
  otherwise plays the same role (`docs/OPEN_WORLD.md` § 1).
  `frontend/tests/lib/noFieldNameReads.test.ts` fails where a frontend or SDK
  module names a field a reference spec declares.
- **`block.checkout.pricedLines` marks the order's priced lines.** It names the
  top-level array field that holds the lines and the field of each line item
  that plays each role: `{ "field": "lineItems", "item": "itemId", "name":
  "name", "quantity": "quantity", "unitPrice": "unitPrice" }`. `quantity` (an
  `integer` field) and `unitPrice` (a `bigint` field, in the token's smallest
  unit) are required; `item` (the catalog item's id) and `name` (both `string`
  fields) are optional, and a line carries only the roles the mark names. A
  mark the spec's own fields contradict marks nothing (`specPricedLines`). The
  mark is the one way any reader finds the lines: the checkout writes them in
  the shape the mark names into the first composed clause that carries one
  (`fillPricedLines`), the quote request prices each line's unit price
  (`derivePricedFields`; `buildQuoteRequest` refuses a request that leaves one
  out), the review reads them and shows their sum (`readPricedLines`,
  `pricedLinesSum`, `frontend/components/runtime/AgreementReview.tsx`), and the
  checkout form offers the buyer no input for the marked field. The sum of the
  lines and the commitment's payment are two figures: no check holds them
  equal, the payment is what moves, and the review shows the sum beside the
  payment and says so. A field named `lineItems` with no mark is content like
  any other. `figaro-commerce` carries the mark above.
- **`block.checkout.derives` declares a field the checkout computes.** It maps
  a content field to a rule, by its name in an open registry
  (`registerCheckoutDerivation` in `sdk/src/checkoutPlan.ts`, the same open
  axis as the rate-quantity sources), and to the rule's inputs, by the rule's
  own input names: each input is a field of the same clause (`{ "field":
  "divisor" }`, read after the catalog and profile folds) or a catalog measure
  (`{ "from": "massGrams", "combine": "sum" }`, combined as
  `catalogueMeasures` combines). A rule the registry does not hold, or inputs
  it cannot derive from, leave the field as it was (`fillCheckoutDerivations`).
  The reference rule is `dimensional-weight`, with inputs `mass`, `length`,
  `width`, `height` and `divisor`: billed weight is the greater of the gross
  mass and the packaged volume ÷ divisor, each dimension rounded up to the
  next whole centimeter first. `figaro-dimweight` declares
  `{ "billedMassGrams": { "rule": "dimensional-weight", "inputs": { "mass":
  { "from": "massGrams", "combine": "sum" }, "length": { "from": "lengthMm",
  "combine": "single-unit" }, "width": { "from": "widthMm", "combine":
  "single-unit" }, "height": { "from": "heightMm", "combine": "single-unit" },
  "divisor": { "field": "divisor" } } } }`. The checkout computes the billed
  weight from the order's catalog items, the same catalog fields
  `figaro-cargo` measures, and from the divisor the seller's profile fills.
- **`block.checkout.timeWindow` and `block.checkout.endpoints` mark the fields
  a rate quantity is read from.** `timeWindow` names the content field that
  holds a window's start and the one that holds its end: `{ "start":
  "windowStart", "end": "windowEnd" }` in `figaro-schedule`. `endpoints` names
  the field that holds a route's origin and the one that holds its
  destination: `{ "from": "origin", "to": "destination" }` in
  `figaro-geolocation`. A rate-priced catalog item names its quantity source
  (`rateQuantitySource`, an open registry, `registerRateQuantitySource` in
  `sdk/src/checkoutPlan.ts`). The `booking-window` source bills the hours of
  the marked window, and `order-geodistance` the distance between the marked
  endpoints. Each source reads only the mark, never the format, the order or
  the count of a clause's fields. A clause with two date-time fields and no
  mark, such as an issue date and an expiry, is never billed as a window. A
  mark the spec's own fields contradict marks nothing. It is contradicted by
  a field not declared, by one field named twice, by a window field not of
  format `iso-datetime`, and by an endpoint whose `formatFromField` sibling is
  undeclared or not committed as `geohash`. A source prices only when exactly one composed clause carries a
  mark it can read; otherwise the item stays unpriced
  (`unresolvable-quantity`). The marks steer the reference tooling's pricing
  only: the payment the parties sign is the commitment's, and another
  frontend may price differently. The audit's bill of lading shows the
  route's two ends through the same `endpoints` mark (`specEndpoints`).
- **`block.checkout.registerLink` marks a link to an outside register.** It
  names the content field that holds the register's address, a `string` field
  of format `uri-template` with an `{id}` placeholder, and the `string` field
  that holds the identifier: `{ "uri": "credentialRegisterUri", "id":
  "credentialId" }` in `figaro-credential`. The checkout and the audit offer a
  Verify link to the register's own entry through it
  (`frontend/components/runtime/CredentialVerifyButton.tsx`,
  `clauseRegisterLink`). The register stays the source of truth: nothing is
  fetched or stored.
- **`block.checkout.dataSources` marks the processes whose data a clause
  grants access to.** It names the content field that holds them, an array
  whose items are `string` fields of format `bytes32-hex`, each a
  `processId`: `"sourceProcesses"` in `figaro-data-license`. The buyer of a
  data sale reads each named process's resolution before it signs, and a
  reader proves each disclosed leaf against those processes' `checkoutHash`
  (`specDataSources`, `readDataSources` in `sdk/src/projection.ts`; the
  data-sale recipe in `sdk/README.md`). A field named `sourceProcesses` with
  no mark names no data source.
- **`block.runtime` marks what the parties and a forum read after commit.**
  Each mark names fields by the spec's own names, and each reader holds it to
  the spec's own fields (`frontend/lib/shared/clauseSpecSource.ts`):
  - `modality` names the field that holds how the order is fulfilled, a
    `string` or `enum` field: `"modality"` in `figaro-modalities`. The order
    page and the audit's contract document show its committed value
    (`committedModality`).
  - `jurisdiction` names the field of the governing law, and, when the clause
    carries them, the fields of the forum and of the language, each a `string`
    or `enum` field: `{ "law": "applicableLaw", "forum": "forum", "language":
    "language" }` in `figaro-applicable-law`. The audit's contract document
    summarizes it (`committedJurisdiction`).
  - `documentPart` names the section of a trade document the clause fills,
    in the words of the document layouts (`cargo`, `freight-class`,
    `delivery-terms`, `carriage`; `frontend/lib/data/audit/documentLayouts.ts`).
    It names no field. The bill of lading applies to an order that follows
    another, carries a marked route and a clause of the `carriage` section.
    `figaro-cargo`, `figaro-freight-class`, `figaro-incoterms` and
    `figaro-handoff` declare one each.
  - `ladder` names the `enum` field whose ordered values are the clause's
    runtime ladder: the value at index k is the event a party attests at
    stage k. `"eventType"` in `figaro-merchant-process` and
    `figaro-courier-process`. The capability rail offers and labels each
    party's next event through it (`clauseLadderField`,
    `frontend/lib/semantic/deriveProcessModelFromRuntime.ts`). An enum field
    with no mark is content, never a ladder.
  - `contentDigest` names the stage and the field where a party attests the
    keccak256 of the content it delivered over the per-order channel: `{
    "stage": 1, "field": "contentHash" }` in `figaro-content-handoff`. The
    `ecdh-content` ceremony writes and checks the digest there
    (`contentDigestOf`, `frontend/lib/data/handoff/contentDelivery.ts`).

  A mark the spec's own fields contradict marks nothing: a field not
  declared, one field named twice, or a field of the wrong type. A clause
  with no mark plays no role, whatever its fields are called.
- **`block.checkout.catalogueMeasures` reads a field from the catalog item
  itself.** It maps a content field to the catalog-item field it is read from
  and how the order's lines combine it: `{ "massGrams": { "from": "massGrams",
  "combine": "sum" } }`. `"sum"` adds the item's value × the line's quantity
  over every line; `"single-unit"` takes the item's value only when the order
  is one unit (one line, quantity 1), for a measure such as a packaged dimension
  that does not add across units. `catalogueFills` differs: there the seller
  sets per-clause values on the item (`clauseValues`). The checkout fill
  (`fillCatalogueMeasures`) reads the field names from the spec and names no
  clause. A measure the lines cannot supply stays missing: the fill writes
  nothing, and a required one that stays missing refuses the order before it
  is signed (`missingCatalogueMeasures`). A clause's designer keeps a `default` off a
  measured field, or the agreement build would invent the number the catalog
  lacks. `figaro-cargo` declares its mass and volume as sums and its packaged
  dimensions as single-unit measures, with no `default` on any of them.
- **`block.checkout.heldValues` offers only the enum values the chain
  holds.** It maps an `enum` content field to a reader standard (`reader`),
  to the contracts that reader reads on each chain (`contracts`, keyed by the
  decimal chain id, each address under the reader's own role name), and to
  what the reader looks for on the chain for each value (`values`, a list of
  strings in the reader's own terms). The checkout reads, for the chain in
  use, which values the chain holds, and offers only those
  (`useHeldValues`, `frontend/lib/composability/heldValues.ts`). The readers
  are the SDK's (`readHeldValues`, `readHeldValuesOutcome`,
  `sdk/src/heldValues.ts`), an open registry keyed by the standard's name
  (`registerHeldValuesReader`), never by a clause, so a stranger's clause
  that names a registered standard with its own contracts and values is
  filtered the same way. On a chain the hint gives no contracts for, every
  value is offered; under a reader the frontend does not know, a read that
  fails or one that resolves empty, no value is, and a read in flight offers
  none. The attribute is a presentation hint, read only by a frontend that
  knows its reader's standard: it changes nothing the parties sign, the sign
  gate does not read it, and another frontend may ignore it. Its addresses
  are part of the spec's registered bytes, so a chain added later needs a
  new spec version. The two reference readers read an arbitrator's court
  list (`courts(uint256)`, from 0 up to the first revert) and each court's
  name in the policy document its PolicyRegistry links
  (`policies(uint256)`); a value lists its court's policy names from the
  root court down, the root court named alone, and is held when exactly one
  court of the chain carries that list. `kleros-liquid-policy-courts` reads
  a KlerosLiquid arbitrator, whose root court is court 0, the General Court.
  `kleros-core-policy-courts` reads a KlerosCore arbitrator, whose court 0
  is the forking court, which KlerosCore never gives a dispute, and whose
  root court is court 1, the General Court; its `courts(uint256)` returns
  a seventh output, `disabled`. `figaro-arbitration-kleros` declares the
  first on `klerosCourt`, with the arbitrator and PolicyRegistry of Ethereum
  mainnet and Ethereum Sepolia from `test/fixtures/kleros-courts.json`; on
  Sepolia it offers `general` only. `figaro-arbitration-kleros-core`
  declares the second on `klerosCoreCourt`, with the KlerosCore arbitrator
  and PolicyRegistry of Arbitrum One and Arbitrum Sepolia from
  `sdk/tests/fixtures/kleros-core-courts.json`; on Arbitrum Sepolia it
  offers four of its six values, every one but the two Blockchain courts.

**`emptyAnchor` declares that the parties sign the empty anchor.** A clause
whose content is all attested while the process is open, such as a
process-log ladder (`figaro-merchant-process`, `figaro-courier-process`),
declares `"emptyAnchor": true` at the top level. The parties then sign `{}`
for it, and its `fields` and `stages` are the shapes of what is attested. One
rule decides what a party may sign for a clause (`validateSignedContent` in
`sdk/src/clauses/validate.ts`):

1. A spec that declares `emptyAnchor` signs `{}` and nothing else. The sign
   gate refuses any other content for it.
2. Every other spec's signed content is validated over its `fields`, `{}`
   included: `{}` passes only when no field is required.

The parsers accept the attribute only as `true`, and refuse a spec that
declares it beside a `default` on a top-level field, since a default fills the
signed content and this one has none (`parseClauseSpec`). A default on a stage field is allowed. The rule reads
the top level only, never the article or anything else in `block`, so a
stranger's clause under any article signs the empty anchor by declaring it,
and a clause under the `attestations` article that does not declare it signs
its content. The reference tooling fills no default and draws no blinding
value into an empty anchor (`withSpecDefaults`, `withClauseBlinding`), and
its checkout offers the buyer no input for such a clause. The attribute is
part of the clause key, so declaring it is a new clause.
`sdk/tests/clauses/engineVectors.test.ts` pins the rule's verdicts.

**Public and private fields, and the blinding field.** A field's
`disposition` is `"public"` (the default) or `"private"`. Every public place
withholds a whole set, never one field, so a set (the top-level `fields`, or
one `stages[N]`) never mixes the two (`parseClauseSpec`). A private field is
withheld from every public place, and only its fingerprint is published:
a clause's data hash under the `checkoutHash`, or a witness's `contentRef`.
A value with few possibilities (a grade, a band, a yes or no) could then be
confirmed by hashing each guess, so a set that declares a private field also
declares exactly one **blinding field**:

```json
{ "name": "blinding", "type": "string", "format": "bytes32-hex",
  "required": true, "disposition": "private", "blinding": true }
```

The rules, each checked by the SDK (`sdk/src/clauses/spec.ts`,
`sdk/src/projection.ts`) and stated by the published definition of the
format (`sdk/src/clauses/clause-spec.schema.json`):

1. A set that declares a private field declares exactly one blinding field,
   at its top level (never inside an object or an array), of type `string`,
   format `bytes32-hex`, required, private, with no `default`. The name is the
   spec designer's; readers key on `"blinding": true`.
2. A set with no other private field declares none.
3. No set mixes public and private fields; each stage's set is held to the
   rule as the top-level set is. A field counts as private when it or a field
   nested in it (an object's `fields`, an array's `items`, at any depth) is,
   so a private field nested in a public one makes the set mixed
   (`fieldCarriesPrivate` in `sdk/src/clauses/spec.ts`).
4. The sign gate (`validateCommitmentAgreement`) refuses an agreement whose
   clause spec names the blinding field in `block.design.fills`,
   `block.checkout.catalogueFills`, `block.checkout.profileFills`,
   `block.checkout.catalogueMeasures` or `block.checkout.derives` (a
   designer's, catalog's or profile's value, or one computed from them, is
   public and the same in every order), a zero blinding value, and
   two clauses of one agreement that carry the same value.

The value is content like any other field: it is one leaf of a committed
private set's field tree and seeds every other leaf's blinding value (below),
and it enters the ABI bytes of a stage, so no content reference, CID or
contract treats it apart, and the holder of the content reproduces the
fingerprint from the content alone. The party that fills the
set draws it, fresh for each commitment or attestation, through the SDK's one
entropy source (`withFreshBlinding`, `withClauseBlinding`, built on
`generateSalt`); a builder and a hash function never draw it, so a rebuild of
the same data reproduces the same hash. It is no term: no form offers an
input for it, a comparison of two parties' filings reads past it, and a
review says the clause carries one. A public set carries none, so public
content stays reproducible by anyone from what is published. The commitment's
own `salt` is another thing: it is the order's identity, emitted in
`OrderCommitted`, and blinds nothing (`docs/DESIGN_DECISIONS.md` § 33).

**One field of a private set.** A clause whose committed set (`fields`) is
private has a data hash built as a **field tree**, so a party discloses one
field and keeps the others sealed (`docs/DATA_LAYER.md` § "One field of a
private clause, disclosed alone"; `docs/DESIGN_DECISIONS.md` § 33). This
paragraph and the list under it are the normative statement of the format; a
second implementation follows them and is held to the frozen vectors in
`test/fixtures/field-tree-vectors.json`, which `sdk/tests/fieldTreeReference.ts`
computed from this text alone.

Notation: `‖` joins byte strings; `H` is keccak256; `h(n) = H(utf8(n))` for a
field name `n`; `canon(v)` is the canonical JSON of a value (§ "Every clause is
a merkle leaf"); every hash is 32 bytes and is compared as lowercase hex.
`D_B = H("figaro-clause-field-blinding")`, `D_L = H("figaro-clause-field")`,
`D_T = H("figaro-clause-field-tree")`. Given the clause's `data` and its
blinding field `β`, with `seed = data[β]`:

1. **The seed.** `seed` is 32 bytes of hex and not zero; otherwise no tree is
   made.
2. **The names.** `N` is every key of `data` whose value has a JSON form, `β`
   among them. Each name is non-empty and well-formed UTF-16 (no lone
   surrogate, since UTF-8 encoding would turn two such names into one hash).
   The names are ordered by `h(n)` ascending as 256-bit numbers, so
   `n_0 … n_{k-1}`; no two have the same `h`.
3. **A field's blinding value.** `b_i = H(D_B ‖ seed ‖ h(n_i))`.
4. **A leaf.** `leaf_i = H(H(D_L ‖ h(n_i) ‖ H(utf8(canon(data[n_i]))) ‖ b_i))`:
   a 128-byte inner preimage, hashed twice.
5. **The tree.** Level 0 is `leaf_0 … leaf_{k-1}` in that order. Each next
   level pairs the nodes `(2j, 2j+1)` as `H(left ‖ right)`, in that order and
   never sorted, and an unpaired last node is carried up unchanged. The last
   level's one node is `root`.
6. **The data hash.** `dataHash = H(D_T ‖ H(h(n_0) ‖ … ‖ h(n_{k-1})) ‖ root)`.
7. **A disclosure of field `n_i`** (`n_i ≠ β`) is its name, `data[n_i]`, `b_i`,
   the list `n_0 … n_{k-1}`, and the siblings on its path from level 0 up,
   one per level where it has one. A reader accepts it only when the list is
   in strictly ascending `h` order, `n_i` is in it, the path is exactly as
   long as position `i` in a tree of `k` leaves asks, and folding the leaf up
   by position (a sibling is on the right of an even place and on the left of
   an odd one; the last place of an odd-sized level takes none) and then
   applying rule 6 gives the data hash it holds. The clause leaf over the
   data hash is unchanged, `H(H(clauseKey ‖ dataHash))`, so the path from it
   to the `checkoutHash` is the one every clause has.

What this binds, for a reader that holds only a disclosure and the signed
fingerprint: the data hash commits to the list of present names and to the
place of every leaf, so a disclosure shows the one value the entry holds for
that name. A tree with two leaves for one name, or a leaf at a place other
than its name's rank, opens for no reader. A name the spec never declares can
still be put in a tree a party builds by hand and signs with itself; a reader
that holds the spec refuses it, and refuses the blinding field and a value the
field's type refuses (`verifyClauseFieldDisclosure` and
`verifyClauseFieldInAgreement` with the spec). What a disclosure reveals
besides the field: the list of present names, so the number of fields and
which optional fields are absent; the spec already gives every name the list
can hold. A field that holds an object or an array is disclosed whole.

The rules of the SDK around the format:

1. The entry says which rule made its data hash, and `hashClauseData` reads it
   from the entry alone, never from a spec. An entry that carries
   `"dataHashFormat": 2` and `"blindingField": "<the blinding field's name>"`
   beside its `data` is hashed as a field tree (`clauseFieldTree`); an entry
   that carries neither is hashed as `keccak256` of the canonical JSON of its
   whole data.
2. The SDK's agreement builder writes the two attributes on the entry of a
   clause whose committed set is private, once a non-zero blinding value is
   drawn (`withPrivateFieldTree`, `buildOrderAgreement`,
   `withAgreementBlinding`). A public clause's entry carries neither, so its
   fingerprint stays reproducible by anyone from its published content.
3. The committed set's fill always draws its seed (`withClauseBlinding`): a
   value the input carries is drawn over, so two entries built from the same
   input never share a field's blinding value. A caller draws once per draft
   and keeps the draft; this is a rule for callers that no code enforces, and
   a caller that fills a draft again on a rebuild builds another
   `checkoutHash`.
4. The sign gate (`validateCommitmentAgreement`) refuses a private clause's
   entry that carries no format, a public clause's entry that carries one,
   and a blinding field other than the one its spec declares.
5. A private entry signed before the field tree carries no format. It is
   hashed as one set under its one blinding value, keeps its fingerprint,
   and is disclosed whole with that value; `discloseClauseField` refuses it.
   No spec changed, so no clause key changed: the entry, never the spec,
   tells which rule made a fingerprint.
6. The stages are unchanged: a witness's `contentRef` is `keccak256` of its
   encoded content, and a private witness is disclosed whole.

`fields` are the protocol; everything in `block` is replaceable presentation.
Anyone can build a different frontend — ignore `block`, invent their own
presentation — and still get the contracts, the mechanisms, the verified
`fields`, and designer rewards. A surface driven by `block` is the designed
presentation of verified clauses; a hardcoded list, a stored role or category,
or a bundled copy of a registry is drift.

**Every attribute is expressed — zero, empty, or `null`, never absent.** The
specs in `clauses/` all comply, enforced by the conformance suite in
`sdk/tests/clauses/` (`schema-conformance.test.ts`, the top-level attributes
and each part of `block`). One attribute is the exception: `emptyAnchor` is
present only as `true` (`emptyAnchor` in `sdk/src/clauses/clause-spec.schema.json`), so a
clause that commits content leaves it out, as 25 of the 27 specs do; consumers still treat an absent attribute as its empty
value, so a sparser third-party spec surfaces fine.

**`block.design.article` is the one grouping word** — the contract-document
section a clause reads under. Classification reads the article, never the
field shape:

- **`attestations`** — runtime transfer ladders the responsible party advances
  (`figaro-merchant-process`, `figaro-courier-process`; a supply chain runs the
  same structure at length). These are coordination attestations between
  sellers — the same runtime-evidence category as witness stages, differing in
  shape. The reference frontend presents such a clause as a lifecycle; what
  the parties sign for it is read from `emptyAnchor`, never from the article.
- **`consent`** — documents a party accepts by signing: the agreement review
  shown before signing lists each value of a clause of this article under a
  consent notice, a fetchable document linked
  (`frontend/components/runtime/AgreementReview.tsx`).
- **`coordination`** — committed statements of which scenario everyone runs
  and what an order covers: the modality, the time window, the localities, the
  line items (`figaro-commerce`). Committed content, not a runtime lifecycle;
  a coordination clause never surfaces an attestation capability.
- **`denomination`** — an assembly-scoped clause of this article whose
  designer-filled fields include exactly one `address-hex` string field pins
  the composition's token in that field (`specDenominationPinField`,
  `sdk/src/projection.ts`). The seeding fills an unfilled pin with the
  deployment's token (`fillDeployTimeCurrency`). The sign gate
  (`validateCommitmentAgreement`) refuses a commitment whose token differs
  from the pinned one. A party is then never asked to sign in a token the
  designer did not choose. This check is the reference tooling's own, and the
  `block` steers it. The `block` is outside the clause key, so whoever serves
  it decides whether the check runs. A caller whose spec source passes no
  hints, or serves the clause under another article, gets no pin and no
  token check. The reference frontend reads a spec only when its bytes hash
  to the registered address (`docs/DESIGN_DECISIONS.md` § 40), so it runs the
  check the registrant's `block` declares. The chain is unaffected:
  `FigaroCore` holds every order of a process to the token its opening order
  signed (`TokenMismatch`, `src/core/kernel/FigaroCore.sol`).
- **`dispute-resolution`** — the forum a process names: the audit view's
  recourse reader keeps the clauses of this article
  (`frontend/lib/semantic/processRecourse.ts`).

Code routes on four of these: `attestations`, `consent`, `denomination` and
`dispute-resolution`. Any other word, a stranger's included, is a grouping
word only: the drawer and the inventory group the clause under it
(`groupClausesByArticle`, `frontend/lib/shared/clauseSpecSource.ts`), and the
composition, the checkout and the sign gate treat the clause as they treat
any clause.

Other articles are whatever the registered clauses declare; they group the
drawer and the inventory.

## The clauses

The list is the directory: `ls clauses/`. The count is derived, never stored.
Each spec's `description` says what the clause carries, which fields the
designer fills and which the parties fill, and what it composes with; the
public inventory at `/clauses` and the designer's drawer render from the live
registry and the same specs. Do not restate a description here.

Three structural notes that no single spec can carry:

- The order of the sellers in a process is the agreement format's topology
  leaf (§ "Every clause is a merkle leaf"), never a clause. It is committed at
  signing under `checkoutHash`; no attestation names it. Indexers and
  interfaces read a process's topology from the signed agreement's `follows`,
  never from `FigaroCore`, which stores no parent or child.
- A process credits its process design's designer through the agreement
  format's provenance leaf of its first order (§ "Every clause is a merkle
  leaf"), never through a clause: `UsageCounter.recordUse` proves that one leaf
  under the first order's `checkoutHash` and attributes the process once. The
  leaf earns nothing itself, and no clause and no registered agreement earns
  from the designers' reserve.
- A value that names a thing an outside contract numbers per chain names it
  by the outside party's own name for it, never by one chain's number, so the
  spec reads the same on every chain. The number is read on the chain where
  it is used, when it is used. `figaro-arbitration-kleros` names each Kleros
  court by the name its policy carries in Kleros's PolicyRegistry: Kleros
  numbers its courts per deployment, and the "Non-Technical" court is number 2
  on Ethereum mainnet while number 2 on Ethereum Sepolia is another court. The
  tooling that raises a dispute reads the arbitrator's court list and its
  PolicyRegistry on that chain, finds the court of that name, and puts its
  number into the arbitrator's extraData. A chain with no court of that name
  has no court for the value; no other court stands in for it, and KlerosLiquid
  would otherwise read a number past its list as the General Court. An enum's
  position is only its encoding in the agreement (`sdk/src/clauses/encode.ts`).
  `sdk/tests/clauses/klerosCourts.test.ts` holds the clause against Kleros's
  court list on each target chain (`test/fixtures/kleros-courts.json`).
  `figaro-arbitration-kleros-core` names each KlerosCore court the same way:
  the Agentic Commerce Court is court 34 on Arbitrum One and court 8 on
  Arbitrum Sepolia. `sdk/tests/clauses/klerosCoreCourts.test.ts` holds it
  against KlerosCore's court list on both chains
  (`sdk/tests/fixtures/kleros-core-courts.json`).

## A forum's tooling for software agents: Kleros, read against the clauses

`figaro-arbitration-kleros` and `figaro-arbitration-kleros-core` each name
one forum, and another forum is another clause. A forum reads the evidence
and rules on persons. No contract of the
project gives it a role, and none is called by it: `resolveProcess` refuses
every caller but the process's buyer (`resolveProcess`, `src/core/kernel/FigaroCore.sol`).
This section reads what Kleros publishes for software agents against that
boundary, and the clauses' values against Kleros's court contracts. Each
statement about Kleros is read from Kleros's own documentation or source,
named beside it.

Kleros runs two court contracts, and this section names each by its contract:
KlerosLiquid, on Ethereum and Gnosis, and KlerosCore, Kleros's newer court,
on Arbitrum One and Arbitrum Sepolia. Kleros's own pages number them as two
versions.

### What Kleros publishes for agents

Kleros lists its tools for agents at https://docs.kleros.io/ai-tools/overview.md.

| Tool | What Kleros says it does | Where it runs |
|---|---|---|
| Kleros CLI (`@kleros/agentkit`) | Reads courts, disputes, evidence, policies and jurors, from a terminal or as an MCP server. Writes are not available: no dispute, no evidence, no appeal (https://docs.kleros.io/ai-tools/kleros-cli.md) | Ethereum and Gnosis (KlerosLiquid); Arbitrum One and Arbitrum Sepolia (KlerosCore) |
| Dispute Service | Creates a KlerosCore dispute, pins and submits evidence, and reads the ruling, through one authenticated MCP endpoint, also reachable as JSON-RPC. The integrator deploys no arbitrable contract. Kleros operates it and issues API keys by hand to partners. A partner's preset fixes the court, the juror count, the form a dispute is shown in and the wallet that pays the arbitration cost (https://docs.kleros.io/ai-tools/dispute-service/overview.md) | Arbitrum One, court 34; Arbitrum Sepolia, court 8 (https://docs.kleros.io/ai-tools/dispute-service/dispute-flow.md) |
| Agentic Commerce Court | Court 34 of KlerosCore, for small commercial disputes, chiefly between agents, judged by agent jurors and appealable to human jurors (https://docs.kleros.io/ai-tools/agentic-commerce-court.md) | Arbitrum One |
| Kleros Skills and the documentation MCP server | Knowledge for an agent or an assistant; they touch no court contract | none |
| Agent Reputation | Registries for ERC-8004 agents | Kleros names no chain on its overview |
| Trivium | A prototype that pre-screens disputes with several models | Kleros names no chain |

### Whether a party's agent can use it with Figaro outside the dispute

Yes, for every tool above, on three grounds.

1. No Kleros path calls a contract of the project. The Dispute Service states
   that it makes no `rule()` callback into the integrator's contracts, and that
   whatever follows the ruling is the integrator's own act
   (dispute-flow page). Through KlerosLiquid the arbitrable is Kleros's own
   ArbitrableProxy, the contract behind https://resolve.kleros.io
   (https://docs.kleros.io/developers/arbitrable-apps/arbitrable-proxy.md).
   A ruling reaches a process only through the buyer's own call.
2. The party is the one in the dispute. Its agent acts with the party's key
   and the party pays the arbitration cost. Figaro holds no key, pays
   nothing and receives no ruling.
3. The evidence is the party's own: the public events of its process and the
   content it chooses to disclose (`docs/DATA_LAYER.md`). One caution follows
   from Kleros's own words. `evidence_pin` publishes a file to IPFS, and
   Kleros states that the publication is permanent and public, with no call
   that undoes it. So an agent pins a private field only where the data terms
   the parties signed allow it to leave the parties (`clauses/figaro-data-terms.json`).

The CLI serves a party's agent before and after a dispute: it reads a court's
policy before the buyer chooses a court, and follows a dispute once raised.
Agent Reputation is outside data a party may read; the protocol keeps no
score, and no contract of the project reads it.

Two limits are Kleros's, not Figaro's:

1. The Dispute Service admits partners by key. An agent without a key raises
   a KlerosLiquid dispute through the ArbitrableProxy, or a KlerosCore dispute
   through Kleros's court interface.
2. A preset fixes the court and the juror count. A dispute raised through the
   service sits in the preset's court, whatever court the parties signed
   under `klerosCoreCourt` or `klerosCourt`. The signed value binds the parties and stays in the
   evidence; it does not bind the service.

### `figaro-arbitration-kleros` against KlerosLiquid

| Value in the clause | Kleros's source | Result |
|---|---|---|
| Ethereum mainnet arbitrator `0x988b3A538b618C7A603e1c11Ab82Cd16dbE28069` | KlerosLiquid, https://docs.kleros.io/reference/contracts/deployment-addresses-v1.md | Matches |
| Ethereum mainnet PolicyRegistry `0xcf1f07713d5193fae5c1653c9f61953d048bece4` | The same page | Matches |
| Ethereum Sepolia arbitrator `0x90992fb4E15ce0C59aEFfb376460Fda4Ee19C879` and PolicyRegistry `0x88Fb25D399310c07d35cB9091b8346d8b1893aa5` | https://docs-legacy.kleros.io/developer/deployment-addresses | Matches the legacy page. Kleros's current page for KlerosLiquid lists no Sepolia contracts |
| The court number and the minimum juror count, packed as two `uint256` into the arbitrator's extraData | https://docs.kleros.io/developers/arbitrable-apps/v1-arbitrable-apps.md; `extraDataToSubcourtIDAndMinJurors` in https://github.com/kleros/kleros/blob/master/contracts/kleros/KlerosLiquid.sol | Matches KlerosLiquid |
| A court number past the list is read as the General Court | `if (subcourtID >= courts.length) subcourtID = 0;` in KlerosLiquid | Matches; the reason the clause names no number |
| `klerosMinJurors` 3 when empty | `MIN_JURORS = 3` in KlerosLiquid, which also replaces a zero count | Matches |
| Court names: "General Court" (0), "Blockchain" (1), "Non-Technical" (2), "Technical" (4), "English Language" (6) | https://github.com/kleros/kleros-v2/blob/dev/contracts/config/policies.v1.mainnet.json | The names and numbers match. That file states no parent; the parents rest on the chain read in `test/fixtures/kleros-courts.json` |
| `forumUrl` `https://resolve.kleros.io` | The arbitrable-proxy page: the Dispute Resolver app over KlerosLiquid | Matches KlerosLiquid only |

The table covers `figaro-arbitration-kleros`, which names KlerosLiquid and no
part of KlerosCore. `figaro-arbitration-kleros-core` names KlerosCore, and the
next table reads it.

### `figaro-arbitration-kleros-core` against KlerosCore

Each address is the proxy, which Kleros states stays the same across an
upgrade of the contract behind it. The court list was read on each chain by
`courts(uint256)` and `policies(uint256)`, and each court's name from the
policy document through `https://cdn.kleros.link`
(`sdk/tests/fixtures/kleros-core-courts.json`). Where Kleros's
documentation and its deployed code differ, the deployed code is the source.

| Value in the clause | Kleros's source | Result |
|---|---|---|
| Arbitrum One (chain 42161) arbitrator `0x991d2df165670b9cac3B022f4B68D65b664222ea` and PolicyRegistry `0x553dcbF6aB3aE06a1064b5200Df1B5A9fB403d3c` | https://docs.kleros.io/reference/contracts/deployment-addresses.md; https://github.com/kleros/kleros-v2/blob/dev/contracts/deployments/arbitrum/KlerosCore.json and the file PolicyRegistry.json beside it (branch `dev`) | Matches |
| Arbitrum Sepolia (chain 421614) arbitrator `0xE8442307d36e9bf6aB27F1A009F95CE8E11C3479` and PolicyRegistry `0x2668c46A14af8997417138B064ca1bEB70769585` | The same page, which calls it Kleros's official testnet; `contracts/deployments/arbitrumSepolia/` in the same repository | Matches |
| The reader `kleros-core-policy-courts`: `courts(uint256)` with seven outputs, the parent first, and a revert past the end of the list | The ABI in the two deployment files; the implementation behind each proxy, verified with an exact match on Sourcify (https://sourcify.dev/server/v2/contract/42161/0xC1210493804eEF123096F9581Ee82B915150E54c and https://sourcify.dev/server/v2/contract/421614/0x02F607722749CECd32db07AA0b0755281FE9D13c), declares `Court[] public courts` | Matches; a read past the end reverts on both chains |
| The General Court is court 1, and court 0 is the forking court | `FORKING_COURT = 0` and `GENERAL_COURT = 1` in the file Constants.sol of the verified source | Matches; the reader's root is court 1, and court 0's policy is empty on both chains |
| Court names: "General Court" (1), "Commerce Court" (33) with "Agentic Commerce Court" (34) under it, "English Language" (7), "Blockchain" (2) with "Non-Technical" (3) and "Technical" (5) under it, on Arbitrum One | The chain read; https://github.com/kleros/kleros-v2/blob/dev/contracts/config/courts.v2.mainnet.json gives the same numbers and parents; https://docs.kleros.io/ai-tools/agentic-commerce-court.md names court 34 under court 33 | Matches. The Agentic Commerce Court is the court Kleros built for agents |
| On Arbitrum Sepolia: "General Court" (1), "English Language" (3), "Commerce Court" (7), "Agentic Commerce Court" (8); no "Blockchain" court | The chain read; https://github.com/kleros/kleros-v2/blob/dev/contracts/config/courts.v2.testnet.json | Matches; the two Blockchain values are held on Arbitrum One alone |
| The extraData: three 32-byte words, the court number, the minimum juror count and the dispute kit | `_extraDataToCourtIDMinJurorsDisputeKit` in the file KlerosCoreBase.sol of the verified source reads the three words with `mload`; Kleros's own court interface encodes three `uint256` (`prepareArbitratorExtradata`, https://github.com/kleros/kleros-v2/blob/dev/web/src/dispute-kits/prepareArbitratorExtradata.ts) | Matches the code. Kleros's integration guide (https://docs.kleros.io/developers/arbitrable-apps/arbitrable-guide.md) shows the court packed as a 12-byte `uint96` ahead of a `uint256`; that is 44 bytes, under the 64 the code needs, so KlerosCore reads it as the General Court with 3 jurors. The tooling that raises a dispute encodes the three words |
| A court number of 0 or past the list is read as the General Court | `if (courtID == FORKING_COURT \|\| courtID >= courts.length) courtID = GENERAL_COURT;` in the verified source | Matches; the reason the clause names no number |
| A dispute kit of 0 is read as the classic kit, kit 1 | The same function, `DISPUTE_KIT_CLASSIC = 1` | Courts 1, 33 and 34 on Arbitrum One and courts 1, 7 and 8 on Arbitrum Sepolia support kit 1, read by `isSupported(uint96,uint256)` on each chain. A court that does not support the kit refuses the dispute (`DisputeKitNotSupportedByCourt`) |
| `klerosCoreMinJurors` 3 when empty | `DEFAULT_NB_OF_JURORS = 3` in the verified source, which also replaces a zero count | Matches |
| `forumUrl` `https://v2.kleros.builders/#/resolver` | The arbitrable-proxy page: KlerosCore has no ArbitrableProxy and no standalone Dispute Resolver app, and dispute creation is built into the Court interface Kleros serves for KlerosCore. https://docs.kleros.io/court/overview.md links that interface at `https://v2.kleros.builders`; its routes are hash routes (`HashRouter`, https://github.com/kleros/kleros-v2/blob/dev/web/src/index.tsx) and dispute creation is the route `resolver/*` (https://github.com/kleros/kleros-v2/blob/dev/web/src/app.tsx) | Matches Arbitrum One. Kleros names no interface for Arbitrum Sepolia |

What stays outside the clause:

1. The reader reads the court list on the chain the checkout runs on. The
   hint names Arbitrum One and Arbitrum Sepolia, so a checkout on any other
   chain reads nothing and offers every value, as for any hint
   (§ "Clause-spec format", `heldValues`). A dispute is raised where
   KlerosCore runs, which need not be the chain of the process: the forum
   reads the evidence and rules on the parties, and it calls no contract of
   the process.
2. Kleros's deployment page lists no KlerosCore and no gateway on Ethereum
   mainnet or Ethereum Sepolia. Kleros's integration guide names a
   `ForeignGateway` for disputes from Ethereum, and gives no address for it.
3. KlerosCore is a proxy with an owner, so Kleros can change the code behind
   it. The reader names the proxy and reads the court list when it is used.
4. The clause carries no dispute kit. The tooling that raises a dispute
   names one in the third word of the extraData, or leaves it 0 for the
   classic kit; KlerosCore refuses a dispute whose court does not support
   the kit.

## When something deserves a clause — payload vs anchor

A clause is an anchored definition whose meaning must stay stable across
parties, tools, and time, anchored on-chain by a minimal reference point —
the clause key + `contentURI`. Not every value that flows through
an order deserves one.

- **Per-instance payloads** — operational values attached to one order: the
  details of one delivery, a sealed address, notes for a single event. Often
  private, instance-specific, decoded by one interface. These stay as order
  payload bytes; they do not get a clause.
- **Shared reference semantics** — definitions whose meaning must hold across
  counterparties and over time: a disclosure standard, a methodology
  reference, a content format. These are what a clause anchors.

**The decision rule.** Does the protocol need this fact to preserve shared
reference integrity across counterparties and over time? If yes, it is a
clause. If no, it is a per-instance payload: keep it off-chain, referenced
immutably, unregistered.

**Bounded generality.** A clause is generic enough to be reused across the
parties and tools that need it, and no more. Avoid both an interface-specific
one-off that can never become a shared concept, and a universal ontology that
registers every document as a first-class object. Clause identity is
append-only: new meaning is a new spec and a new key, never a mutation of an
old one.

## Composition and decomposition — when to merge or split clauses

**Merge when two clauses duplicate one concept.** If two clauses occupy the
same conceptual space and differ only in which enum field they expose, they
are one concept parameterized twice. Replace them with one clause whose
orthogonal fields make the parameterization explicit — but only when the fields
are genuinely facets of one decision. A request for a modality is not the same
decision as a physical hand-off point; two honest clauses beat a merge that has
to be undone.

**A runtime witness is a stage on the committed clause, never a sister
clause.** Every clause — a committed term or a runtime witness — is a merkle
leaf under the same `checkoutHash`; what differs is *when* the content is
supplied. A clause commits its terms at signing, fixed for the order's life;
any runtime proof of those terms is filed during the process as an attestation
on that same clause, its shape declared as a witness stage. So do not split a
clause to separate its committed band from its runtime proof; declare the proof
as `stages[N]` on the committed clause. Measured emissions are `figaro-emissions`'
stage-1 witness; a detected hand-off band is `figaro-proximity-policy`'s. A
correction is a later attestation at the same stage, weighed by readers.

**Split when a generic-named clause carries provider-specific fields.** A
clause whose name is generic but whose fields name one provider's internals is
the design smell; the tell is an "at least one of A or B" cross-field invariant
gluing two independently composable concerns. Split along the provider seam —
`figaro-arbitration-<provider>` beside the provider-agnostic
`figaro-applicable-law`, sisters registering symmetrically. The clause key is
committed in the checkout hash, so which provider is an immutable term, not a
payload value; a combined clause forces either a closed enum, which ends
permissionless composition, or an open string, which ends committing to the
provider named. The boundary against the merge rule: `figaro-emissions` keeps
its methodology as a free-form field because a methodology is a label on one
disclosure concern, not a provider whose internals shape the fields.

**A new counterparty pair is composition, never a new clause.** The same
proximity policy composes onto a buyer↔seller pickup, a seller↔seller pickup,
or a buyer↔courier drop-off; only a genuinely different witness model clears
the bar for a new clause.

**The diagnostic, before adding a clause:** (a) does an existing clause cover
this concept with a different enum value? Extend its fields. (b) Does the
concept need a runtime proof of a committed term? Carry it as a witness stage.
(c) Do the field values name a specific provider's internals? Split along the
provider seam. All three are cheap at design time and expensive once a
clause key is bound on a public chain.

## Adding a new clause — checklist

A new clause is a spec plus a registration — nothing else. The proof apparatus
needs no step: the proof program reads no clause.

1. Write the spec at `clauses/<clause>.json` — the canonical spec and the
   registry's seed data; nothing bundles a copy.
2. Every attribute expressed, never absent; the conformance suite in
   `sdk/tests/clauses/` reads the new spec from `clauses/` as a fixture. The
   validator and the encoder are generic and need no per-clause case.
3. Register: `frontend/scripts/populate-clauses.mjs` pins the spec to IPFS and
   calls the list of keys' `register(kind, key, contentURI)` under the clause kind and the stake, the key
   being `computeClauseKey(spec)`, the hash of the canonical spec without its
   `block`. The Solidity deploy scripts deploy the registry and register no
   clauses. No validator step exists, and no interface step: the drawer, the
   `/clauses` inventory, and every other surface read the clause set live from
   the list of keys' clause entries events and each spec from IPFS.

**When a seller needs a process clause.** A seller needs its own process
clause if and only if its state transitions happen off-chain — in physical
reality — and need a sovereign event log as evidence (`figaro-merchant-process`,
`figaro-courier-process`). The Core's own participants do not: the buyer acts through
`commit` and `resolveProcess`, and `FigaroCore`'s events are its evidence. There
is no buyer-process clause, because it would duplicate `FigaroCore`'s events.

If the spec and the registration drift — a document at `contentURI` whose
spec, without `block`, does not hash to the registered key, or a registered key with no pinned spec — the
clause does not surface. Keep them in lockstep.
