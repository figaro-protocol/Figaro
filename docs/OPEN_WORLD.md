# Open-World Runtime

This document answers one question: what the open-world rule is, and where a contract composed
with Figaro may stand. Its reader has the code open. It is the full statement of the open-world
paradigm.

Four parts: the **paradigm** (§1), how the ecosystem **extends** (§2), how the runtime
**composes** what a party sees (§3), and the **semantic layer** between the contracts and the UI
(§4).

---

## 1. The open-world paradigm — the positive target

The habit this document corrects is closed-world: a product app, with role taxonomies, bundled
lists and stored meaning. Figaro is the inverse. Each pattern below states the rule first and the
closed-world tell second.

1. **WHO acts — name the role + its surface.** Party = buyer/seller at the Core;
   the runtime roles are DISTINCT surfaces & projections — DESIGNER composes
   (`/processes/designer`), SELLER binds published process designs (profile array), BUYER
   selects + fills at checkout, the order's SELLER attests at runtime, SPECTATOR
   reads. Say which role and where. *Tell:* "the buyer does X", "the user", a
   singular "participant", roles merged ("buyer composes"). The subtle collapse:
   "anyone may design" (true — permissionless) does NOT mean anyone composes *while*
   binding or buying — one wallet may play all three roles, but composition happens
   only on the designer surface, never mid-checkout or mid-profile-edit.

2. **The SET is the live registry, read at runtime.** Clauses, sellers and process designs
   are an UNBOUNDED set defined by the network — read from the list of keys under the clause,
   agreement and process design kinds and from `MembersRegistry`, fetched chain→IPFS; code
   operates on the spec it fetched, never on identity. *Test:* would this still hold
   if a never-seen clause dropped into the registry now? *Tell:* naming a fixed clause
   count ("the 17 clauses"), a fixed list treated as the world, or citing a fixture /
   scenario spec as the authority — a scenario (direct-sale, local-commerce, …) is one
   set of drawer selections, an *output* of the live registry, never its definition.

3. **It's protocol infrastructure; the frontend is a SURFACE.** A protocol of general purpose,
   as TCP/IP is one; surfaces compose the `lib/` catalogs and render indexer state; lifecycle =
   Design → First use → Checkout → Runtime; trust sits at the boundary/edge.
   *Tell:* "the app", "onboarding funnel", "user journey", UI-as-product.
   The protocol is the contracts under `src/` and no more: it has no factory, router,
   governance, compliance, vesting, airdrop or proxy contract, and no admin surface.
   A contract not in `src/` is not part of it.

4. **Meaning is DERIVED; storage is event-driven + IPFS.** The chain keeps a
   fingerprint/event; content lives off-chain in IPFS (pinned), reconstructed by the
   indexer; what a node/role/modality/category IS gets DERIVED at render time from
   the composed clauses + topology + attestation state. *Tell:* "the X field", a
   stored role/modality/category label, a checkbox that stores meaning.
   Calibration for identity: a **closed taxonomy a party picks from**
   (`archetypeId`, `role`, `businessType`, `serviceType`, `documentKind`) is
   forbidden; a party's **free-form self-prose** (`name`, `specialty`,
   `description`) is fine — genuinely-open editorial content is not the
   anti-pattern, the closed picklist is. Discriminate document/actor kind by
   STRUCTURE (does it parse as the shape?) or a declared clauseId, never a nominal
   `type` tag; a clause names a PROVISION ("hand-off proven by proximity"), never
   a role — "what does this seller do" is a clause/event lookup, not an identifier
   name.

5. **A clause encodes ANY relationship.** A clause is a composable buyer↔seller /
   seller↔seller relationship; the SAME Core serves a market-liberal, cooperative,
   mutual-aid, or Islamic-finance graph; examples are explicitly one-of-many. *Tell:*
   logistics / shipping-a-good / restaurant as the implicit default; mass/volume/
   class treated as mandatory.

6. **Generic code routes by SPEC, not name.** Fixed universal infrastructure over the
   unbounded set — read the spec (declared fields, `stages`, the `block` phase
   sections) and route by FIELD / declaration; one rule over arbitrary specs
   (`encodeContentFromSpec`, `deriveProcessModelFromRuntime`, `describeClause`).
   *Tell:* `if (clause === geo)`, branching on a specific clause, process design or provider id.

