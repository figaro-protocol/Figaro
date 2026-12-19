# The map

Each place in the tree has one reader and answers one question. Content another
place already holds is linked, never written again. Before writing a page, find
its row below: the row names the reader and the question. When another row
answers the question, link to that place.

The code is in `src/`, `prover/`, `sdk/` and `frontend/`. A document says where
in the code to look, and is itself a claim checked against the code.

## The places — one reader and one question each

### What the world reads

| Place | Reader | The question it answers |
|---|---|---|
| The marketing pages, `frontend/app/(marketing)/` less the papers | A visitor | What is Figaro, and what would I do with it? One screen each; detail is linked. |
| The papers, `frontend/app/(marketing)/papers/<slug>/` | A scholar or a professional of the paper's discipline | What does this one argument claim, and on what grounds? |
| The app pages, `frontend/app/(app)/` and `frontend/app/(tools)/` | The holder of a wallet | What does the network hold, and what can my wallet sign here? A page shows what it read. |
| The manual, `docs-site/site/`, served at `/docs` | A builder and its agent | How do I build on Figaro? Every how with an identifier: a hash, a field, a contract, an error, a command. |
| `sdk/README.md`, with the generated reference in `frontend/public/sdk-api/` | A builder who uses the SDK | Which export does what, and how do I call it? |
| `ecosystem-agents/` | A builder's software agent | How do I act for a wallet in this capacity? |
| `frontend/public/llms.txt` | A machine reader arriving | What is this site, and where does each kind of reader go? |
| `README.md`, `CONTRIBUTING.md`, `SECURITY.md`, `SUPPORT.md`, `CODE_OF_CONDUCT.md`, `TRADEMARK.md`, `LICENSE` | Someone arriving at the repository | What is this repository, how do I contribute, and how do I report a flaw? |
| `CHANGELOG.md` | A user of a release | What changed in each release? |

### The marketing pages, one by one

Each answers one question for one reader, under `frontend/app/(marketing)/`. There are four readers: the designer, behind the Build door; the seller or buyer a designer brings, behind the Participate door; the reader who checks, behind the Research door; and the builder of software or agents, whom the manual at `/docs` serves and no page here. A subject is told on one page, and every other page links it.

| Route | Its reader | The question it answers |
|---|---|---|
| `/` | every visitor | What is Figaro, what changes for me, and which door is mine? |
| `/participate` | the seller or buyer a designer brings | Who can take part, and in which ways? |
| `/trade` | the seller or buyer a designer brings | How does one process run, from the signed terms to the closing? |
| `/communities` | the seller or buyer a designer brings | Which processes can I trade through today, and who offers each? |
| `/communities/agreements` | the seller or buyer a designer brings | What does closing ask of the buyer, and what do one process's agreements say? |
| `/members` | the seller or buyer a designer brings | How does a wallet become a member, and what does its profile publish? |
| `/data/yours` | the seller or buyer a designer brings | What data does a trade leave me, and how do I sell it? |
| `/faq` | the seller or buyer a designer brings | What do I ask before my first trade? |
| `/agents` | the designer | Can software take part, on what footing, and how does it operate a wallet? |
| `/agents/worked-example` | the seller or buyer a designer brings | What does each party lock and get back in one process, amount by amount, and what if the buyer never closes? |
| `/terms` | the designer | What can I publish, and how is a designer rewarded? |
| `/terms/faq` | the designer | What does a designer ask about registration, the stake, the reward and forking? |
| `/clauses` | the designer | What is a clause, and which are registered? |
| `/processes` | the designer | What is a process design, and which are registered? |
| `/composition` | the designer | Which contracts already on the chain can work with a process? |
| `/registries` | the designer | What is registered on the network right now, and what does a stake do? |
| `/core` | the reader who checks | What are the Core's contracts, and what does each one do? |
| `/rpgf` | the designer | How do the designer rewards count use and release florins? |
| `/tokenomics` | the reader who checks | What is the florin, and how is it issued and allocated? |
| `/dao` | the reader who checks | What is the DAO, what can it do, and what can it not do? |
| `/research` | the reader who checks | Where are the arguments, the proofs and the checks behind Figaro? |
| `/kernel` | the reader who checks | Why is keeping its word each party's better move? |
| `/invariants` | the reader who checks | Which facts can the Core never violate? |
| `/security` | the reader who checks | How is the code tested and verified, and how do I verify a trade myself? |
| `/attestations` | the reader who checks | What is an attestation, and what does it prove? |
| `/data` | the reader who checks | What does a resolved trade leave on the chain, and what with its parties? |
| `/working-groups` | the reader who checks | Which papers belong to which discipline, and how does a group form around them? |
| `/working-groups/on/<tag>, /working-groups/for/<tag>` | the reader who checks | Which papers treat this subject, or serve this industry? |
| `/about` | every visitor | Who is behind Figaro, and why does it not matter? |

