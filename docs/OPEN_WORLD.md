# Open-World Runtime

The canonical doctrine for Figaro's open-world model and how the runtime composes
it. **This is the full statement** of the open-world paradigm summarized elsewhere
in the docs.

Four parts: the **paradigm** (§1), how the ecosystem **extends** (§2), how the
runtime **composes** an institution (§3), and the **semantic layer** that bridges
contracts to UI (§4).

---

## 1. The open-world paradigm — the positive target

The base-model default is closed-world (a product app: role taxonomies, bundled
lists, stored meaning). Figaro is the inverse. Each pattern below **leads with the
positive form** (do this) and names the closed-world tell second (not that) — a
prohibition-only frame leaves a vacuum the base model fills with its default.

1. **WHO acts — name the role + its surface.** Party = buyer/seller at the Core;
   the runtime roles are DISTINCT surfaces & projections — DESIGNER composes
   (`/processes/designer`), SELLER binds published assemblies (profile array), BUYER
   selects + fills at checkout, the order's SELLER attests at runtime, SPECTATOR
   reads. Say which role and where. *Tell:* "the buyer does X", "the user", a
   singular "participant", roles merged ("buyer composes"). The subtle collapse:
   "anyone may design" (true — permissionless) does NOT mean anyone composes *while*
   binding or buying — one wallet may play all three roles, but composition happens
   only on the designer surface, never mid-checkout or mid-profile-edit (guarded
   by the maintainers' pre-commit guard battery).

2. **The SET is the live registry, read at runtime.** Clauses/sellers/assemblies
   are an UNBOUNDED set defined by the network — read from the list of keys under the clause kind /
   the list of keys' agreement entries / MembersRegistry / the list of keys' process design entries via the indexer, fetched chain→IPFS; code
   operates on the spec it fetched, never on identity. *Test:* would this still hold
   if a never-seen clause dropped into the registry now? *Tell:* naming a fixed clause
   count ("the 17 clauses"), a fixed list treated as the world, or citing a fixture /
   scenario spec as the authority — a scenario (direct-sale, local-commerce, …) is one
   set of drawer selections, an *output* of the live registry, never its definition.

3. **It's protocol infrastructure; the frontend is a SURFACE.** The TCP/IP of trade;
   surfaces compose the `lib/` catalogs and render indexer state; lifecycle =
   Design → First use → Checkout → Runtime; trust sits at the boundary/edge.
   *Tell:* "the app", "onboarding funnel", "user journey", UI-as-product.
   The protocol is the contracts under `src/` and no more: it has no factory, router,
   governance, compliance, vesting, airdrop or proxy contract, no admin surface, and the
   florin votes on nothing. A contract not in `src/` is not part of it.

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
   *Tell:* `if (clause === geo)`, branching on a specific clause/assembly/provider id.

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
   assembly and member of a deployment is still read from its chain.
2. **Constructor-set protocol constants** — immutable values set at construction
   (the Core's 2× bond ratio, a token's max supply); bundle the constant, read
   live state for the variable part.
3. **Off-chain content the chain commits only a hash/URI of** — clause specs,
   agreements, profiles/catalogs. Fetching the pre-image of an on-chain
   commitment is the pattern, not a copy. The SET stays event-driven; the per-item
   CONTENT resolves from the committed pointer. A clause's committed pointer is
   its key — `keccak256` of the canonical spec without its `block` — and a
   reader checks the fetched spec against it. The reference `agreements/*.json`,
   `process-designs/*.json` and `members/*.json` are the maintainer's written source and name clauses by
   name; `resolveAuthoredClauseKeys` (`sdk/src/process.ts`) maps each name to
   a key over the specs the caller loaded — a local authoring read run before
   a document is published (`sdk/src/documentParse.ts` `asClauseKey`), never
   a chain read by name — and everything pinned carries keys.

**No fallbacks — absence is the representation.** A fallback *fabricates* network
state: no `?? SOME_DEFAULT` on a network-derived render path, no coined stand-in
pill/badge for an empty result. A resolved-empty read renders as absence; a
*pending* fetch may show a loading state — loading is not absence. A *failed* read
is absence too: what it would have shown is not surfaced, and nothing
stands in for it — no stand-in value, no assumed state. A page may tell the
visitor that the network could not be read.

The evidence a party hands a forum is the stated exception: it is whole and says
what it lacks. On `/audit/view` each of these is named once in the list "What
this evidence file does not contain" (`Unread`,
`sdk/src/derive/scope.ts`): the process's attestations whose read failed; an
order's agreement whose read failed or found no agreement under its
checkoutHash, or an order with no checkoutHash; an order's signatures whose read
failed, or which no commit calldata and no batch carries; a clause or
attestation whose spec was not loaded; a private clause's or private
attestation's content this browser does not hold. For the attestations, the
agreement and the signatures, the item's own place on the page stays empty. A
clause whose spec was not loaded still shows, by its key and its raw field
names. Once the process's attestations have been read, an agreement still in
flight shows the loading line in its order's place and is not listed. A read
that answered with nothing else (an order with no attestation) is not listed.
The three kinds whose place stays empty are held by
`frontend/tests/components/ReadStateFindings.test.tsx`. A private clause whose
content the agreement withholds keeps its title, and the place of its values
stays empty; a clause signed with no field says so in its place, and the two
are told apart by whether the agreement carries the clause's content or only
its data hash (`frontend/tests/components/ProcessClauseEvidenceHeld.test.tsx`).
The connected wallet that kept its own copy of such a clause sees its values,
read from its own browser and checked against that data hash; any other
visitor sees the place empty
(`frontend/tests/components/AuditViewKeptPrivateTerms.test.tsx`).