7. **The surface READS network state at the edge.** The indexer is the read path,
   registries + IPFS are the source; resolved-empty = ABSENCE (never a fabricated
   default or coined label). *Tell:* the UI as the source, or the-thing-in-the-middle.
   **The surfacing condition is the live stake.** A member is surfaced when its
   stake in the members registry is live, whatever sides its profile has
   (`useRegisteredMembers`, the one reader every member list projects); a
   withdrawal request ends it. A
   clause, an agreement or a process design leaves the network-wide reads when its
   stake in the list of keys is withdrawn (`useDesurfaced`,
   `lib/registries/registryEventScan.ts`). A member's surfacing reads no other
   registry. What a surface shows of a member's own claims (its bound process
   designs) is checked against the list of keys, and a claim the list does not
   hold is not shown; the member is surfaced all the same.

8. **A token is an ASSET, and the value a process exists for passes OFF the chain.** A
   token's worth is read in a fiat currency, where it rises or falls with the economy of
   those who hold and use it. Every bond is refunded at the closing (`resolveProcess`,
   `src/core/kernel/FigaroCore.sol`), and each bond is twice the off-chain value its party
   could hold (`docs/THEORY.md` § "The boundary"). *Tell:* a token treated as currency, a
   bond counted as a cost, an amount of a token taken as worth something by itself.

9. **No rule and no number does what only people can do.** No contract sees whether value
   passed off the chain, so no formula tells a real use from a fabricated one. A stake
   prices an identity and stops nothing. What answers a gamed figure is the public events
   and the people who read them. *Tell:* a floor, a cap or a ceiling taken to stop gaming;
   a score proposed to guard a payment; a value asked for that nobody can know beforehand.

### Calibration — the SSoT violation predicate (patterns 2 + 7)

A surface violates the network-is-SSoT rule when it **renders a collection, count,
or status of network state from a bundled array, static const, or JSON** — maps
over a bundled list, prints a hardcoded count, filters a static roster. Merely
*mentioning* a chain artifact in editorial prose we wrote is not a violation. The
`(marketing)`/`(app)` split doesn't matter — reading needs an RPC, not a wallet, so
marketing pages are event-driven too.

Three legitimately bundled categories (do NOT flag):

1. **Deployment config** — the deployment records a build lists: the published
   `deployments/<chainId>.json` compiled in, and the build's own from
   `NEXT_PUBLIC_*` env vars (`frontend/lib/shared/deploymentRecords.ts`); you
   can't read an address event-driven without already knowing one. The set
   of deployments a build lists is fixed when it is built. A deployment record is
   a place to read, never a list of what is there: every clause, agreement,
   process design and member of a deployment is still read from its chain.
2. **Constructor-set protocol constants** — immutable values set at construction
   (the Core's 2× bond ratio, a token's max supply); bundle the constant, read
   live state for the variable part.
3. **Off-chain content the chain commits only a hash/URI of** — clause specs,
   agreements, profiles/catalogs. Fetching the pre-image of an on-chain
   commitment is the pattern, not a copy. The SET stays event-driven; the per-item
   CONTENT resolves from the committed pointer. A clause's committed pointer is
   its key — `keccak256` of the canonical spec without its `block` — and a
   reader checks the fetched spec against it. The repository's reference documents name
   clauses by name only before they are published; `resolveAuthoredClauseKeys`
   (`sdk/src/process.ts`) maps each name to a key locally, and everything pinned carries keys.

**No fallbacks — absence is the representation.** A fallback *fabricates* network
state: no `?? SOME_DEFAULT` on a network-derived render path, no coined stand-in
pill/badge for an empty result. A resolved-empty read renders as absence; a
*pending* fetch may show a loading state — loading is not absence. A *failed* read
is absence too: what it would have shown is not surfaced, and nothing
stands in for it — no stand-in value, no assumed state. A page may tell the
visitor that the network could not be read.

The evidence a party hands a forum is the stated exception: it is whole and says what it
lacks. `/audit/view` names each read it could not make in the list "What this evidence file
does not contain" (`Unread`, `sdk/src/derive/scope.ts`; the tests
`frontend/tests/components/ReadStateFindings.test.tsx`,
`ProcessClauseEvidenceHeld.test.tsx` and `AuditViewKeptPrivateTerms.test.tsx`).

The sign gate is the other: it refuses what it cannot read, where a display shows absence
(`designIssues`, `sdk/src/projection.ts`). Why is `docs/DESIGN_DECISIONS.md` § 34.

---

## 2. Extending the ecosystem — bounded, versioned, spec-declared