### The app pages, one by one

Each is a page a wallet's holder acts on, under `frontend/app/(app)/` and `frontend/app/(tools)/`. A page shows what it read from the network before any wallet connects. The file named in a row is under `frontend/`.

| Route | The question it answers | What it reads | What the wallet signs or sends |
|---|---|---|---|
| `/discover` | Which members could I order from, near me? | The members registry (`MembersRegistry`), each profile's process designs checked against the list of keys (`KeyRegistry`) under the process design kind (`lib/registries/useMemberListings.ts`); profiles from IPFS; the device's location, in the browser | Nothing |
| `/s/view` | What does this member sell, and what is its history? | The member's profile and catalog (`lib/registries/useRegisteredCatalogs.ts`); its closed processes from `FigaroCore` events (`lib/registries/useMemberResolutionHistory.ts`) | Nothing; the cart stays in the browser |
| `/s/checkout` | Which process do I buy, and can I sign and place the order? | Catalogs from the members registry and IPFS; `FigaroCore` and `FigaroBatchVerifier` state (`lib/checkout/assemblyCheckout.ts`) | Signs a commitment (EIP-712), approves the token, sends `commit` or hands the order to the relay; a bond paid through a swap goes through the swap coordinator |
| `/sign` | What exactly am I counter-signing, and does it match what I published? | The signed order from a pasted text or link, opened with the key this browser keeps; `FigaroCore` state; the seller's own binding (`lib/checkout/orderCommitmentFlow.ts`) | Counter-signs the commitment (EIP-712), approves the token, sends `commit` or hands the order to the relay |
| `/orders` | Which orders am I on, and which wait for my signature? | `FigaroCore` order events for the wallet (`lib/core/walletProcessQueries.ts`) | Counter-signs a commitment, approves the token, sends `commit` or hands the order to the relay |
| `/orders/view` | Where does this process stand, and what can I do next? | Events of `FigaroCore`, `FigaroBatchVerifier` and `AttestationCoordinator` (`hooks/useSemanticProcessWorkspace.ts`); agreements from IPFS; private content the browser keeps | Sends `resolveProcess` (the buyer only); attests a clause of the wallet's own order; splits a payout; transfers between the parties |
| `/audit` | Does this content match the fingerprint on the chain, and which process do I open? | The wallet's orders and agreements (`hooks/useProcessOrders.ts`, `hooks/useProcessAgreements.ts`); content from IPFS; a pasted text is hashed in the browser | Nothing |
| `/audit/view` | What did this process leave: its log, its statements, its evidence file? | `FigaroCore` events and attestations of the process; agreements from IPFS | Nothing |
| `/evidence-display` | What is the on-chain evidence of this process, for a forum's reader? | `FigaroCore` and `AttestationCoordinator` events, from the endpoint the link names (`lib/data/audit/processTimeline.ts`) | Nothing |
| `/data/explore` | What do the public graphs say, of a process design, a token or a wallet? | `FigaroCore` and attestation events on both paths (`lib/data/graphCorpus.ts`); member names from the members registry | Nothing |
| `/rewards` | What have my process designs earned, and what can I claim? | `UsageCounter` tallies, `RpgfMinter` periods and claims, the `FlorinToken` balance, the designer of record in the list of keys (`lib/rewards/useRpgfRewards.ts`) | Sends `claim` on `RpgfMinter` for a closed period |
| `/contracts` | Is the code at these addresses the code of the release? | Each contract's deployed code (`lib/shared/readDeployedCode.ts`) and the release's code file | Nothing |
| `/endpoints` | Which node, pinning service, swap coordinator and message transport does this browser use? | The browser's own storage (`lib/shared/userEndpoints.ts`); the swap coordinator is checked against the chain | Nothing; the values stay in this browser |
| `/members/identity`, `/members/catalog`, `/members/agents`, `/members/endpoints` | Who am I as a member, what do I offer, which agent endpoints and which services do I publish with? One step each. | The draft in the browser's own storage (`lib/registries/onboardingState.ts`) | Nothing; the draft stays in this browser |
| `/members/processes`, `/members/buyer` | Which process designs do I sell through, and which do I buy through? | The list of keys under the process design kind, and the draft in the browser | Nothing; the draft stays in this browser |
| `/members/review` | How will my member page look, and can I publish it? | The draft; the members registry's stake and this wallet's registration (`lib/registries/useMembersRegistry.ts`) | Pins the catalog and the profile to IPFS; sends `register` with a stake, or `updateProfile` for a wallet already registered |
| `/members/manage` | Am I a member, what does my profile say, and can I leave? | The wallet's registration, its profile from IPFS, the state of a withdrawal | Sends `requestWithdrawal`, then `withdraw` after the wait, on `MembersRegistry` |
| `/members/edit/identity`, `/members/edit/catalog`, `/members/edit/processes`, `/members/edit/buyer`, `/members/edit/agents` | Can I change one part of my published profile? | The wallet's registration and its profile from IPFS (`lib/registries/useMemberProfileEditor.ts`) | Pins the new profile to IPFS and sends `updateProfile` |
| `/clauses/register` | How do I register a clause spec? | The list of keys under the clause kind: the stake, and the clauses this wallet registered (`lib/registries/useRegisterClause.ts`) | Pins the spec to IPFS and sends `register` with a stake; sends `withdrawDeposit` for a clause it registered |
| `/processes/designer` | What have I drafted and published as process designs? | Drafts in the browser; published process designs, agreements and clauses from the list of keys | Sends `withdrawDeposit` for an agreement's stake |
| `/processes/designer/new`, `/processes/designer/edit` | How do I compose a process design, or continue a draft? | Clause specs from the list of keys and IPFS (`lib/registries/useClauseSpecs.ts`); drafts in the browser | Nothing; publishing is on `/processes/designer/view` |
| `/processes/designer/view` | What does this process design say, and can I publish or withdraw it? | The process design and its agreements from the list of keys and IPFS | Sends `register` with a stake for each agreement and for the process design (`lib/designer/publishAssembly.ts`), or `withdrawDeposit` |