The sign gate refuses what it cannot read: an agreement naming a design the gate
could not read is refused, and `/sign` shows that verdict before any signature,
its heading naming the design that was not read
(`designIssues` in `sdk/src/projection.ts`;
`frontend/tests/components/SignPageFlow.test.tsx`).
Why a signature refuses where a display shows absence is
`docs/DESIGN_DECISIONS.md` § 34.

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
  spec — the clause key is `keccak256` of its canonical bytes without `block`,
  so any change outside `block` makes it a distinct clause, and `version` is the lineage counter a
  human reads — on the **additive-only** registries (once registered, a clause
  cannot be removed or deactivated). The network only grows: new specs, never
  mutation, never unbounding.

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

- **Two registries, and each family its own kind** — the list of keys (`KeyRegistry`) holds clauses, agreements and process designs, each entry found by its kind and its key together (`CLAUSE_KIND`, `AGREEMENT_KIND`, `PROCESS_DESIGN_KIND`; the kind is an open namespace, so another builder lists under kinds of its own);
  members → MembersRegistry — parallel, never nested, and no entry of one kind reads or names another's.
  Arrows point one way, off-chain: assemblies use agreements; agreements use
  clauses; neither knows what uses it. An assembly's `processDesignHash` is a merkle root
  over its agreements' `agreementHash`s, so membership is proved against the root, never
  looked up in another registry. (the header above `KeyRegistry` in `src/registries/KeyRegistry.sol` states
  the rule in the code: the list reads no other contract, holds no list of kinds and gives no kind a rule of its own.)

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
- **Placement 2 constraint — exactly one call qualifies.** `FigaroCore.commit` is the only place
  Figaro itself pulls a named party's ERC-20 (`_pullExact` `src/core/kernel/FigaroCore.sol:123`), and it
  never checks `msg.sender` — so a coordinator supplies the party's tokens **in place** instead of
  substituting itself, and the commitment stays bilaterally signed
  (`WitnessSwapAndCommitCoordinator` demonstrates the shape). Swap-and-commit is therefore the
  WHOLE family, not the first of many: an off-protocol auxiliary needs no such helper because
  Figaro never pulls its token.
- **Placement 4 constraint — read, never intercept.** A deployed Core is a fixed ABI: its
  events and getters ARE the standard API, so a resolution consumer is a parallel contract family
  that reads it (`AttestationCoordinator` reads `core.orderStatus` for an OPEN process;
  `UsageCounter` reads the same getter for a RESOLVED one). A consumer that inserts itself into
  the payment leg is placement-4 cosplay for contract-as-party.

#### The five conditions a composed contract satisfies

A contract stands in one of the four placements only if all five hold. Together they keep
every invariant of the Core true under composition and open no second route to the bonded
tokens or to a payoff indexed on how they resolve; what they do NOT do is re-derive the
equilibrium — that is `THEORY.md`'s, and a contract meeting the five inherits it.