How the network grows with **zero code change and zero Core change**. The emissions,
hazmat, and cold-chain handling clauses are the worked example; the model for
every composition.

- **N closed-world variants → ONE clause + a spec-declared option set.** The clause is
  the reusable concept; the variation is **data in the spec** (an `enum` array or a
  nested `object` tree), never separate hardcoded clauses and never a hardcoded enum in
  code. (Five norm-specific emissions clauses → one `figaro-emissions`, methodology = one field.)

- **A field that represents a CHOICE or CATEGORY is BOUNDED.** Declared finite in the
  spec; never a free-form string for a choice. `type:"string"` is ONLY for genuinely
  free content (description, URI, nonce). Bounded beats free-form for three load-bearing
  reasons: (1) **validatable** — a signer's tool checks membership before any
  signature, and a reader checks a disclosed value against the spec its clause
  key names (per-clause validator contracts do not
  exist, permanently — `SCALING_STRATEGY.md` § "The proof program reads no clause" owns it); (2)
  **deterministically encodable** — the generic encoder maps value → 0-based ordinal,
  which a free string cannot; (3) **renderable** as a real choice control.

- **Extend by a new spec, not by unbounding.** To add an option, register a NEW
  spec. The clause key is `keccak256` of its canonical bytes without `block`, so any change
  outside `block` makes a distinct clause, and `version` is a lineage counter a human reads
  (`sdk/src/clauses/clause-spec.schema.json`). Nothing deletes an entry of the list of keys: its
  registrant may withdraw the stake, which takes the entry out of the network-wide reads, and a
  withdrawn key is never registered again under its kind (`withdrawDeposit`, `register`,
  `src/registries/KeyRegistry.sol`). The network only grows: new specs, never mutation, never
  unbounding.

- **Code stays fixed; the spec carries the knowledge.** One generic spec-driven encoder
  reads the option set from the spec — no per-clause encoders, no hardcoded INDEX tables.
  New option / new version = edit-or-add JSON + register; zero code, zero Core change.

- **Composition through the boundary is STRUCTURAL, not a product roster.** Figaro is
  ERC-20/contract-agnostic; anything a wallet holds, or any on-chain contract, composes
  through the surface permissionlessly — that openness IS the composability claim, not a
  feature shipped one-by-one. Never inventory external coupling as graded integrations
  ("shipped / shallow / roadmap"); name what each example DEMONSTRATES about the surface
  (Kleros/Klima/Toucan are builders composing through the boundary), never its
  shipped-depth.

- **Two registries, side by side.** The list of keys (`KeyRegistry`) holds clauses, agreements
  and process designs, each entry found by its kind and its key; the kind is an open namespace.
  Members are in `MembersRegistry`. Neither reads the other, and arrows point one way, off-chain: a
  process design's `processDesignHash` is a merkle root over its agreements' `agreementHash`s, so
  membership is proved against the root, never looked up in another registry. The header of
  `src/registries/KeyRegistry.sol` states the rule in the code.

### Where a composed contract may stand — the four placements

The boundary is a **narrow waist**: EIP-712 signatures in, deterministic resolution events out.
Relative to the bilateral signature, a composed contract stands in exactly four places.

| # | Placement | Relative to the signature | What the contract supplies |
|---|---|---|---|
| 1 | **Terms in** | before | deterministic output that becomes content `fields` both parties sign under `checkoutHash` |
| 2 | **Funding at the Core's pull** | inside the `commit` tx | bond currency, delivered to the party's own EOA |
| 3 | **Attested auxiliary** (Path A) | after commit, off the bond path | an external receipt, attested against the root order under a purpose-built clause |
| 4 | **Resolution consumer** | after resolution | consequences derived from Core state |

**The invariant: a composed contract supplies terms, funding, evidence, or consequences —
NEVER a signature.**

- **Placement 1 constraint — the output must be fully known at signing.** The accumulator is
  exact-match, so a composition whose result is not fixed when both parties sign cannot resolve;
  counterparty-deferring compositions are dead as a class (the auction abandonment).