### The papers, one by one

Each is one argument for a scholar or a professional of its discipline, at `/papers/<slug>`. The question is read from the paper's title and subtitle; the paper itself states its claim.

| Slug | Title | The question it answers |
|---|---|---|
| `asymmetric-bonding` | Asymmetric Bonding and Buyer Dominance | Why do the bond and the buyer's one closing each make keeping one's word a Nash equilibrium, between the buyer and each seller and among the sellers? |
| `figaro-as-a-cryptoeconomic-system` | Figaro as a Cryptoeconomic System | How does Figaro read as a cryptoeconomic system against the field's three definitions? |
| `behavioral-game-theory` | Behavioral Game Theory of the Two-Mechanism Bonded Commitment | Will people play the move the theorem gives them? |
| `verified-resolution-kernel` | What Formal Verification Transfers to a Bonded Contract | What does a formal check prove of a bonded contract, and what does no check reach? |
| `external-events` | External Events and the Resolution Frame | What happens to a process when the world changes between the commit and the closing? |
| `markets-without-a-venue` | Markets Without a Venue | How do a price and a counterparty form with no venue in the middle? |
| `coordination-substrates` | Coordination Substrates: Firm, Court, and Bond | Which trades does the bond carry better than the firm, the platform or the court? |
| `transaction-scoped-institutions` | From Firms to Transaction-Scoped Institutions | What becomes of the firm when an institution lasts as long as one process? |
| `coercion-variable` | The Coercion Variable | Where does the bond stand in for the sovereign's coercion, and where can it not? |
| `subordination-variable` | The Subordination Variable | Why does one mechanism admit both the free-association reading and the frictionless-market reading? |
| `visibility-of-coordination` | The Visibility of Coordination | What changes when the coordination a platform hides is public? |
| `ungoverned-substrate` | The Ungoverned Substrate | How does a commercial layer with no seat differ from the governed bodies the field builds? |
| `code-is-constitution` | Code Is Constitution | What kind of law is code that nobody can amend? |
| `corridors-without-a-hegemon` | Corridors Without a Hegemon | Can rival trade corridors share one layer of commitment that no state holds? |
| `wallet-legal-subject` | The Wallet as Legal Subject | Who is the legal subject behind a wallet, and what becomes of the line between employee and contractor? |
| `wallet-without-polity` | The Wallet Without a Polity | What can a person whom no state's banking or courts reach do with a bonded commitment? |
| `on-chain-evidence` | On-Chain Evidence, Off-Chain Adjudication | How does a forum rule on a process from its evidence, in layers? |
| `the-disclosure-asymmetry` | The Disclosure Asymmetry | What does a party consent to disclose, and how is that consent engineered? |
| `self-authenticating-data-sales` | Self-Authenticating Data Sales | How can data be sold to a stranger who can check it before trusting the seller? |
| `the-graph-layer` | The Graph Layer | What economic form can a reader derive from the signed data alone? |
| `self-closing-ledger-periods` | Bookkeeping as Protocol Byproduct | How do the books of a process derive from its own data? |
| `florin-schelling-point-token` | The Florin: A Schelling-Point Token Issued at Zero | What is a token that is issued at zero and carries no right? |
| `substrate-broadening-rpgf` | Rewarding Public Designs by Counted Use | What can a fixed rule count of the use of a design, and what can only people judge? |
| `actor-neutral-coordination` | What a Trust Layer for Agents Acting for Principals Needs | What makes a software agent's promise believable to a stranger? |
| `after-tradelens` | After TradeLens | How does container shipping run as a process with no platform one participant controls? |
| `air-service-coordination` | Air Service as Coordinated Resource Markets | How does an air journey run as a process among its resource providers? |