1. **It writes no Core state on its own account.** It may read everything: the mappings,
   the Core's token balance, the events. `commit` admits a relay — the call may carry both
   parties' signatures, which `FigaroCore` recovers itself before pulling each bond from the
   party named — so the Core stays the writer. `resolveProcess` admits no relay at all: it
   authorizes on the calling address, so no contract can resolve for a buyer even holding a
   buyer signature. And no contract can hold a party role (the seller problem below).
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
deployed. In the verification literature this is the non-circular case of assume-guarantee
composition — Jones's rely-guarantee (1983), Abadi and Lamport's composition rule (1993),
de Alfaro and Henzinger's interface automata (2001): the five are the assumption a composer
must meet, and the Core's invariants are the guarantee that survives under it. What is
unusual is what is being preserved — a payoff-relevant state invariant under adversarial
callers, which is why condition 5 reaches past state and value flow to a promise.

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

`AttestationCoordinator` and `WitnessSwapAndCommitCoordinator` are the two contracts in the
tree that discharge all five; the first by
touching no Core operation, the second by relaying a bilaterally signed commitment with
the conversion route bound under the funding party's separate witness signature.

#### The seller problem is a boundary detector, not a composability defect

Every composition that has failed here put a contract in a **party slot**. `FigaroCore` rejects that
by construction — ECDSA-only recovery (`commit` `src/core/kernel/FigaroCore.sol:141`), no EIP-1271 — and the rejection is
load-bearing: **a bond prices conduct, and a contract has no conduct to deter.** There is no
external standard to adopt: EIP-1271, ERC-4337, Safe modules, and hooks all standardize
contract-as-party, which is precisely what the mechanism design forbids.

So the triage before scoping any integration is one question — **who signs the seller half?**

- **A wallet-holding entity** (human, DAO multisig, agent holding a private key) → can be a
  seller. Bonded sub-order (**Path B**) or a separate bonded process (**Path C**); that party must
  be online to countersign.
- **A contract** (aggregator, oracle, bridge, router) → cannot sign EIP-712 → not a seller →
  **Path A**, placement 3 above: the buyer transacts with it directly, then attests the receipt
  against the root order. Evidence, not entanglement — no bonding, no second signature, no
  atomic-resolution coupling.

Never invent a "wrapper operator" to drag a contract into the bonded model — that only moves the
problem to whoever must run the wrapper, online and signing, indefinitely.

---

## 3. The runtime composition model

The frontend renders **institutions from bounded composition units** — not one hardcoded
app shell, not page-specific contract forms, not arbitrary remote UI. The same secured
protocol base renders a buyer storefront, seller cockpit, courier workspace, reviewer
surface, or agent control plane without redefining the protocol each time. The goal is
**bounded institutional mutation**, not maximum composability.

### Four architecture layers (must stay distinct)

1. **The Core** — determines what resolution moves.
2. **Semantic derivation** — institution-aware meaning (§4).
3. **Assembly + mechanism layer** — what is shown and how capabilities are grouped.
4. **Party-specific presentation** — branding, media, presentation overrides.

**Presentation must never be able to change what resolution does.** An institution may
rename or reframe a mechanism; it must not alter what that mechanism actually does.

### The runtime pipeline

`connected address → subject entry → institution binding → assembly → mechanisms →
service bindings → role context → view surface`

Each step answers one question: who is here · which institution context applies · which
mechanisms/services are active · what can this actor do now · which surface to render ·
how it should look. (Seller-address mutation happens through **subject binding** — an
address resolves to a subject entry → one or more institution bindings → an assembly +
metadata — not through bespoke app forks.)

### Composition units

- **Registered agreement** — the design of an agreement: a merkle tree of clauses, one
  leaf per composed clause with the designer's fills, value-free: the reusable unit an assembly is composed from, anchored on-chain in
  the list of keys (`src/registries/KeyRegistry.sol`) under the agreement kind and its `agreementHash`.
- **Assembly** — the structural declaration (roles, mechanisms, view definitions, module
  placement, narrative defaults): ordered agreements of registered agreements plus the
  assembly-scoped terms. Composed in `frontend/lib/designer/`, anchored on-chain in
  the list of keys (`src/registries/KeyRegistry.sol`) under the process design kind and the merkle root over its agreements.
- **Mechanism package** — the reusable unit the runtime composes: contract bindings/writes,
  semantic adapters, capability mappings, default inspector/action modules, guarantee +
  risk copy.
- **Service binding** — connects the institution to off-chain/hybrid infra (identity,
  catalog metadata, discovery, messaging/handoff, evidence transport, geospatial) through
  stable interfaces, not hardwired per use-case.