- **Placement 2 constraint — exactly one call qualifies.** On the direct path, `FigaroCore.commit` is the only place
  Figaro itself pulls a named party's ERC-20 (`_pullExact`, `src/core/kernel/ExactPull.sol`), and it
  never checks `msg.sender` — so a coordinator supplies the party's tokens **in place** instead of
  substituting itself, and the commitment stays bilaterally signed
  (`WitnessSwapAndCommitCoordinator` demonstrates the shape, and `RouteDeposits` uses it with
  tokens the party deposited beforehand). Funding in place of the pull is therefore the
  WHOLE family, not the first of many: an off-protocol auxiliary needs no such helper because
  Figaro never pulls its token. The batch path has no funding leg, so this placement is direct
  path only (`SCALING_STRATEGY.md` § "The two paths share no state").
- **Placement 4 constraint — read, never intercept.** A deployed Core is a fixed ABI: its
  events and getters ARE the standard API, so a resolution consumer is a parallel contract family
  that reads it (`AttestationCoordinator` reads `core.orderStatus` for an OPEN process). A consumer that inserts itself into
  the payment leg is placement-4 cosplay for contract-as-party.

#### The five conditions a composed contract satisfies

A contract stands in one of the four placements only if all five hold. Together they keep
every invariant of the Core true under composition and open no second route to the bonded
tokens or to a payoff indexed on how they resolve; what they do NOT do is re-derive the
two Nash equilibria — those are `THEORY.md`'s, and a contract meeting the five inherits them.

1. **It writes no Core state on its own account.** It may read everything: the mappings,
   the Core's token balance, the events. `commit` admits a relay — the call may carry both
   parties' signatures, which `FigaroCore` recovers itself before pulling each bond from the
   party named — so the Core stays the writer. On the direct path `resolveProcess` admits no
   relay: it authorizes on the calling address, so no contract can resolve for a buyer even
   holding a buyer signature. On the batch path anyone may submit the batch that carries a
   resolve, and the verifier resolves on the buyer's signed authorization or on its wallet code's
   answer, which the verifier asks itself (`FigaroBatchVerifier`'s NatSpec, the two forms of a
   resolve); the submitter carries the buyer's word and decides nothing. And no contract can hold
   a party role (the seller problem below).
2. **It offers no second way to resolve.** Nothing it does produces the value flows of
   resolution while bypassing it or changing its preconditions, and it holds no discretion
   over a live process.
3. **It holds no Core bonds and releases none.** Bonded tokens leave the Core on the
   Core's terms only.
4. **Content it accepts under a clauseId is content the parties signed for.** It admits such
   content only against an order whose signed agreement included that clause, proved by
   merkle inclusion against `checkoutHash`; content for a clause absent from the agreement
   is refused.
5. **It promises no off-Core payout indexed to how the Core resolves.** A contract can
   meet 1–4, hold a stake of its own beside the Core, and pay a party out of it according
   to the resolved outcome — which puts an unbonded actor back into the parties' arithmetic
   so that the bond posture stops being the only signal. This condition comes from
   inspection, not from the other four, which is why it is listed.

The list is sufficient, not minimal: a pure view contract needs less, and the point of five
checkable conditions is that an arbitrary candidate can be tested against them before it is
deployed.

#### The shape of a coordinator

A new capability beside `FigaroCore` is a new contract that composes it, never an edit to it
and never a tenant inside a registry. Beyond the five conditions, its shape:

1. It declares a local, minimal `interface IFigaroCore` naming only the functions it calls, and
   holds it `immutable`. An outside composer has the deployed ABI and cannot import this
   repository, so the local interface is its pattern too.
2. It reads the Core's state and lets the Core enforce. A constant it cannot import is mirrored
   with a comment naming its source (the 2× bond multiplier in
   `WitnessSwapAndCommitCoordinator`).
3. The arrow points one way. The Core never names a coordinator, and the name of an outside
   service (a forum, a swap venue, a lender) stands at the edge: in the composing contract, in a
   clause, in a frontend.

The test before building anything beside the Core: can it be a parallel contract that reads
the Core's state and lets the Core enforce? When it cannot, the proposal adds a mechanism to
the Core, and it stops there.

A deployment record (`deployments/<chainId>.json`) names the contracts its deploy deployed and
nothing else. A contract someone else deployed, and an endpoint, is read from the chain or is a
party's own choice; such contracts are an open set, so no field of a deployment record is named
for one (`scripts/check-deployment.mjs` checks each deployment record).

`AttestationCoordinator`, `WitnessSwapAndCommitCoordinator` and `RouteDeposits` are the
contracts in the tree that discharge all five: the first by touching no Core operation, the
second by relaying a bilaterally signed commitment with the conversion route bound under the
funding party's separate witness signature, the third by computing an order's terms before
either party signs, relaying the commitment both signed with each party's bond tokens sent to
its own account, and paying from its deposits on whether an order was committed, never on how
a process resolves (`docs/DESIGN_DECISIONS.md` § 63).