### What a person with the code open reads

| Place | Reader | The question it answers |
|---|---|---|
| The NatSpec and comments in `src/`, `script/`, `prover/` and `sdk/src/` | An auditor or a contributor | What does this contract or function guarantee, and what does it refuse? |
| `clauses/`, `agreements/`, `process-designs/`, `members/`, each with its `README.md` | A contributor | Which reference entries does a deploy register, and how is one written? |
| `deployments/`, with its `README.md` | A builder or an auditor | Which addresses and keys does each chain's deployment hold? |
| `formal/README.md`, `prover/README.md`, `prover/sequencer/README.md`, `docs-site/README.md` | A contributor | How do I run and change this component? |
| `docs/LEXICON.md` | Anyone who writes | Which word names which thing? |
| `docs/THEORY.md` | An auditor | How does the theorem bind to the Core's code? |
| `docs/DESIGN_DECISIONS.md` | An auditor | Why is this thing that looks wrong correct? |
| `docs/VERIFICATION_MAP.md` | An auditor | Which check proves each invariant, and what did each bench last return (§ 14)? |
| `docs/OPEN_WORLD.md` | A contributor | What is the open-world rule, and how is code tested against it? |
| `docs/DATA_LAYER.md` | A contributor | Which data is public, which is sealed, and why? |
| `docs/SCALING_STRATEGY.md` | An auditor | Why two paths, and what does each guarantee? |
| `docs/DESIGNER_REWARDS.md` | An auditor | Why does the reward count as it does? |
| `docs/FLORIN_TOKEN.md` | An auditor | What is the florin, and what is it not? |
| `docs/DAO.md` | A contributor | Why is the DAO built this way? |
| `docs/CLAUSES.md` | A contributor | How do I add a clause to this repository, and why does the format have its limits? |
| `docs/LOCAL_DEV.md` | A contributor | How do I run and test it? |
| `docs/RELEASE_READINESS.md` | The maintainer and a contributor | Is the stack ready to go public, by which conditions? |
| `docs/RELEASE_CHECKLISTS.md` | An auditor | Which published standards does the project hold itself to, and what does each row score? |
| `docs/CRYPTOGRAPHY.md` | An auditor and the maintainer | Which cryptography does Figaro rest on, who maintains it, and what is done when one fails? |
| `docs/AUDITOR_HANDOVER.md` | An outside auditor | What do I audit, and how do I build it? |
| `docs/SITE_RELEASE_CHECK.md` | A reader of the site | How do I rebuild the site's export, and check who built the one the project attests? |

`docs/` is internal. It is never rendered to the public, and the manual copies
none of it (`docs-site/scripts/assemble-content.mjs` refuses a link into
`docs/`). It holds reasons, how to work here and a map to the code. It does not
repeat the code, and a run result stands in `VERIFICATION_MAP.md` § 14 alone.