- **View definition** — the UI composition primitive (surface id, accepted context, visible
  positions, module ordering, role-specific visibility).

### What stays fixed vs what may vary

**Fixed (runtime authority, never an institution override point):** protocol truth from
contracts/events; semantic derivation of roles/capabilities/guarantees/risk; action
validity + authority checks; mandatory guarantee + risk disclosures; mechanism trust
boundaries. **May vary per institution:** the assembly selected; the mechanism packages it
includes; the service providers bound; the views exposed per role/context; the metadata,
assets, and narrative applied to the shell.

### Decision rules — when to add an abstraction

1. Clause meaning → solve in the agreement/metadata, not view composition.
2. Repeated action logic → the action model, not a new module type.
3. Provider variance → service bindings, not page code.
4. Per-seller branding → `memberBranding.ts` + `MemberBrandingModule`, not semantic derivation.
5. Mechanism structure → a mechanism package, not a bespoke route.

### Human + agent parity

One institution model, multiple consumers. Actions are typed and inspectable; modules
render those typed actions for humans; agents consume the same action descriptors without
a separate institution model. The runtime is not human-only UI with an agent add-on.

---

## 4. The semantic-derivation layer

The layer between (raw contract reads/writes/events/indexer outputs) and (reusable
mechanism-level modules + assemblies). Without it the frontend collapses into ABI-driven
forms, page-local conditionals, duplicated role logic, and app-specific wiring. It keeps
the UI **institution-aware, not contract-call-aware** — the bridge from protocol
composition to UI composition. Lives in `frontend/lib/semantic/`.

The frontend renders from **derived semantic objects**, never raw on-chain data — objects
that preserve institutional structure, mechanism boundaries, role context, guarantees +
risks, capabilities + obligations, and graph relationships.

### Canonical model objects

The shipped shapes (`frontend/lib/semantic/models.ts`):

- **ProcessModel** — a FigaroCore process (orders, topology root, committed
  modality, process-level capabilities).
- **OrderNodeModel** — one operational commitment node (counterparties, payment,
  state, topology parents, checkout hash, capabilities, the resolution breakdown).
- **CapabilityModel** — one valid next action for an actor (action descriptor,
  generic input fields, scope, preconditions, provenance source).
- **EconomicBreakdownModel** — economically meaningful values for one
  object/context (the locked bond, the amount available after resolution, typed
  outputs) — fields may
  differ in provenance; the layer preserves that.

Role is **derived in context**, never stored — a wallet alone is not a
sufficient semantic object; the capability builder derives
buyer-of-this-order / seller-of-this-order per order (`PartyRole`).

### Required properties

1. **Deterministic where possible** — derive from protocol state + public formulas when you can.
2. **Explicit about provenance** — every field carries a truth class (below).
3. **Mechanism-aware** — one institution may combine multiple mechanisms over one process graph.
4. **Role-in-context, not role-in-general** — role is derived per order, never stored.
5. **Graph-aware** — process topology, upstream/downstream relations, cross-process provenance.

### Truth classes (a first-class design rule)

Every semantic field is one of: `protocol-enforced` · `protocol-derived` ·
`assembly-declared` · `indexer-derived` · `ui-local` (the `TruthClass` union in
`lib/semantic/models.ts` — distinct from the data explorer's four-value
`TruthBoundary`). This prevents confusing a secured
guarantee with helpful presentation — load-bearing especially for guarantees, resolution
breakdowns, and provenance/accounting distinctions. A declared or attested field is a
party's declaration or attestation; what stands behind it is `DATA_LAYER.md` § "Truth boundaries".

### Derivation pipeline (stages, not one transformer)

Data Acquisition (reads/events/config/indexer) → Normalization (stable internal shapes) →
Semantic Derivation (roles, capabilities, economics) → UI
Projection (stable models for reusable surfaces).

This is what lets one surface work across many assemblies: a reusable unit is a
component **plus a semantic contract** (it depends on `ProcessModel` /
`OrderNodeModel` / `CapabilityModel`), not just a visual component.

---

Related: [DATA_LAYER.md](DATA_LAYER.md) (the data a runtime renders against, and
the seam between what is public and what is bought from its owner),
`docs-site/site/protocol/clauses.mdx` (the versioning and validation mechanics §2 relies on),
`src/registries/` (the registries §1–§2 read from).