#### The seller problem is a boundary detector, not a composability defect

Every composition that has failed here put a contract in a **party slot**. A commitment is
recovered by ECDSA alone, on both paths (`commit`, `src/core/kernel/FigaroCore.sol`), and the
rejection is load-bearing: **a bond prices conduct, and a contract has no conduct to deter.**
EIP-1271, ERC-4337, Safe modules and hooks all standardize contract-as-party, which is precisely
what the mechanism design forbids. The batch path's use of ERC-1271 is no exception: it lets code a
party's own wallet installed authorize that party's resolve or attestation, and the party is still
the address that signed its commitment by ECDSA.

So the triage before scoping any integration is one question — **who signs the seller half?**

- **An account with its own private key** (a person's, an agent's, a DAO's operator account,
  `docs/DAO.md`) → can be a seller. Bonded sub-order (**Path B**) or a separate bonded process (**Path C**); that party must
  be online to countersign.
- **A contract** (aggregator, oracle, bridge, router) → cannot sign EIP-712 → not a seller →
  **Path A**, placement 3 above: the buyer transacts with it directly, then attests the receipt
  against the root order. Evidence, not entanglement — no bonding, no second signature, no
  atomic-resolution coupling.

Never invent a "wrapper operator" to drag a contract into the bonded model — that only moves the
problem to whoever must run the wrapper, online and signing, indefinitely.

---

## 3. The runtime composition model

The frontend renders what each party sees from the same protocol base, by composition, never by a
hardcoded app shell or a page-specific contract form.

### Four architecture layers (must stay distinct)

1. **The Core** — determines what resolution moves.
2. **Semantic derivation** — the meaning derived from what was committed (§4).
3. **Composition** — the process design and its agreements and clauses: what is shown, and how
   capabilities are grouped.
4. **Party-specific presentation** — branding, media, presentation overrides.

**Presentation must never be able to change what resolution does.** A party may rename or
reframe what it shows; it must not alter what the mechanism does.

### The units

The runtime composes the three units the code has, each defined in `docs/LEXICON.md`: the clause,
the agreement (a merkle tree of clauses, registered under the agreement kind and its
`agreementHash`) and the process design (a merkle tree of agreements, registered under the process
design kind and its `processDesignHash`). The designer composes them in `frontend/lib/designer/`;
nothing else is a unit of composition.

### Decision rules — where a change goes

1. Clause meaning → the clause's spec or the agreement, not view composition.
2. Repeated action logic → the action model (`CapabilityModel`), not a new module type.
3. A member's own endpoints → its profile's `services` (`sdk/src/memberProfile.ts`), not page code.
4. Per-seller branding → `memberBranding.ts` + `MemberBrandingModule`, not semantic derivation.

---

## 4. The semantic-derivation layer

The layer between raw contract reads, events and indexer outputs, and the reusable modules. It
keeps the UI aware of what a process means, not of which contract call produced it. It lives in
`frontend/lib/semantic/`; its models are `ProcessModel`, `OrderNodeModel`, `CapabilityModel` and
`EconomicBreakdownModel` (`frontend/lib/semantic/models.ts`), and the frontend renders from them,
never from raw on-chain data.

### Required properties

1. **Deterministic where possible** — derive from protocol state + public formulas when you can.
2. **Explicit about provenance** — every field carries a truth class (`TruthClass`,
   `frontend/lib/semantic/models.ts`), distinct from the data explorer's `TruthBoundary`
   (`DATA_LAYER.md` § "Truth boundaries"). It keeps a secured guarantee apart from helpful
   presentation; a declared or attested field is a party's declaration or attestation.
3. **Mechanism-aware** — one view may combine several mechanisms over one process graph.
4. **Role-in-context, not role-in-general** — role is derived per order (`PartyRole`), never stored;
   a wallet alone is not a sufficient semantic object.
5. **Graph-aware** — process topology, upstream/downstream relations, cross-process provenance.

---

Related: [DATA_LAYER.md](DATA_LAYER.md) (the data a runtime renders against, and
the seam between what is public and what is bought from its owner),
`docs-site/site/protocol/clauses.mdx` (the versioning and validation mechanics §2 relies on),
`src/registries/` (the registries §1–§2 read from).