### What the maintainer's tooling reads

The agent rules, the guard scripts, the memories and the list of open work are
the maintainer's private build tooling. A public clone does not hold them, and
no public place depends on them. Open work that is public is in GitHub Issues.

## Ownership Map — one owner per concept

Every concept has one owning statement. Every other place states it as a
summary with a pointer to its owner. When the owner changes, the pointers are
swept; the content is never forked.

| Concept | Owner |
|---|---|
| The system: the whole and its parts | the paper "Figaro as a Cryptoeconomic System", `/papers/figaro-as-a-cryptoeconomic-system`, § 2 and Figure 1 |
| The two Nash equilibria, their theorems and proofs | the paper "Asymmetric Bonding and Buyer Dominance", `/papers/asymmetric-bonding`; its figures once in `sdk/src/equilibrium.json`, guarded |
| The two mechanisms and their Nash equilibria in plain words, bound to the Core's transfers | `THEORY.md` |
| Figaro's nouns and the outside words beside them | `LEXICON.md` |
| The Core's invariants, K-1 to K-9, each with its code, its test and its formal layer | `VERIFICATION_MAP.md` § 2 to § 5 |
| What each bench last returned | `VERIFICATION_MAP.md` § 14 |
| A pattern that looks like a vulnerability and is intended | `DESIGN_DECISIONS.md` |
| The contracts and what each guarantees | `src/`, each contract's NatSpec |
| The open-world rule, its patterns and their tests | `OPEN_WORLD.md` § 1 |
| What has no contract, since what is not under `src/` does not exist | `OPEN_WORLD.md` § 1, pattern 3; no contract validates content: `SCALING_STRATEGY.md` § "The proof program reads no clause" |
| The shape of a coordinator that composes the Core | `OPEN_WORLD.md` § "The shape of a coordinator" |
| The runtime composition model and the derivation of meaning | `OPEN_WORLD.md` § 3 and § 4 |
| The two paths, and what each guarantees | `SCALING_STRATEGY.md` |
| Which data is public and which is sealed, and the rule that decides it | `DATA_LAYER.md` |
| The clause format, and the seam between a clause's protocol and its presentation | `sdk/src/clauses/clause-spec.schema.json`; told for a builder in `docs-site/site/protocol/clauses.mdx` |
| Adding a clause here, and the reasons behind the format's limits | `CLAUSES.md` |
| How a registered agreement and a process design are composed, keyed and proved | `docs-site/site/protocol/clauses.mdx`; the contract is `src/registries/KeyRegistry.sol` |
| Wire formats, projections and checkout planning | `sdk/README.md` |
| The site's structure: routes and library tiers | the tree under `frontend/app/` and `frontend/lib/`; the reasons in `DESIGN_DECISIONS.md` § 56 |
| The design system: tokens and shared components | `frontend/lib/shared/designTokenValues.ts`, `frontend/tailwind.config.ts`, `frontend/components/ui/` |
| Commands, services, environment variables and the browser-test rules | `LOCAL_DEV.md` |
| The florin: the token, its supply, its allocation | `FLORIN_TOKEN.md`; the contract is `src/rewards/FlorinToken.sol` |
| Designer rewards: who earns, the meter and the schedule | `DESIGNER_REWARDS.md`; the contracts are `src/rewards/UsageCounter.sol` and `src/rewards/RpgfMinter.sol` |
| The DAO: what it is for, how it spends, who holds the treasury | `DAO.md` |
| The conditions for going public, and the tasks under them | `RELEASE_READINESS.md` |
| The published checklists and their scores | `RELEASE_CHECKLISTS.md` |
| The handover to an outside auditor | `AUDITOR_HANDOVER.md` |
| How a reader rebuilds and checks the site's export, and its attestation | `SITE_RELEASE_CHECK.md` |
| Each threat, the assumption it rests on and the expected outcome, across the contracts, the SDK, the site, the relay and the chain | `THREAT_MODEL.md` |
| Each cryptographic dependency: its maintainer, what its failure breaks, its standing against a quantum computer, and the remedy | `CRYPTOGRAPHY.md` |
| The firm, the platform, the court and the bond compared | the paper "Coordination Substrates", `/papers/coordination-substrates` |

## What a wallet can do

One row per verb a wallet can perform, a person's or an agent's, each cell a name read from its owner (the function from `src/`, the SDK export from `sdk/README.md`'s synopsis, the route from `frontend/app/`, the test from the suites), and `none` where the tree holds no name, which is a gap; the tier is looked up: the four contracts are the Core, the registries and the reward, florin and composition contracts are protocol tier, surfaces are runtime. Who names the wallet's position in a process or a registry (buyer, seller, designer of record, member); any wallet holds any of them, and one wallet may hold all. The Core and protocol verbs are closed by construction, the contracts' external state-changing functions and the off-chain acts around them; everything composed above them is the open set, which a row names only as an axis, never as an instance.

| Verb | Who | Tier | Where | Held by |
|---|---|---|---|---|
| register as a member | any wallet | protocol | fn `register` · sdk `MEMBERS_REGISTRY_ABI`, `parseMemberProfileDocument` · route `/members/review` | `test/registries/MembersRegistryTest.t.sol`, `frontend/tests/e2e/members-onboarding.devnet.spec.ts` · doc `src/registries/MembersRegistry.sol` |
| update the member's declaration | member | protocol | fn `updateProfile` · sdk `MEMBERS_REGISTRY_ABI`, `parseMemberCatalogDocument` · route `/members/edit/identity`, `/members/edit/catalog` | `test/registries/MembersRegistryTest.t.sol`, `frontend/tests/e2e/member-edit-ui.devnet.spec.ts` · doc `src/registries/MembersRegistry.sol` |
| withdraw a member's stake | member | protocol | fn `requestWithdrawal`, `withdraw` · sdk `MEMBERS_REGISTRY_ABI` · route `/members/manage` | `test/registries/MembersRegistryTest.t.sol`, `frontend/tests/e2e/member-withdraw.devnet.spec.ts` · doc `src/registries/MembersRegistry.sol` |
| publish a clause: any relationship, buyer↔seller or seller↔seller | designer | protocol | fn `register` · sdk `computeClauseKey`, `parseClauseSpec` (`/clauses`), `KEY_REGISTRY_ABI` · route `/clauses/register` | `test/registries/KeyRegistryTest.t.sol`, `frontend/tests/e2e/permissionless-clause.devnet.spec.ts` · doc `docs-site/site/protocol/clauses.mdx` |
| publish a registered agreement: any set of registered clauses for one order | designer | protocol | fn `register` · sdk `composeOrderAgreement`, `agreementHashOf`, `KEY_REGISTRY_ABI` · route `/processes/designer` | `test/registries/KeyRegistryTest.t.sol`, `frontend/tests/lib/registerAgreement.test.ts`, `frontend/tests/e2e/agreement-compose.devnet.spec.ts` · doc `docs-site/site/protocol/clauses.mdx` |
| publish an assembly: any composition of registered agreements | designer | protocol | fn `register` · sdk `buildProcessDesign`, `processDesignHashOf`, `KEY_REGISTRY_ABI` · route `/processes/designer` | `test/registries/KeyRegistryTest.t.sol`, `frontend/tests/e2e/permissionless-clause.devnet.spec.ts` · doc `docs-site/site/protocol/clauses.mdx` |
| withdraw a clause's stake | designer of record | protocol | fn `withdrawDeposit` · sdk `deriveClauseWithdrawGate` (`/derive`) · route `/clauses/register` | `test/registries/KeyRegistryTest.t.sol`, `sdk/tests/withdraw.test.ts`, `frontend/tests/e2e/clause-authoring.devnet.spec.ts` · doc `src/registries/KeyRegistry.sol` |
| withdraw a registered agreement's stake | designer of record | protocol | fn `withdrawDeposit` · sdk `deriveAgreementWithdrawGate` (`/derive`) · route `/processes/designer` | `test/registries/KeyRegistryTest.t.sol`, `sdk/tests/withdraw.test.ts`, `frontend/tests/components/RegisteredAgreementsReclaim.test.tsx` · doc `src/registries/KeyRegistry.sol` |
| withdraw an assembly's stake | designer of record | protocol | fn `withdrawDeposit` · sdk `deriveProcessWithdrawGate` (`/derive`) · route `/processes/designer/view` | `test/registries/KeyRegistryTest.t.sol`, `frontend/tests/e2e/assembly-withdraw.devnet.spec.ts` · doc `src/registries/KeyRegistry.sol` |
| bind an assembly | seller | protocol | fn `updateProfile` · sdk `checkSellerBindsProcess` · route `/members/processes` | `frontend/tests/lib/sellerBoundAssembly.test.tsx`, `frontend/tests/e2e/seller-binding.devnet.spec.ts` · doc `docs/OPEN_WORLD.md` |
| select a bound assembly and fill the fields left to the buyer | buyer | protocol | fn n/a, off-chain act · sdk `planProcessOrders`, `reconstructOrdersFromProcessDesign`, `instantiateRootAgreement` (`/agent`) · route `/s/view`, `/s/checkout` | `sdk/tests/reconstructOrders.test.ts`, `frontend/tests/lib/checkoutRequiredFills.test.ts`, `frontend/tests/e2e/checkout-assembly-choice.devnet.spec.ts` · doc `sdk/README.md` |
| request an offer from a seller over a coordination channel | buyer | runtime | fn n/a, off-chain act · sdk `buildQuoteRequest` (`/agent`), `requestQuotes` (`/agent`), `HttpChannel` (`/agent`), `CoordinationChannel` (`/agent`), `QuoteRequestTerms` (`/agent`) · route `/s/checkout` | `sdk/tests/dispatchRace.test.ts`, `sdk/tests/httpChannel.test.ts`, `frontend/tests/e2e/rfq-checkout.devnet.spec.ts` · doc `sdk/README.md` |
| sign a commitment | buyer | Core | fn `hashStruct` · sdk `buildCommitment`, `assertAgreementSignable`, `originateProcess` (`/agent`) · route `/s/checkout` | `test/core/kernel/Eip712ParityTest.t.sol`, `sdk/tests/commitments.test.ts`, `frontend/tests/e2e/sign-countersign.devnet.spec.ts` · doc `src/core/kernel/CommitmentTypes.sol` |
| counter-sign a commitment | seller | Core | fn `hashStruct` · sdk `makeSellerOfferHandler` (`/agent`), `verifyCommitmentSignature` · route `/orders` | `sdk/tests/originate.test.ts`, `sdk/tests/verifyCommitmentSignature.test.ts`, `frontend/tests/e2e/orders-accept.devnet.spec.ts` · doc `src/core/kernel/CommitmentTypes.sol` |
| approve the bond for each order: the buyer for all its orders, each seller for its own | buyer or seller | Core | fn n/a, an ERC-20 approve of the process's token · sdk `calculateRootApproval`, `calculateSubOrderApproval`, `assertApprovalCoversBond` · route `/s/checkout`, `/orders` | `sdk/tests/bonds.test.ts`, `frontend/tests/lib/useApproveThenAct.test.tsx` · doc `sdk/README.md` |
| commit | any wallet holding both signatures | Core | fn `commit` · sdk `commit` (`/agent`), `calculateBonds` · route `/orders` | `test/core/kernel/FigaroCoreTest.t.sol`, `sdk/tests/originate.test.ts`, `frontend/tests/e2e/orders-accept.devnet.spec.ts` · doc `src/core/kernel/FigaroCore.sol` |
| fund a bond from a token the party holds: any route, a wallet-side swap before commit or any swap-and-commit coordinator | buyer or seller | protocol | fn `swapAndCommit` · sdk `buildSwapWitnessTypedData` · route `/sign` | `test/composability/WitnessSwapAndCommitCoordinatorTest.t.sol`, `sdk/tests/swapFunding.test.ts`, `frontend/tests/e2e/swap-funded-checkout.devnet.spec.ts` · doc `src/composability/WitnessSwapAndCommitCoordinator.sol` |
| attest to a clause of the party's own order | buyer or seller of the order | Core | fn `attestAsSeller`, `attestAsBuyer` · sdk `attestAsSeller` (`/agent`), `attestAsBuyer` (`/agent`), `buildSignedClauseInclusionProof` · route `/orders/view` | `test/core/attestation/AttestationCoordinatorTest.t.sol`, `sdk/tests/attestation.test.ts`, `frontend/tests/e2e/permissionless-clause.devnet.spec.ts` · doc `src/core/attestation/AttestationCoordinator.sol` |
| resolve | buyer | Core | fn `resolveProcess` · sdk `executeAction` (`/agent`), `resolveProcess` (`/agent`), `calculateResolution` · route `/orders/view` | `test/core/kernel/FigaroCoreTest.t.sol`, `sdk/tests/autonomous.test.ts`, `sdk/tests/integration.test.ts` (needs a live Anvil; the SDK's chain selection runs it, in the Prover workflow), `frontend/tests/e2e/orders-accept.devnet.spec.ts` · doc `src/core/kernel/FigaroCore.sol` |
| submit a proved batch of commitments, attestations and resolutions | any wallet, each commit carrying both signatures, each attestation its party's and each resolution its buyer's authorization | Core | fn `settleBatch` · sdk `SequencerClient` (`/agent`), `hashResolveProcess` · route n/a, any wallet running a sequencer submits it | `test/core/verifier/FigaroBatchVerifierTest.t.sol`, `sdk/tests/batch-e2e.test.ts`, `frontend/tests/e2e/batch-events.devnet.spec.ts` · doc `docs/SCALING_STRATEGY.md` |
| count each seller of a resolved process, one count of its process design | any wallet | protocol | fn `recordUse` · sdk `recordProcessUsage` (`/agent`), `buildProcessUsageClaims` · route `/orders/view` | `test/rewards/UsageCounterTest.t.sol`, `sdk/tests/recordProcessUsage.test.ts`, `frontend/tests/lib/planUsageRecords.test.ts` · doc `docs/DESIGNER_REWARDS.md` |
| claim a designer reward | designer of record of a process design, a member | protocol | fn `claim`, `finalize` · sdk `computeRpgfAllocations`, `finalizeRpgfPeriods`, `RPGF_MINTER_ABI` · route `/rewards` | `test/rewards/RpgfMinterTest.t.sol`, `test/rewards/RpgfIntegrationTest.t.sol`, `frontend/tests/e2e/rpgf-rewards.devnet.spec.ts` · doc `docs/DESIGNER_REWARDS.md` |
| sell the data of a clause of a resolved process | any party of the resolved process, as seller of the sale | protocol | fn `commit` · sdk `fetchProcessesResolved`, `buildSignedClauseInclusionProof`, `readDataSources` · route `/members/processes`, `/members/catalog` | `sdk/tests/processesResolved.test.ts`, `frontend/tests/e2e/data-market.devnet.spec.ts`, `frontend/tests/e2e/data-purchase-ui.devnet.spec.ts` · doc `docs/DATA_LAYER.md` |
| hand sealed content to the counterparty | buyer or seller | runtime | fn n/a, off-chain act · sdk `generateOrderKeypair` (`/handoff`), `wrapWithSharedSecret` (`/handoff`) · route `/orders/view` | `sdk/tests/handoff.test.ts`, `frontend/tests/e2e/content-delivery.devnet.spec.ts` · doc `docs/DATA_LAYER.md` |
| compose a process with another contract on the chain: any contract, around commit or after resolution | buyer or seller | protocol | fn n/a, off-chain act · sdk `addressesFromDeploymentRecord`, `projectValueFlow` (`/derive`), `VenueEvent` (`/derive`) · route `/orders/view` | `sdk/tests/graphProjections.test.ts`, `frontend/tests/e2e/payout-routing.sepolia.spec.ts` · doc `docs/OPEN_WORLD.md` |
| bring the open data of a process to a forum: any forum | buyer or seller of the process | protocol | fn n/a, off-chain act · sdk `fetchAttestationRecords`, `fetchCoreEvents` · route `/evidence-display`, `/audit/view` | `frontend/tests/lib/processTimelineOutsideRpc.test.ts`, `frontend/tests/e2e/verification-coverage.devnet.spec.ts` · doc `docs/DATA_LAYER.md` |
| read the network | any wallet, or none | runtime | fn n/a, off-chain act · sdk `fetchCoreEvents`, `reconstruct`, `reconstructDiscovery` · route `/registries`, `/audit`, `/data/explore` | `sdk/tests/events.test.ts`, `sdk/tests/discovery.test.ts`, `frontend/tests/e2e/registries.devnet.spec.ts`, `frontend/tests/e2e/data-explore.devnet.spec.ts` · doc `docs/DATA_LAYER.md` |
| register the florin's minters, mint the genesis allocation and renounce | the deploying wallet, once at genesis | protocol | fn `registerMinter`, `mint`, `renounceDeployerMint` · sdk `FLORIN_TOKEN_ABI` · route n/a, a deploy act | `test/rewards/FlorinToken.t.sol`, `test/script/DeployWiringTest.t.sol` · doc `docs/FLORIN_TOKEN.md` |
