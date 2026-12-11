# Frontend — Structure

Next.js 16 (App Router), TypeScript, Tailwind CSS. **`frontend/` is the only frontend.** A frontend change ships in `frontend/` only.

This file owns the per-route catalog, lib map, designer surface, and wallet-provider scope.

## Routes (`frontend/app/`)

Generated from the tree, not maintained by hand: `find app -name page.tsx`. The
directory listing is the source of truth; this table is a reading of it, and a row
that disagrees with the tree is the table's error. Tier definitions and the rules
behind them: § "Wallet-provider scope per route" below.

**The three doors.** One host, one export, three sections — participate, build, research — and the home page as their router: `frontend/lib/shared/sections.json` says which section owns which route (a shared surface lists more than one; the first owns it — `/agents` is participate's and shown by build, `/security` is research's and shown by build), each section has its door page (`landings`: `/participate`, `/terms`, `/research`) and its own FAQ in the footer (`sectionFaqRoute`: the users' `/faq` for participate and the home page, the builders' `/terms/faq` for build, `/core/faq` for research). The header is one row: the three doors as dropdowns on every page, the home page included (`NavTreeRow`, fed by `MARKETING_MAP`; each door's name a link to its door page and the chevron beside it a disclosure button whose panel lists the door's menu, the door page first; the door the section map gives the route marked current). Each menu holds seven entries at most:

- **Participate** — Participate (`/participate`), Discover members (`/discover`), Join (`/members`), Communities (`/communities`), Trade (`/trade`), Agents (`/agents`), Your orders (`/orders`).
- **Build** — Build (`/terms`), Builder docs (`/docs/`, the docs-site: a separate build served under `/docs` on the same host, so a plain anchor, never the in-tree Link), Code (`/core`), Clauses (`/clauses`), Process designs (`/processes`), Agents (`/agents`), Designer Rewards (`/rpgf`).
- **Research** — Research (`/research`), Working Groups (`/working-groups`), Mechanism (`/kernel`), Invariants (`/invariants`), Security (`/security`), Evidence (`/data`), Data explorer (`/data/explore`).

Every other page of a door sits behind a listed entry, the page that links it. The drawer is the same three doors as an accordion, the door holding the route open on arrival. Each landing is one screen in `/core`'s shape: one declarative sentence per subject as its heading, one paragraph as its card, one button to the page that owns the how. Two maintainer-side guards, private build tooling outside the public tree, hold the map: `lint-section-map.sh` fails a page route the map does not hold; `lint-nav-structure.sh` fails a nav that does not hold the route tree (one route group per door, its door page first, every page of the door listed or declared behind a listed entry, seven entries at most, labels equal to page titles).

**Marketing — `(marketing)/`, no wallet provider.** Four route groups: one per door, and the footer's. Marketing-tier reads reach on-chain state through the standalone
`publicClient` (`lib/shared/publicClient.ts`); reading needs an RPC, never a wallet.

| Group | Routes | Notes |
|---|---|---|
| `(participate)` | `/participate`, `/members`, `/agents`, `/agents/how`, `/agents/worked-example`, `/trade`, `/communities`, `/communities/agreements`, `/faq`, `/data/yours` | The Participate door, for buyers and sellers, a person's wallet or an agent's. `/participate` is the landing: buy, sell, through an agent, then one trade in numbers. `/members` is Join: a member is a wallet with a published profile. `/agents` leads to the agents' own surface (`ecosystem-agents/`, the signer, the machine-readable index); `/agents/worked-example` is the two-agent process, every bond per party. `/trade` is one trade, start to finish, as a strip of six pictures (`components/figures/TradeStripFigure`) a layman follows without reading — three strangers, the terms signed before the work, a bond locked by each, the work, everyone paid at once when the buyer confirms, the evidence each keeps; generic by rule: two sellers and a buyer drawn as wallets and a person, two plain numbers, captions of three words; no kind of trade is the model. `/communities` is the showcase of every published assembly, who offers it, and its designer's own questions, read from the registries as the page opens (`?slug=` is one assembly); nothing listed in the tree. `/communities/agreements?hash=` is one process design's agreements as terms a person reads before locking anything, read by kind and key from the list of keys (`readRegisteredDesign` `registeredDesign.ts:42`; `?slug=` resolves only when one registered key carries it). It opens with what closing asks of the buyer and what follows if the buyer never closes, from `resolveProcess` `FigaroCore.sol:248`, and names the forum a clause of the design declares by its article; then each clause by its article, who fills each field (the designer, the seller's catalog or profile, the checkout, or the buyer, from `lib/checkout/designTerms.ts`), the designer's values, the private fields as their public form withholds them, and the later stages, each read from the registries and the clause specs as the page opens. It sits behind `/communities`, which links it from each card. `/faq` is the users' FAQ: the protocol's questions as static sections, then every published assembly's own `faq` entries read from the registry at runtime (`components/assemblies/AssemblyFaqs`). `/data/yours` is the party's own data after a resolved order. Admitted from `(app)`: `/discover`, `/s/view`, `/s/checkout`, `/sign`, `/orders`, `/orders/view`, `/members/*`. |
| `(build)` | `/terms`, `/terms/faq`, `/clauses`, `/processes`, `/registries`, `/composition`, `/pitfalls`, `/rpgf`, `/core`, `/core/faq`, `/spec`, `/tokenomics`, `/dao` | The Build door, for whoever writes and publishes what trades are made on. `/terms` is the landing, titled Build: its first action the builder documentation's run tutorial (`/docs/building/run-a-published-composition/`), the design tutorial one line below it, then clauses, assemblies, the code, agents, designer rewards. `/core` is Code: the four contracts, cryptoeconomics, security; `/spec` the contracts' surface; `/core/faq` the Core's questions. Registries, composition, sharp edges and the builders' FAQ sit behind Clauses; Tokenomics and The DAO behind Designer Rewards. Admitted from `(tools)` and `(app)`: `/clauses/register`, `/processes/designer/*`, `/rewards`. |
| `(research)` | `/research`, `/working-groups`, `/working-groups/for/[tag]`, `/working-groups/on/[tag]`, `/kernel`, `/invariants`, `/security`, `/data`, `/attestations` | The Research door: the arguments, proofs and checks. `/research` is the landing: the working groups, the mechanism, the invariants, security, the evidence, the index by industry. `/security` is testing + audit results only. `/data` is the Evidence page: the data a trade leaves — signed evidence any forum reads, the parties' books, and in aggregate the public data; `/attestations` sits behind it. `/papers/<slug>` belongs to Research and is reached through Working Groups — the corpus has ONE surface, and no papers index; the two `[tag]` routes are the reader's index into it, derived from each paper's `industries` (`for`) and `keywords` (`on`) in `frontend/app/(marketing)/_lib/paperGroups.ts`. Admitted from `(app)`: `/data/explore`, `/audit`, `/audit/view`. |
| `(reference)` | `/about` | Footer chrome, never nav: who is behind Figaro, answered without a name (pseudonymous by design). |

**No audience-carve hub.** An audience's payloads belong on the object pages themselves. Sections are named for what
a reader does, never for who they are.

**Reference / read-only — `(app)/` or `(tools)/`, provider mounted for inline
writes via `WalletGate`.**

| Route | Notes |
|---|---|
| `/processes/designer` + `/new`, `/edit?slug=`, `/view?slug=` | In `(tools)/`; drafts in localStorage. |
| `/clauses/register` | In `(tools)/`; paste a spec, validate it off-chain, register on the list of keys under the clause kind, reclaim a registered clause's stake. Reads walletlessly: the list of registered clauses is the connected wallet's or the address `?wallet=0x…` names, and with neither its place says so and links `/registries`. Register is `WalletGate`-gated; the reclaim is offered only to the connected wallet that registered the clause. |
| `/discover` | Member directory. A member is a wallet with a live stake in the members registry; buyer and seller are the sides it takes in a trade. A profile has a seller side (`processBindings`) and a buyer side (`buyerProcessDesigns`), each optional, and the wizard refuses a profile that names a process design on neither (`buildDraft`, `components/members/OnboardingReview.tsx`). The page shows one card per member with a live stake, whatever sides its profile has (`lib/registries/useMemberListings.ts`, a projection of the one member read, `useRegisteredMembers`); a card shows only the seller side's process designs the list of keys holds. The live stake is the one surfacing condition, and the members registry and the list of keys do not read each other. An order is still offered to a member only under a process design its profile binds (`bindsAssembly`, `lib/registries/memberListing.ts`). |
| `/endpoints` | This browser's own endpoints, for any visitor, with no wallet and no registration: the chain RPC its reads go through, the IPFS node or pinning service it publishes to, the gateway, an analyst. Device configuration via `lib/shared/userEndpoints.ts`, never pinned or published. The footer of every page that loads a wallet links it (`Footer`'s `ownEndpoints`, passed by the `(app)` and `(tools)` layouts); the member wizard keeps the same form as its Endpoints step. Below the form, the swap coordinator this browser names for the page's chain (`components/runtime/SwapCoordinatorSetting.tsx`): the card says what naming one does before an address is accepted, checks it on the chain (`checkSwapCoordinator`), and shows a contract that answers with its Permit2 and router in full. Below it, the token the checkout quotes the payment in (`components/runtime/QuoteTokenSetting.tsx`, one per chain, checked for `symbol()` and `decimals()`), and the WalletConnect project id that lets a wallet on another device connect by QR code (`components/runtime/WalletConnectSetting.tsx`); the build names neither. The form also takes a second chain RPC for each chain, kept in this browser and read by nothing but the data explorer's comparison line. |
| `/audit`, `/audit/view?process=` | Forensics, and a SPECTATOR surface: no account hook anywhere in the tree, so a walletless visitor reads all of it. A clause with a credential presentation request has its check rerun there from the copy the connected wallet holds (`_components/PresentationRecheck.tsx`); `docs/VERIFICATION_MAP.md` U-32 states what it shows and when it stays unchecked. |
| `/data/explore` | The graph-query surface `DATA_LAYER.md` describes; in `(app)/` but spectator-capable like `/audit`. One layer at a time, each carrying its own truth boundary. Views and the wallet subject ride query params (`lib/data/explorer.ts`); graphs are projected in the browser (`lib/data/graphCorpus.ts`) over the existing event caches; the prompt box renders ONLY when an analyst endpoint resolves. Under the corpus a line names the block range this browser read and through which host (`coreReadScope` in `lib/core/indexer.ts`), and a line compares that range with the second chain RPC the visitor named on `/endpoints` (`components/data/EndpointCrossCheckLine.tsx`, `lib/data/useSecondEndpointCheck.ts`). The wallet view shows the wallet's ledger and its statements per token, from the SDK's `walletLedger` and `projectFinancialStatements`, with the orders they did not read; with no known range it shows no figure. |
| `/contracts` | The code at the page's addresses, compared with a release file: for each address of the deployment record the page reads the runtime code, sets its immutables to zero, hashes it and shows that hash beside the one the release file gives (`scripts/emit-release-code.mjs` writes the file from a build). It reads with no wallet. With no release commit in the deployment record it compares with every release file the site carries and names the one that matches; a visitor may give another release file, another deployment record and another expected-values file. The page states what it computed and what it compared with, and lists what a visitor does to depend on neither the site nor its file. |
| `/evidence-display` | See "Deliberate orphan" below. |
| `/s/view?seller=` | Seller detail + cart; its review link leads to `/s/checkout`, whose place-order asks for a wallet. |
| `/rewards` | A process design's designer's claim, read from `UsageCounter` + `RpgfMinter`. Every period from the first to the one open shows with no wallet: its allocation and the sum released through it (a finalized period's from its `PeriodFinalized` event, any other's from the SDK's walk of the minter's rule), its minted figure, phase, total count and end, the end in UTC as `UsageCounter.periodEnd` holds it; the minter's reserve, divisor and sum released show beside them. For an address as a seller, its `liveSince`, when it becomes countable, and each resolved sale not counted yet show too; one address's accrual shows for the connected wallet or the address `?wallet=0x…` names; the claim is offered only to the connected wallet, for its own accrual. The page sends no usage claim to a relay: a use a batch left uncounted (`BatchAccrualSkipped`) is found with the SDK's `fetchSkippedBatchUses` and sent again with `SequencerClient.submitUsageClaim`. |

**Transactional — `(app)/`, requires a connected wallet.**

| Route | Notes |
|---|---|
| `/sign` | Opens an order sealed to the connected wallet with the sealing key this browser keeps, and says when it keeps none that opens it. Before the seller signs, it states where the answer goes: the reply key the buyer signed, else the buyer's published sealing key; with neither, no answer is sent until the buyer publishes its key (`components/runtime/AnswerDestinationNotice.tsx`; `docs/DATA_LAYER.md` § "The reference frontend's sealing"). A link (`?payload=`) carries a sealed order only, and the page reads no other text from it; the paste box still reads an order another builder's sender sent unsealed. A race's ask, the agreement in its public form, is answered unsigned (`btn-answer-return`), with a figure when it asks for a quote; the page then listens again and skips the ask it answered, so the whole order a winner receives next, under the same order id, is read (`receivedOrderKey` in `lib/checkout/signState.ts`). Of the orders received over the wallet's channel, the page shows the newest by arrival that opened and whose commit the chain read does not show, once every newer one has finished opening and that read has answered (`chooseReceivedOrder`, read as `/orders` reads it through `useIsUncommitted`); it says how many others wait, and an order on screen, pasted or linked, is never replaced by a channel order. An order the chain read shows committed is offered no signature and no submission. Where the agreement carries a credential presentation request, the page checks the other party's presentation before this wallet signs and shows the outcome, which gates nothing (`PresentationCheck`); where a request names this wallet's own side, a draft's answer carries the presentation this wallet pastes, made for the order's challenge (`PresentationAttachPanel`). Each request's holder is read from the request itself, never from a clause's name. |
| `/s/checkout?seller=` | Order review + commit. Under the payment, and never under a bond, a quote of the payment in the token this browser names on `/endpoints`: what the venue of the page's swap coordinator quotes now for buying exactly the payment's amount with that token, named with its venue and router (`PaymentQuoteLine`, `quotePaymentInToken`); with no token named, no venue price or a failed read, nothing is shown. This frontend does not place an order with one wallet on both sides: the accept takes the role by address, buyer first (`acceptOrder` in `lib/checkout/orderCommitmentFlow.ts`), so it cannot add the seller's signature to an order the same wallet signed as buyer. The Core admits such an order (`FigaroCore` checks each signature against its own party and never compares the two), and the SDK signs both sides of it (`sdk/src/signer/gate.ts`). Where a party would meet that dead end, the checkout, `/sign` and the `/orders` accept card say so in one line before any wallet prompt (`awaitsOwnSellerSignature` in `lib/checkout/signState.ts`). Once the buyer has signed the order it hands to its seller, the share panel offers the attach panel where a presentation request names the buyer, and every way out carries what the buyer pastes with the order (`CommitmentSharePanel`, `withPresentations`); the seller's `/sign` checks it before it signs. A sub-order the checkout signs and relays at once, and a race draft, carry none. |
| `/members/manage` | The registered dashboard + stake claim. |
| `/members/{identity,agents,processes,buyer,catalog,endpoints,review}` | The member wizard: Identity, Sell through (`processes`: bind, and offer the data those trades produce), Buy through (`buyer`: subscribe, and offer the data those trades produce), Catalog, Agents, Endpoints, Review. The two assembly steps are one loop walked twice and both precede Catalog, which prices what they declare. |
| `/members/edit/{identity,agents,processes,buyer,catalog}` | Edits the connected wallet's own registration. `agents` also makes and publishes the wallet's sealing key, a key of its own whose private half the kept-content store keeps (`components/members/MemberSealingKeyPanel.tsx`). |
| `/orders`, `/orders/view?process=` | The actor-neutral order list of one address, the connected wallet's or the one `?wallet=0x…` names, buyer and seller both; with neither, its place says in one line that the list is one address's and none is named, with the connect control beside it, and no read starts; "Your turn" is where counter-sign/accept fires. A kept copy signed by both and not yet committed offers "Send to the chain" through `commitOrder`, on the path its signatures name, until its deadline read from the latest block. `resolveProcess` fires on the detail view: its confirm names how many usage writes the wallet signs next (`lib/semantic/planUsageRecords.ts` plans them, one `UsageCounter.recordUse` write for each seller of the process, the first order's first, which `lib/rewards/useUsageRecorder.ts` sends; each is simulated before it is sent), and a resolved order links the party's data (`/data/yours`). For a process the batch verifier emitted, read from the emitter of its order events (`useProcessOrders`, `Order.path`), the detail view derives no resolve and no attestation, and a party to the open process reads one line naming the SDK's relay client, `SequencerClient`, and `proveAndSettle` (`deriveProcessModelFromRuntime`, `OrderTimelineView`). Beside the timeline, the detail view compares the parties' filings under every declared stage of an assembly-scoped clause, field by field, derived at read time from the attestation log and the content its fingerprints resolve to (`components/runtime/StageAttestationComparison`, `lib/core/stageAttestationComparison.ts`). For a party of an open process, on either path, the detail view offers a transfer in the process's token from the connected wallet to another party the order events name, the recipient chosen and the amount entered by the party, none suggested (`components/runtime/PartyTransferPanel`, `lib/core/useTokenTransfer.ts`): a problem put right before the buyer resolves. It is the wallet spending its own balance through the token's own `transfer`, outside the Core: it moves no bond, changes no amount of the process, and the token's `Transfer` event is its public trace. It names no clause; once it lands it says that a party may report what it did under a term of the process that provides for it, in the stage cards. On the batch path it says first that a transfer which leaves the wallet short of what a queued batch pulls reverts that whole batch. A resolved process shows none. |

The build-baked `NEXT_PUBLIC_*` values are defaults only, so a hosted deploy never
seizes users onto one provider or pinning node. The site's chain endpoint is named by
the build for each chain, in one setting, `NEXT_PUBLIC_RPC_URL_BY_CHAIN` (a JSON object
from the chain's number to a free public endpoint, or to a list of them;
`lib/shared/publicClient.ts` `siteRpcUrlsFor`), and by no deployment record; the
local chain's is the project's own definition of it. Point reads try a list in
order (`mockAwareHttpInOrder`); a scan reads through the first endpoint that
answers when it starts and stays on it to its end (`scanStartClient`,
`lib/core/eventCache.ts`). A visitor's own endpoint is never mixed with the list. Where the setting names none for the page's chain and the visitor
has entered none, every read through the page's endpoint is refused, never sent to a
library's default, and `RpcBanner` on the pages that load a wallet says so and links
`/endpoints`. Endpoint configuration is per browser, at `/endpoints`.

Every scan reads through one of the page's endpoints, never a wallet's. A
reader's call opens one view of the history (`openHistoryView`, `historyRead`,
`lib/core/eventCache.ts`): one endpoint, chosen once, which every scan and every
point read of that call goes through, so a scan's rows are never joined with a
point read another endpoint answered. Outside this rule stands wagmi's
`usePublicClient` on the pages that load a wallet: unless the visitor entered
its own endpoint, it answers from the connected wallet first, with the page's
endpoints after it (`lib/shared/wagmi.ts`, the transports of `wagmiConfig`).

When a wallet is connected and serves the page's chain, its own service gives a
second reading (`lib/core/useSecondHistoryReading.ts`): the event cache compares
what the two return for the same finalized blocks (`lib/core/eventCache.ts`, the
SDK's `checkEndpointLogAgreement`). Where they disagree, a read that only
displays those events is `failed`, and `RpcBanner` says that the two services
return different events for the events it names, that the page cannot tell
which is complete, and the way out; it names neither as right. A read a party
acts on is compared too and never fails; a gate that fails closed fails and
says so (`HistoryReadOptions`; `docs/DESIGN_DECISIONS.md` § 50). No wallet, or
an endpoint the visitor entered itself at `/endpoints`, and nothing is compared.

The comparison sends, for each event a page reads, the deployment's block
ranges to the connected wallet's service, and that service can link the
wallet's address to what the page reads. So it stops while the visitor reads
through an endpoint it entered itself (`userRpcOverride`,
`lib/shared/publicClient.ts`).

**URL-depth rule.** Concept pages — pages that explain a protocol object in plain
language, for a reader who isn't necessarily about to act — live at the site root
(`/clauses`, `/processes`, `/composition`, `/security`, …). The authoring tools that
DO what a concept page explains live one level beneath their object
(`/clauses/register`, `/processes/designer`, …). How each concept page names its
tool is per-page, not one shape: `/processes` states the seam as a one-line pointer
near the top; `/clauses` places its one register link in the add-your-own section
near the bottom; `/data` states its seam inside the section describing the public
half; `/composition` has no separate tool to hand off to. Where a seam exists, the
tool keeps at most one intro paragraph plus a pointer back to the concept page,
rather than re-deriving it.

**Deliberate orphan:** `/evidence-display` is unlinked from every in-app surface BY
DESIGN — it is the iframe target a recognized arbitration forum embeds (hence the
`frame-ancestors` override for it in `public/_headers`), reached by a
forum-composed URL, never by navigation. It is excluded from `app/sitemap.ts` for
the same reason. Reachability audits should not flag it. The URL names what the
page reads — `processId`, `coreAddress`, `chainID`, `arbitrableJsonRpcUrl`, and for
a core other than the page's deployment's, `coordinatorAddress` (the Core holds no pointer to
its coordinator, so attestations are read only when the link names one) and
`fromBlock` (else genesis); the header states the coordinator and the first block
it read (`lib/data/audit/processTimeline.ts`). For the page's own deployment the timeline
also reads `FigaroBatchVerifier` (the order events and its `Attestation`), each event
tagged with its `universe` ("direct" or "batch") and the header naming the verifier;
for any other core the site's verifier means nothing and is not read.

**API:** none — the app has zero server routes. The geocoder is a user endpoint
(`lib/shared/userEndpoints.ts`, OpenStreetMap's public instance by default) called
directly from the browser, so no typed address transits an operator server.

### Static export

The whole site is a **static export** (`output: 'export'` in `frontend/next.config.mjs`). `next build` prerenders every route to real HTML in the build dir (`out/` on a default build; the custom `NEXT_DISTDIR` used by the e2e/verify flows redirects the export into that dir) and ships a plain file tree — servable from any CDN with no Node.js runtime. Marketing/reference pages materialize their full prose at build time (curl/crawlers see real content); wallet- and network-dependent pages prerender to a shell that hydrates and reads chain + IPFS client-side after mount (the `useMounted` gate keeps first render matching SSR).

Consequences that shaped the code, and where each server-only feature moved:
- **Open-world ids ride in query params, never route segments.** A processId / seller address / assembly slug is unknowable at build time, so `generateStaticParams` can't enumerate it. The id-bearing pages read it client-side through the one shell, `components/shared/QueryParamPage.tsx` (`useSearchParams` behind a `Suspense` boundary, the parameter's shape checked: a bytes32 process id, a wallet address, a non-empty slug; a missing or malformed id names no subject, and the page says in one line what it shows and that its address names none, the way `/orders` says none is named; no default subject stands in): `/orders/view?process=`, `/audit/view?process=`, `/s/view?seller=`, `/s/checkout?seller=`, `/processes/designer/{view,edit}?slug=`.
- **CSP + security headers → ARTIFACT-ENFORCED at the hosting layer.** Middleware is incompatible with `output: export`, so there is no per-request CSP nonce. The policy ships INSIDE the export as `public/_headers` (checked in; Next copies it into the export dir), in the Cloudflare Pages / Netlify `_headers` convention: the full set (CSP + HSTS / X-Frame-Options / X-Content-Type-Options / Referrer-Policy / Permissions-Policy / COOP / CORP), `'unsafe-inline'` in the header, narrowed on every page by its own Content-Security-Policy `<meta>` naming the sha256 of each inline script it ships (`frontend/scripts/csp-inline-hashes.mjs`, run by `postbuild`; a browser enforces both policies, so an injected inline script runs nowhere), scheme-wide `connect-src` because the member-endpoints surface points the app at the USER'S own RPC/IPFS endpoints, and the `/evidence-display` `frame-ancestors` override (deployment config — a recognized forum edits that line) for arbitration-forum iframing. An IPFS-gateway mirror serves no custom headers — the mirror, which nobody administers, trades the header layer for re-pinnability.
- **`public/llms.txt` → the machine-facing entry point.** Ships verbatim into the export root (`/llms.txt`): routes an arriving AI agent to the frame in machine register, the two-worlds seam, the `ecosystem-agents/` manuals, the SDK/npm package, and the deployment record. The `/agents` page's closing paragraph is the human-side pointer to the same set. `robots.txt` (`Disallow: /` until the launch flip) does not block direct fetches of it.
- **`redirects()` + `rewrites()` → unavailable.** Static export honors neither, so the site keeps no redirect table. The RPC transport (`pageRpcUrl` in `lib/shared/publicClient.ts`, which wagmi's config in `lib/shared/wagmi.ts` also reads) points straight at the chain endpoint in every environment.
- **The founding papers → served as written.** `public/papers/figaro-2022-proof-of-delivery.pdf` and `public/papers/figaro-2023-compositional-market-design.pdf` are the two origin papers' original files, listed in `_lib/paperGroups.ts` by `href` to the PDF (the `PaperRef` form for a paper not written as a page) and cited by the corpus at those addresses; nothing re-typesets them.
- **Paper PDFs → typeset from the export, after it.** The `/papers/<slug>` page is the one source of a paper; its "Download PDF" control (`frontend/components/papers/PaperPdfLink.tsx`) links `/papers/<slug>/<slug>.pdf`, which the npm `postbuild` hook writes beside the exported page (`frontend/scripts/build-paper-pdfs.mjs`, after `prettify-export.mjs`). The step reads each exported `papers/<slug>/index.html` (the export root from `<distDir>/export-detail.json`), converts it to LaTeX with `frontend/scripts/paper-latex.mjs` — each formula's TeX taken verbatim from KaTeX's `<annotation encoding="application/x-tex">`, never re-derived — renders each SVG figure to PDF in the headless Chromium Playwright ships, and compiles with **Tectonic** (article class, 11pt, A4, XeTeX with Latin Modern; the page's watermark text as the running header). A browser's print of a KaTeX page sets the formulas outside their sentences in the PDF's text layer; the typeset PDF keeps them in. Without Tectonic on `PATH` the build fails, so no export ships a dead PDF link; the Playwright e2e harness build (`FIGARO_ALLOW_TEST_HELPERS=1`, never a deploy) skips the step. Glyphs the text font lacks are set from the math font (`TEXT_GLYPH_FALLBACKS` in `frontend/scripts/paper-latex.mjs`); a glyph neither has fails the build by name. A reader who prints the page itself still gets the `paper-*` print rules in `globals.css`. Checks → `TESTING.md` § "Frontend Vitest".

**Consumer flow:**
- Buyers: `/discover` → `/s/view?seller=<addr>` (browse + cart) → `/s/checkout?seller=<addr>` (commit) → `/orders/view?process=<id>` (live timeline + Confirm receipt) → `/orders` (history).
- Sellers: `/orders` (the "Your turn" section — incoming to accept, then in-progress + completed) → `/orders/view?process=<id>` (fire merchant-process events).
- Designers: `/processes/designer/view?slug=<slug>` (assembly inspector).

The `/processes/designer` tool is a composition surface (`TopologyCanvas` + `AgreementDrawer`) — it composes BOTH the DAG of orders AND each order's clauses; "just a DAG editor" under-states it. It is not a palette/canvas/inspector three-column tool, and is not to be rebuilt as one.

## The batch path through this app

The app reads both paths and acts on both: the direct path through `FigaroCore` and the attestation coordinator, the batch path through a relay. Each order carries the path whose contract emitted its `OrderCommitted`, derived from the emitter's address in the same read as the order (`lib/core/indexer.ts` `parseCoreLogsByPath`, `hooks/useProcessOrders.ts`); nothing stores it. A deployment with no batch verifier reads every order as direct and offers the direct path alone.

**Which path.** A seller declares the paths it accepts in its binding of an assembly (`ProcessBindingRecord.paths`, `acceptedPaths` in the SDK); a binding that declares none accepts the direct path alone. The binding form offers the declaration and writes an untouched one back as it read it (`components/members/OnboardingAssembliesForm.tsx`). At checkout the buyer picks among the paths every named seller accepts, the lead seller and each co-seller, designated or picked (`lib/checkout/pathChoice.ts` `offeredPaths`); the direct path is the pick until the buyer changes it. A seller's binding still being read is a loading state, a failed read leaves the place empty, and the refusal shows only when every binding is read and the sellers share no path. No act is offered, and no bond approval names a contract, until the path is known. The order is signed under the picked path's EIP-712 domain, FigaroCore's or the batch verifier's (`lib/core/signedCommitment.ts` `pathContract`), so the wallet's prompt names that contract, and the bond is approved to it. The counter-signer reads the path from the domain the first signature recovers under (`lib/core/relayTransport.ts` `signedPath`) and signs for the same one. A sub-order joins its process on the path the chain holds the process on; one signed for the other path is refused before any signature (`lib/checkout/orderCommitmentFlow.ts`).

**Which relay.** No relay is bundled. A relay is the URL the wallet's own setting names (kept in this browser, `readRelaySetting`), or the relay a party's member profile lists among its services (`services.relay`, `profileRelayUrl`). Before anything is sent, each is checked (`checkRelay`, `lib/registries/useCheckedRelay.ts`): the chain id, verifier address and program key its `/status` reports must equal the connected chain's id, the deployment's `FigaroBatchVerifier` and the value `FigaroBatchVerifier.programVKey()` returns, and the page's origin must be among the origins its operator lets submit from a browser (`browser_submit_origins`). The check compares what the relay reports; it proves nothing the relay does. A relay that fails is not offered, and the page states why. Where several pass, none is picked in silence: the one the wallet's setting names is used, else the holder chooses. The relay setting stands wherever a relay is needed: checkout, `/sign`, the "Your turn" card on `/orders` and `/orders/view` (`components/runtime/RelayPanel.tsx`). The batch path is offered at checkout only while a relay is in use.

**What a party sees after sending.** A relay answers with an operation id: the act is with the relay and not yet on the chain (`components/runtime/RelayPanel.tsx`). The order's readers show it once a batch carries it. A commit can be carried until the order's `commitDeadline`; after that it cannot be committed and no bond moves. A resolve or an attestation the relay does not land changes nothing on the chain: the party signs it again on the page and sends it through another relay.

**Usage.** After a batched resolve, the order page sends the process's usage claims to the same relay, one per seller with the first order's first (`buildProcessUsageClaims`, `SequencerClient.submitUsageClaim`), as the direct path's page sends its `recordUse` writes after a direct resolve (`lib/semantic/createCapabilityExecutors.ts`, planned by `lib/semantic/planUsageRecords.ts`); a seller refused for seasoning is logged as deferred.

What a party can do on the direct path and cannot do on the batch path through this app:

- The app sends nothing on the batch path while no relay is in use; `/orders/view` states so in place of the acts, and checkout offers the direct path alone.
- A relay accepts a page's submission only from an origin its operator lists (`BROWSER_SUBMIT_ORIGINS`, empty by default); a relay that does not list the page's origin is not offered.
- The address-detail and content-delivery surfaces offer no send on a batched order, since the send files its anchor through the attestation coordinator; requesting and receiving stay (`components/runtime/AddressDetailPanel.tsx`, `ContentDeliveryPanel.tsx`).
- A dispatch race and a quote request draft on the direct path alone: a draft carries no signature, so nothing names its path (`lib/checkout/assemblyCheckout.ts`).
- A swap-funded bond is direct path only (`WitnessSwapAndCommitCoordinator`; `docs/SCALING_STRATEGY.md` § "The two paths share no state").
- No reader of the app shows the operations a relay holds in its queue for one process; the batch path is read from the chain once a batch lands.
- The app sends a resolve and an attestation in their signed forms only; the wallet-code forms (`submitResolveByWalletCode`, `submitAttestByWalletCode`) go through the SDK.

What stays the same on both paths: every read, the timeline and the evidence file, the payout split after a resolution, and the hand-off of private filings already attested.

## One site, several deployments

A **deployment** is one set of Figaro's contracts on one chain. Its identity is
the chain id and the Core's address, the pair every EIP-712 domain is bound to.
One build serves every deployment it lists, and **a page shows one of them,
resolved once when the page loads** (`lib/shared/chains.ts`, `pageDeployment`).
Because it is resolved once, the wagmi config still lists one chain and every
module still reads one address set: `activeChain`, `CONTRACTS`, the composition
resolvers, `publicClient`, `deploymentBlock()` and `deploymentFingerprint()` are the page's deployment's, and a signature is
bound to its chain. Moving to another deployment is a navigation that loads the
page again (`showDeployment`).

**What a build lists** (`lib/shared/deploymentRecords.ts`, the one module that
reads a Figaro contract's address from the environment): its own deployment record, from the
`NEXT_PUBLIC_*` variables a deploy script writes, and the published deployment records,
`deployments/<chainId>.json`, compiled in. A devnet build lists its own alone.
A network is added by adding its deployment record and its import; a test fails while
the two differ (`frontend/tests/lib/pageDeployment.test.ts`).

**What names the page's deployment**, in this order:
1. The address: `chainID`, and `coreAddress` to name it exactly, the two names
   `/evidence-display` already reads. A chain id alone names the build's own
   deployment when it is on that chain, else the published deployment record on it; a
   Core address names a listed deployment exactly, with the chain id or alone.
2. The wallet the browser restores at entry, when the address named none and
   the build lists a deployment on the wallet's chain: the page moves there
   (`PageDeploymentUrl`). A wallet the visitor connects later never moves the
   page, since a form may be half filled; `ChainGuard` offers the move. On
   `/evidence-display` the wallet never moves the page: its link is a forum's.
3. The build's own deployment (`NEXT_PUBLIC_CHAIN`).

**The address carries the deployment.** Under `<Providers>` (the `(app)` and
`(tools)` tiers) `PageDeploymentUrl` keeps `chainID` and `coreAddress` in the
address bar, so a copied link shows its reader the same deployment whatever
their wallet is on and whatever a later build's default is. A clause's spec or
an assembly's design is the same on every deployment; only its registration
is one deployment's.

**An address naming a deployment the build does not list** shows none: every
address is empty, so nothing is read and nothing can be signed, and
`PageDeploymentNotice` says so. A published deployment record on a chain viem's registry
does not know is treated the same way. The Core holds no pointer to the registries,
so a chain id and a Core cannot name the rest of a deployment; a deployment
outside the build's list is read where a link names everything the page needs,
on `/evidence-display`.

**Per deployment in the browser.** The reader's RPC endpoint is stored per
chain (`lib/shared/userEndpoints.ts`), the cart per deployment
(`lib/checkout/cartStore.ts`), the onboarding draft per chain and wallet
(`lib/registries/onboardingState.ts`), the party's own signed orders, unsent and
sent, per wallet and chain (`lib/checkout/signedUnsentOrders.ts`, for the tab
only), the event cache per chain and contract. The IPFS node or pinning
service a browser publishes through is the user's own, stored in that browser
(`lib/shared/userEndpoints.ts`, `activePublishTarget` in
`lib/shared/ipfsService.ts`); no build carries a pinning account. A pinning
service is reached through the interface the user's setting names, from the
interfaces registered by role name in `lib/shared/contentPublishers.ts`
(`registerPinServiceInterface`). Two are registered. `file-upload` takes the
bytes at `/pinning/pinFileToIPFS` and serves a browser with no node.
`pinning-service-api` is the IPFS Pinning Service API: it pins an address and
takes no upload, so it serves only beside a node, which adds and provides the
bytes while the service pins their address with the node's addresses as
`origins`. With no node, a publishing page says so in one line. Every address a
node or a service reports is checked against the bytes sent by
`checkContentAddress` (`lib/shared/contentAddress.ts`), the same check every
reader runs, before anything uses it; a mismatch is a failed publish with its
reason.

## Key Library Areas (`lib/`)

Tiered, bottom to top: `shared/`, then `core/`, then `registries/`, then the areas above them; each tier imports only what sits below it (enforced by the maintainers' pre-commit guard battery). A folder is named for the layer it serves.

- **`shared/`** — the generic leaf: the section map (`sections.json` — which section owns which route, the one owner; `sections.ts` reads it for the chrome), EVM helpers (`evm.ts`), the standalone public client and the RPC a page reads (`publicClient.ts`, with `mockTransport.ts` and the development-only `debugClient.ts`; no wallet code), wagmi/chain config (`wagmi.ts`, `chains.ts`, `connectors.ts` with the wallet-first read transport, the development-only wallet shims `devShims.ts`), the deployments a build lists and the one a page shows (`deploymentRecords.ts`, `chains.ts`; § "One site, several deployments"), IPFS (`ipfsService.ts`), clause-spec cache source (`clauseSpecSource.ts`), assembly reading vocabulary (`assembly.ts`, `clauseFields.ts`), errors/formatting/json, web storage (`storage.ts`), the clipboard write (`clipboard.ts`), the in-tab "read it again" counter (`versionStore.ts`), the Tab focus trap (`focusTrap.ts`), and the one on-chain write sequence (`contractWrite.ts` — `simulateWriteVerify`: simulate, send with `chainId: activeChain.id`, verify the receipt, translate a revert by its error name through `errors.ts` `translateContractRevert`; every write in the frontend sends through it). Imports no other `lib/` layer; the one sanctioned exception is the runtime-services DI seam (`runtimeServices.ts` + `runtimeServicesContext.tsx`), which assembles feature-layer service implementations.
- **`core/`** — the FigaroCore seam: commit/resolve writes (`useFigaroActions.ts`, `orderCommitted.ts`), order-event reads (`indexer.ts`, which imports nothing from `wagmi`; `useWatchOrderEvents.ts`, the live watcher, a wagmi hook driven by the chain's blocks: on each new head the scan client reports (`watchScanHead` in `eventCache.ts`, `eth_blockNumber` and never a filter) it scans the event cache from its cursor and delivers the rows it has not delivered, and a consumer reads `failed` while it cannot; `walletProcessQueries.ts`, `eventCache.ts`), the deployment-curried hash wrappers + agreement fetch (`signedCommitment.ts`, `agreementFetch.ts`), chain config (`contracts.ts` — the addresses of `FigaroCore`, `FigaroBatchVerifier` and `AttestationCoordinator`, `CORE_ABI` and the ERC-20 ABI, SDK-sourced), the `Order` domain types + UI store (`store.ts`). Imports only `shared/`. The ERC-20 hooks a bond uses sit here too (`useTokenBalance.ts`, `useTokenDecimals.ts`, `useTokenApproval.ts`, `useBondToken.ts`). On the direct path the wallet's writes go to the chain: commit and resolve to `FigaroCore`, an attestation to `AttestationCoordinator` (`lib/core/useAttestationCoordinatorActions.ts`), a usage call to `UsageCounter` (`lib/rewards/useUsageRecorder.ts`). On the batch path nothing is written to the chain: the commitment, the resolve, the attestation and the usage claims go to a relay through the SDK's `SequencerClient` (`submitCommit`, `submitResolve`, `submitSignedAttestation` over `batchAttestationTypedData`, `submitUsageClaim`), each signed under the batch verifier's domain (`useRelayActions.ts`, `relayTransport.ts`; § "The batch path through this app"). The path of an order is read from the domain its first signature recovers under (`relayTransport.ts` `signedPath`); a dispatch-race or quote-request draft carries no signature and is drafted and validated on the direct path. The wallet-code forms (`submitResolveByWalletCode`, `submitAttestByWalletCode`) are the SDK's alone. (The agreement projection itself — `buildOrderAgreement`, the off-chain sign gate, the readers of a spec's marks — is `@figaro-protocol/sdk`; `sdk/README.md` owns it.)
  - *The attestation readers:* `attestationIndexer.ts` reads the `Attestation` events of
    `AttestationCoordinator` and of `FigaroBatchVerifier`, and the verifier's `BatchSettled`;
    `attestationPath.ts` names the path a row was emitted on; `stageAttestationComparison.ts`
    says whether the parties' attestations under one stage agree.
  - *The attestation choke point:* `useAttestationCoordinatorActions.ts`, which
    every attest surface routes through; calldata carries fingerprints only.
  - *The witness-content seam behind it:* `witnessContent.ts` publishes a
    non-re-assert payload's ABI bytes as a RAW IPFS block multihashed keccak-256, so
    `contentRef` IS the CID digest. The disposition gate is FAIL-CLOSED — an unknown
    spec, or any `private` field in the `contentFieldsFor` set, withholds. Fetch
    verifies the bytes hash back to the fingerprint; erasure is a best-effort unpin
    of the derived CID, surfaced by `components/runtime/WitnessPinErasure.tsx`.
    `useWitnessHolder.ts` names whose kept private content a page reads; the
    key of every store that keeps a wallet's own data (its private copies, its
    raw device captures, the agreement addresses it witnessed) names the chain
    and the wallet (`lib/shared/holderStorage.ts`).
- **`registries/`** — the registry tier, the two registries side by side. The registries' addresses and ABIs are `contracts.ts`. The readers: `useClauseRegistry.ts`, `useClauseSpecs.ts`, `useAgreementRegistry.ts`, `useProcessRegistry.ts`, `assemblyChoices.ts`, `membersRegistryIndexer.ts` (liveness fold delegated to the SDK's `reconstructDiscovery`), plus the shared shapes the clause/assembly readers are built from (`registryEventScan.ts` — the paired registered+withdrawn cached scan with the `failed` contract; `registryRevertMessages.ts` — the register reverts every registry shares and the noun-parameterized withdraw revert table). Reads the list of keys' clause entries / MembersRegistry / the list of keys' agreement entries / the list of keys' process design entries. The three registry read modules import nothing from `wagmi`; the registry hooks that need a wallet provider live beside them: `useRegisterClause.ts` (`useRegisterClause`, and `useRegisteredClausesByWallet`, which reads through wagmi's client) and `useWithdrawStake.ts` (`useWithdrawClause`, `useWithdrawAssembly`, `useWithdrawAgreement`, the `withdrawDeposit` write hooks, built by one factory). `useAgreementRegistry.ts` has the shape of `useProcessRegistry.ts`: `usePublishedAgreements(registeredBy, { includeWithdrawn })`, `agreementRegisterRevertMessage`, `readAgreementBinding(key)`, and `fetchRegisteredAgreement(key, contentURI?)`, which reads the binding whatever the stake, fetches the pinned document and anchors it with the SDK's `anchorRegisteredAgreement` — `null` on any failure, never a fallback; `hydrateProcessDesign(assembly)` runs the SDK's `hydrateProcessDesign` over that reader. `useProcessRegistry.ts` adds `fetchHydratedAssembly(contentURI, processDesignHash)`, `fetchAssemblyByHash(processDesignHash)` and `fetchHydratedAssemblyByHash(processDesignHash)` (the design the sign gate reads by an agreement's provenance). Imports `core/` + `shared/`. The member forms' quick-add token suggestions sit beside their form (`components/members/commonTokens.ts`), since they read the florin's address from `lib/rewards/contracts.ts`.
  - `registryWrites.ts` — the one signal a registry write sends to the readers that derive from its events (`noteRegistryWrite` after a confirmed write; `useRegistryWriteVersion` in a read-at-edge panel, which refetches when it changes). Nothing stored; the chain stays the source.
  - *Members* — the participant's own data: member-profile document family (`memberProfileMetadata.ts`), branding (`memberBranding*.ts`, `useMemberBranding.ts`), the MembersRegistry write/read hooks (`useMembersRegistry.ts`, `usePublishMemberProfile.ts`, `useUpdateMemberProfile.ts`), profile geocoding (`geocode.ts`), the cached URI-fetch pipeline (`uriFetcher.ts` — a single-layer reader, so it lives here), the cached profile read path (`profileFetcher.ts`) and its erasure half (`profileErasure.ts`); the catalog family — authoring/publication/reads (`catalog*.ts`, `memberCatalogMetadata*.ts`, on the same `uriFetcher.ts` pipeline), the one reader of the member list (`useRegisteredMembers.ts`: the members registry on the shared scan `registryEventScan.ts`, each profile read lazily with the content retry) and its projections (`useMemberListings.ts` for `/discover`; `useRegisteredCatalogs.ts` for `/s`, the checkout's seller picker and the sign page), the enrollment-wizard state (`onboardingState.ts` — the wizard spans profile, catalog, seller and buyer steps), the member's public-graph resolution history (`memberResolutionHistory.ts`, the Core's order and attestation reads with the MembersRegistry's registrations), and the ONE counterparty-name resolver (`memberListing.ts` `displayNameForAddress`, over any `{address, name}` collection). Both sides live here: member = what a wallet IS, seller = which side of a trade it stands on.
  - *The `/registries` explorer's read model:* `explorer.ts` (pure).

The areas above the registries. `rewards/`, `composability/` and `data/` serve their layers; `agent/`, `checkout/`, `designer/` and `semantic/` serve the UI, each reading the layers below it.

- **`rewards/`** — the designer rewards: `contracts.ts` (the addresses of `UsageCounter`, `RpgfMinter` and
  `FlorinToken`), `useRpgfRewards.ts` (the `/rewards` read of a wallet's accrual and the `claim`), and
  `useUsageRecorder.ts` (the `recordUse` writes to `UsageCounter`). Imports `core/`, `registries/` and
  `shared/`; no Core or registry module imports it, except the florin address named under `registries/`.
- **`composability/`** — third-party on-network contract composition (external, on-chain composition).
  Each composed contract has its own hook or reader here. No generic dispatch
  runs a clause's declared composition: the checkout performs none, collects
  none of its `block.checkout.compositionFields`, and places the order with one
  line that says so (`CheckoutView`). A composition with a `forumUrl` is linked
  from the dispute panel after the commit. The swap-and-commit coordinator a
  party's funding leg is built against is the one the party names in its own
  browser, one per chain, else the one the deployment record names
  (`swapCoordinatorSetting.ts`, `namedSwapCoordinator`; the deployment record's own is
  `contracts.ts`), named on `/endpoints`. Permit2 and the swap router are read from that
  coordinator, and the swap's price from the pools the router's factory names.
  The page approves the party's input token to the Permit2 the coordinator
  names, so a named coordinator must name the Permit2 the deployment record's
  coordinator states, read from it, and none is accepted where the deployment record
  names no coordinator (`permit2Refusal` in `swapFunding.ts`; the same check
  refuses it at `/endpoints`, `checkSwapCoordinator`). A coordinator that
  passes is only shown to answer: one that does not swap can keep up to the
  maximum input the party signed, and the order and the bond are not exposed.
  The payout-routing contract has no default: the seller names it. Both
  settings are one per-chain address kept in the browser (`contractSetting.ts`).
  - *Held values:* `heldValues.ts` — `useHeldValues`, over the SDK's open
    registry of readers that a spec's `block.checkout.heldValues` names
    (`readHeldValues`, `registerHeldValuesReader`, `sdk/src/heldValues.ts`), which checkout uses to offer only the enum values the named
    contracts on the connected chain hold. A chain the hint gives no address for
    is not filtered; an unknown reader, a failed read or an empty read offers no
    value.
  - *The funding leg:* `swapFunding.ts` — the venue quote/route plus the
    party-agnostic witness-signed leg builder, the buyer's at checkout and the
    seller's at accept: the party's own act of holding the denomination, never a
    term of the order; no profile declares a pool for it. `translateListedPrice`
    quotes a listed price in the buyer's picked denomination for the checkout to
    show; the buyer may change the amount, and the amount in the pick is what the
    buyer signs and the seller countersigns at `/sign` beside its listed price.
    `useSwapAndCommitActions.ts` carries the `swapAndCommit` broadcast either
    funded form routes through.
    `swapVenue.ts` finds the venue from the router the coordinator states. On
    Uniswap v3 the price is computed from the pools the router's factory names
    (`quoteExactOutputFromPools`, `@figaro-protocol/sdk/uniswap-v3`), every read
    at one block and under a read cap per tier; no quoter is read. A router that
    is no venue, a pair with no pool, a pool with too little liquidity and a read
    that fails each give no price and no swap.
  - *Post-resolution payout routing:* `payoutRouting.ts` +
    `usePayoutRoutingActions.ts` — a resolved seller splits its own receipts in one
    atomic batch through the payout-routing contract it names itself, kept in its
    browser one per chain (`payoutRoutingSetting.ts`); neither the app nor its
    deployment record names one. The interfaces a split may take are an open set:
    a reader per interface, registered by a role name (`registerPayoutSplitReader`),
    says from the contract's code or its own answer on the chain whether the
    contract takes that interface, and builds the split call. One reader is
    registered, for `disperseToken(address,address[],uint256[])`; a builder
    registers another with no other change. The panel offers the split only
    once a reader answers the named contract. An address that holds no code, or
    code no reader answers, is refused before any approval, and the panel shows
    the address in full first. Surfaced by
    `components/runtime/PayoutRoutingPanel.tsx` beside what resolution paid out.
- **`data/`** — the data layer. `agreementPublish.ts` pins a committed agreement's public form, after warming the specs it names from the list of keys; `runtimeServices.ts` and `runtimeServicesContext.tsx` are the composition seam that hands the app its catalog, discovery, IPFS and handoff services.
  - *The data explorer's read model (`/data/explore`):* `explorer.ts` (PURE — the query↔permalink parse/serialize, the layer descriptors with their truth boundaries, and the row projections with their absence postures: an unresolved clause family is a fingerprint-only row, an unattributed process is counted and said to be, no swap leg in any receipt read is said to be, and a commit transaction whose legs were not read is counted as unread, never "empty"), `graphCorpus.ts` (the I/O — the existing event caches folded through `@figaro-protocol/sdk/derive`'s projections; every commit's receipt, read once per transaction hash through the receipt cache beside the event logs (`lib/core/eventCache.ts`); the swap coordinator of each commit is derived from its own receipt, the contract a party's other token went to, and counts when it answers `permit2()` and `router()`, with no list of coordinators and no browser setting read, and the SDK's `readCommitFundingLegs` reads the legs through it, so the swap legs reach the value-flow graph as edges between denominations; substance recovered at the edge from each attestation's own fingerprint, process design attribution read through the SDK's `attributeProcessDesigns`: the counter's `ProcessAttributed` first, else a party's attestation, the buyer's or a seller's, of the agreement format's reserved provenance leaf, which names the `processDesignHash`, never a clause name), `analystEndpoint.ts` (the analyst wire — same configuration-not-doctrine posture as the batch relay: no shipped fallback, user override wins, unset means no prompt box at all)
  - *`handoff/`* — handoff-clause runtime TRANSPORTS + persistence: the channel factory (`channel.ts`: an open set of transports, each registered under a role name with `registerHandoffTransport`, saying whether it serves this wallet and this counterparty and opening the channel; the first registered transport that serves the pair carries it, and nothing branches on a transport's name; this site registers the e2e harness's bus and the wallet inbox, an XMTP direct message that serves when the wallet can sign and both wallets already have an inbox, `walletHasXmtpInbox`; when none serves, the links-only floor answers, `nullChannel.ts`, whose every send refuses; the pages that send or receive an order (`CommitmentSharePanel`, `/sign`) name no carrier: they say the order goes sealed to the counterparty's wallet over the channel open between the two wallets, or, when the floor refuses, as a link; a transport carries only sealed or wrapped bytes), the transport implementations (`xmtpChannel.ts`, `mockChannel.ts`, `nullChannel.ts`), the relay adapter (`relayChannel.ts` — the handoff relay's PRE-COMMIT cell speaking the SDK's `CoordinationChannel`, so the dispatch race runs ONE choreography over every transport; also home of `relayCommitmentPayload`), per-order ECDH keypair sessionStorage (`ecdh.ts`), the three ceremonies over one core (`ceremony.ts`, `useCeremonyChannel.ts`): the address detail (`addressDetail.ts`), the content delivery (`contentDelivery.ts`) and the private filings of one order (`privateFilings.ts`), handoff-messaging + handoff-persistence services (`handoffMessagingService.ts`, `handoffPersistenceService.ts`), and the sealing of a signed order (`sealedOrders.ts`: it reads the recipient's sealing key through the checked profile read, seals with the SDK's `prepareForCarrier`, opens with the keys the kept-content store keeps, and routes an answer to the reply key or the buyer's published key; a failed read is never taken for no key). The anchor check (`handoffAnchorState.ts`) matches an attestation from either path, and `useHandoffCleanup.ts` reads `OrderResolved` at `FigaroCore` and at `FigaroBatchVerifier` through that order watcher. The wire protocol itself (message shapes, ECDH derivation, AES-GCM wrapping) is `@figaro-protocol/sdk/handoff`.
  - *`audit/`* — audit-bundle assembly + dispute evidence (read path for `/audit/view?process=<id>`). Batched orders arrive through the same order readers as direct ones (`lib/core/indexer.ts` reads `FigaroCore` and `FigaroBatchVerifier`, which emits the Core's own order events); `signatureVerdicts.ts` routes a commit the verifier logged to the "proved in a batch" verdict. A commit sent to `FigaroCore` reads each signature valid or invalid. A commit sent through any other contract, a swap coordinator no list names among them, is decoded by selector and bound to the order by its hash: a signature that recovers to its party reads valid, and any other reads "not read here" (`indirect`), never invalid, since that contract may have handed the Core other bytes. The attestation readers (`getAttestationsByOrder`, `getAttestationsByProcess` in `lib/core/attestationIndexer.ts`) fold the coordinator's `Attestation` and the verifier's re-emission through `getAllAttestationRecords`; each row keeps the `universe` that emitted it, and the clause evidence, the timeline, the evidence file and the order page's filings name it in the words of `lib/core/attestationPath.ts`. The timeline and the evidence file read both paths; the evidence file's per-order bundle takes the same rows. Witness VALUES resolve from the network: an `Attestation` event's `contentRef` is the keccak-CID digest of the published preimage (`lib/core/witnessContent.ts`), so the reader derives the address from the event alone, verifies the bytes hash back to the fingerprint, and decodes them through the spec's declared stage fields (`describeWitness`); private-disposition, withheld, or erased content resolves absent and the fingerprint receipt still renders. The evidence file is whole and says what it lacks: every part the file's code could not read (an order whose agreement did not load, a failed attestation read, a failed timeline, unreadable token decimals, a clause spec that did not load) is an entry in its `missing` list (`Unread` in `@figaro-protocol/sdk/derive`), drawn in the PDF on the page "What this evidence file does not contain" and on the audit page by `_components/UnreadParts.tsx`. The financial statements are folded by the SDK's `projectAllFinancialStatements` and drawn by `statementsDocument` (`lib/data/audit/documentProjection.ts`). The audit page's list also names an order's signatures whose read failed or which no commit calldata and no batch carries, and leaves that order's signature rows empty; an agreement still loading (`useProcessAgreementReads`, `hooks/useProcessAgreements.ts`) shows the loading line in its order's block and is not listed; the evidence file takes the process's token from the commitment, never from a clause's copy.
- **`agent/`** — did:web identity for agents acting for wallets (`useDidWeb.ts`)
- **`checkout/`** — the Checkout lifecycle phase.
  - *Cart:* `cartStore.ts`, `CommerceProvider.tsx`, `useCheckout.ts`.
  - *The assembly→orders walk:* `assemblyCheckout.ts` is a thin wrapper over the
    SDK's ONE walk — per-node fills/selections/compositions through the shared
    `checkoutNodes` resolution, root signed last. `planProcessOrders` is the DRY
    walk the dispatch race drafts with, and the planning vocabulary itself (fills,
    sub-order seller plan, live pricing, the rate-quantity registry) is
    `@figaro-protocol/sdk`'s `checkoutPlan`.
  - *The dispatch race:* `dispatchRace.ts` — `useDispatchRace` plus the race relay
    legs. An unbound sub-order is filled by racing every priceable discovered
    catalog instead of a manual pick: unsigned drafts out, counter-signatures
    back — or QUOTES back under the buyer's ceiling — cheapest valid reply wins,
    with buyer override. Each candidate's draft draws its own blinding value for
    each private clause of the raced order (`draftRaceCandidates`,
    `redrawNodeBlinding`), so no losing candidate holds the value the order is
    signed with; the winner's values are kept for that order, so the commit
    walk rebuilds the struct the winner countersigned. After a failed checkout
    attempt with no race outcome, every order draws its values anew
    (`freshBlindingStore`). After a race, the retry keeps every order's
    values: the race fixed every salt and the deadline, and the raced struct
    names the root's hash and its parents' order hashes, so any new value
    would break the winner's countersignature. A race reset ("Race again",
    "Try again") empties the store (`raceWithFreshDraws` in `CheckoutView`),
    so the next race's drafts share no private leaf with the last race's. Transport is per candidate: one whose profile declares
    `services.rest` is an AGENT candidate and exchanges the same artifacts over
    HTTP (`postToAgentEndpoint`, the HttpChannel wire — mixed human×agent races are
    this branch); wallet candidates ride the coordination channel. Rendered by
    `components/runtime/DispatchRacePanel.tsx` beside the picker.
  - *The commitment choreography:* `orderPreview.ts` carries the
    confirm gate — before every sign AND the standalone commit broadcast — plus the
    chain-time deadline. `orderCommitmentFlow.ts` carries buyer sign/share, the
    counterparty accept, the race candidate's `counterSignAndReturn`, and the
    fully-signed `commitOrder` broadcast; before every sign and that broadcast,
    `readSigningInputs` loads the agreement's clause specs through
    the list of keys' clause entries, then reads and verifies the assembly the agreement's
    provenance leaf names and hands it to the sign gate, which refuses an
    agreement whose design cannot be fetched or verified, which drops a clause
    of that design, or whose designer values differ from it (`/sign`'s review
    makes the same read and checks again once it has landed). `orderSignedAndShared.ts` and
    `orderPendingSellerSignature.ts` hold the pending predicates including
    `awaitsMyBroadcast`, the race winner's ready-to-submit lane on `/orders`. The
    gate's terms rendering is `components/runtime/AgreementReview.tsx` — the ONE
    shared agreement-terms surface, composed by `AgreementPreviewModal` and
    rendered inline on `/sign`.
- **`designer/`** — assembly authoring: synthetic DAG session + autosave + fork + publish (`syntheticProcess.ts`, `syntheticDesignStore.ts`, `forkAssembly.ts`, `assemblyToDraft.ts`, `draftToAssembly.ts` — the authoring mirror of `assemblyToDraft.ts` and the ONE draft→assembly walk that publish, the hand-off panel, the canvas identity readout, and the review screen share (`projectSnapshotForReview` is that walk's review face: the composition a review renders comes out of the assembly publish anchors, never a second reading of the draft) — `publishAssembly.ts`; the assembly build itself — `buildProcessDesign`/`serializeProcessDesign` — is `@figaro-protocol/sdk`)
  - *The designer's picks, by key:* `assemblyComposedClauses` lists each agreement's composed clauses by clause key, each labeled with the spec's own `clauseId`, `version` and title read from the spec the key names (`composedClauseLabel` shows the name and version beside a short form of the key — two specs may share a name, never a key); the review face re-keys it onto the canvas's order ids as `composedClausesByOrderId`, which the review listing, the canvas chips and the drawer read.
- **`semantic/`** — runtime derivation from committed state: `deriveProcessModelFromRuntime.ts`, `processTopology.ts`, `processRecourse.ts`, `models.ts`, capability execution

## Designer tool surface (`frontend/`)

The Designer is a DAG editor — assembly designers start blank or fork an existing published assembly, modify the bonded-process DAG on the canvas, edit per-node clauses in a side drawer, save drafts to local storage, and publish to the on-chain the list of keys' process design entries when ready. The canvas DAG is an assembly-tier composition; `FigaroCore` itself only ever sees the linear `commit` chains that result at runtime. It is not a three-column palette/canvas/inspector tool, and is not to be rebuilt as one.

**Routes:**
- `/processes/designer` — landing. Four sections: drafts (`<DraftsList>`, localStorage, shown with no wallet), one address's published assemblies (`<PublishedList>`, reconstructed from `Registered` events), its registered agreements with their stake reclaim (`<RegisteredAgreementsReclaim>`, reconstructed from `Registered` and `DepositWithdrawn` events), and its registered clauses (`<ClausesList>`, read from the list of keys under the clause kind). The address is the connected wallet's or the one `?wallet=0x…` names (`OneAddressList` in `frontend/components/shared/RegistryListState.tsx`); with neither, each list's place says so in one line and links `/registries`, and no per-address read starts. A reclaim is offered only to the connected wallet that registered the row.
- `/processes/designer/new` — the new design. Three init paths: `?fresh=1` starts blank and clears the new design's autosave; no query resumes that autosave; `?draft=<slug>` hands over to `/processes/designer/edit?slug=<slug>`.
- `/processes/designer/edit?slug=<slug>` — a named draft in the editor (a saved draft, or a fork of a published assembly, which is saved as a draft first). It opens the draft's own autosave when that is newer than the saved draft, else the saved draft.
- `/processes/designer/view?slug=<slug>` — read-only view of a published assembly, and (with `&intent=publish`, where the Review button lands) the review-before-publish surface for a local draft. Everything it shows — node clauses, drawer ticks, assembly-scoped terms, composition identity — is read out of the assembly; publish is reachable only while that assembly builds and the stored draft still hashes to the composition on screen.

**Components (`app/(tools)/processes/designer/_components/`):**
- `DesignerCanvas.tsx` — the shared editor surface used by `/new` and `/edit?slug=<slug>`. Hosts the toolbar (← Assemblies | Agent assist | saved hint | Save | Review | Reset), the DAG canvas, the agreement drawer, and the autosave loop.
- `AssemblyIdentity.tsx` — the canvas's whole-composition identity readout (left inspector): derived slug + truncated processDesignHash from the live draft via `snapshotAssemblyIdentity`, with the one-paragraph statement that changing a composed value is a DIFFERENT assembly (regime variants are siblings) while editorial prose is hash-excluded. Nothing renders on an empty canvas.
- `AssemblyTermsPanel.tsx` — the canvas-level composer for clauses that bind the whole process design (`design.scope: "process"`) — the denomination pin, the dispute forum: terms that compose once per process design, partitioned from the per-order drawer by declared scope.
- `CompositionAssist.tsx` — the composition-assist hand-off surface (toolbar "Agent assist"). The designer's OWN agent (`figaro-assembly-designer`, the public ecosystem seam — `docs/AI_AGENT_COORDINATION.md`) runs in the designer's runtime for the designer's wallet; nothing is invoked from this static export. The panel round-trips the canonical assembly instead: OUT — the live draft serialized by the same `buildProcessDesign` walk publish uses; IN — a pasted assembly parsed by `parseAssemblyJson` (`lib/designer/assemblyToDraft.ts`) and applied to the canvas as ordinary unsaved state (replace-confirmed when the canvas is non-trivial). Composition stays the designer's act — review/edit/publish are unchanged.
- `AgreementDrawer.tsx` — the per-agreement composer. Each agreement of the design is
  one registered agreement, and the drawer offers two ways to fill it: the
  *agreements* tab binds a registered agreement as is (one row per LIVE
  the list of keys' agreement entries registration, labeled by its document's name with the key
  shown, bind/unbind; a withdrawn one stays hydratable for the assemblies already
  composed from it but is not offered), or the clause tabs compose a new
  agreement for that agreement, and "Register this agreement on its own" pins,
  stakes and registers that agreement now (`useRegisterDesignedAgreement` →
  `register`, the same path an assembly's publish takes per
  agreement) with no assembly published, then binds the agreement to the
  registered key. `DesignSnapshot.registeredByOrderId` holds the
  bound key per agreement. Publish pins and registers each new agreement
  (`register`, one stake per distinct new agreement, a receipt row per
  registration) before the assembly. The review lists each agreement's
  `agreementHash`, whether it is bound or composed, and the assembly root;
  `AssemblyTermsPanel` takes a `composition` prop.
  - *Parties:* buyer, seller, DAG position (the entry's `follows`).
  - *Registry — the clauses:* every live clause registered on the list of keys under the clause kind, grouped by
    `block.design.article`, each a checkbox — read from the network, never a
    hardcoded roster; `figaro-commerce` is offered like any other, and nothing is
    written into an agreement without the designer's check. Clauses that bind the whole process design (`design.scope: "process"`) are
    EXCLUDED here: they compose once in the canvas's `AssemblyTermsPanel`. The two
    surfaces partition the registry by declared scope, so designer-side duplicates
    are structurally impossible, and `buildProcessDesign` re-verifies at
    draft/publish.
  - *Design time is STRUCTURAL.* The designer SELECTS clauses and sub-clauses; field
    editors render exactly for the fields a clause names in `block.design.fills` —
    consent's affix, the denomination pin: the designer's
    tailoring. Every other field is a transaction particular, filled at checkout
    (the spec-routed fill surface → `clauseFills` → `executeAssemblyCheckout`). The
    selection is captured into the no-hash assembly (`clausesByOrderId` →
    `buildProcessDesign`, which strips general-clause values by construction).
  - *The drawer is per-ORDER.* A concern that resolves once per PROCESS — resolve,
    the audit bundle, a process-wide declaration — belongs at the process-detail
    layer, never as a drawer clause group. A genuinely process-scoped declaration
    anchors on the ROOT order's agreement, edited from process-level controls.
- `DraftsList.tsx` — saved-drafts list on the landing.
- `PublishedList.tsx` — published-assemblies list of one address: the connected wallet's or the one `?wallet=0x…` names.
- `ClausesList.tsx` — clauses catalog on the landing.
- Shared DAG canvas: `components/runtime/TopologyCanvas.tsx` (drag green handle to spawn sub-orders; drag onto another node to merge fan-in).

**State:** `lib/designer/syntheticProcess.ts` (synthetic session + DAG mutation helpers — `createSyntheticRootOrder`, `createSyntheticSubOrder`, `mergeSyntheticParent`, `collectDescendants`, `isRootOrder`). Persistence: `lib/designer/syntheticDesignStore.ts` (localStorage, keyed by no wallet). The canvas autosaves every change under the key of the design it holds: `figaro:designer:autosave:new` for the new design, `figaro:designer:autosave:drafts:<slug>` for a named draft, so each design's unsaved work is kept apart and a reload or the back button loses none of it on either route. Reset and an assembly imported through Agent assist leave the canvas holding an unnamed design, so from then on it autosaves under the new design's key, and a named draft the canvas had open keeps its saved state and its own autosave. Save, Review and a fork write the named draft under `figaro:designer:drafts:<slug>` (index: `figaro:designer:drafts`). A draft opens its autosave when the autosave's `updatedAt` (this browser's clock at the write, never part of anything signed) is later than the saved draft's. Save clears the autosave of the work it saved; deleting a draft removes its autosave; publishing removes the draft, its autosave, and the new design's autosave when that holds the same design. A value a browser holds under `figaro:designer:current`, a key the store never writes, is moved once to the new design's key. Bridge: `lib/designer/forkAssembly.ts` + `lib/designer/assemblyToDraft.ts` (fork a published assembly's assembly into an editable draft).

**The agreement build (composition rules).** The published **assembly is the faithful statement** of what the designer composed; `buildOrderAgreement` (`@figaro-protocol/sdk`, fed by the live-cache `specSource()` adapter) is a **pure, deterministic projection** of it — the composed clauses, their spec-declared defaults, and nothing more. It synthesizes no meaning the assembly + specs don't determine and reads no clause by name; no clause is written into an agreement the designer did not compose (`composeOrderAgreement` keeps exactly the selection). Composition happens at design time only: `buildProcessDesign` refuses an agreement composing no clause and an order that both binds a registered agreement and composes clauses, and checkout fills values and writes the topology leaf (`Agreement.follows`, from each entry's `follows`), never adding or dropping a clause. Never a hardcoded clause→clause map, a named-clause branch, or a checkout-time guess; and no clause auto-spawns a DAG node — nodes are the designer's, drawn on the canvas.

## Clause validation in the frontend

- `clauseSpecSource.ts` — the module spec cache. No bundled copy and no
  preload: `useClauseSpecs` warms it chain→IPFS via
  `loadClauseSpec(clauseKey, uri)` from `Registered` events
  (the seed clauses in `clauses/` on the devnet —
  plus any third-party registrations);
  spec-consuming surfaces gate on its `loaded`. The cache holds
  `Anchored` specs only: a spec enters after the SDK's `anchorClauseSpec`
  parsed the fetched bytes and checked that the canonical spec, without its
  top-level `block`, hashes to the clause key. Every reader — `getClauseSpec`, `clauseIsAssemblyScoped`,
  `clauseNestsUnder`, `describeClause` and the rest — takes a clause key; the
  spec's `clauseId` and `version` are its label. The other registry reads type
  the same way — `fetchAssembly`, `fetchAgreement` and
  `fetchWitnessContent` return `Anchored` documents, and the types built
  from them (`AssemblyChoice`, `BoundAssembly`, a published assembly's view)
  require that type, so a read that skips the check does not compile.

## Components (`components/`)

- **`runtime/`** — order flows, bond/token, attestation + capability surfaces (e.g. `CapabilityRail`). `GasCostLine` shows the chain's estimate for the exact call an act sends, built by the same builder the write uses, before the click; where the call exists only after an earlier step (the seller's commit once it has signed, `updateProfile` and `register` once the profile is pinned, a usage count once the resolve has landed), the write hook holds the call it is sending and the line shows its figure while the wallet asks. A batch-path act is a signature sent to a relay and shows none.
- **`members/`** — member onboarding shell + edit panels (profile, catalog)
- **`registries/`** — the registry-explorer surfaces (`RegistryExplorer`)
- **`assemblies/`** — assembly display + designer surfaces
- **`data/`** — the data-explorer surfaces (`DataExplorer`)
- **`papers/`** — the paper-corpus chrome (`PaperLayout`, `Math`, `PaperPdfLink`)
- **`figures/`** — shared SVG figures (papers + marketing)
- **`marketing/`** — marketing-route layout primitives (`MarketingHeader`, `MarketingHero`, `MarketingSection`, `CtaLink`)
- **`modules/`** — feature modules (e.g. `MemberBrandingModule`). Consumer surfaces are purpose-shaped pages (`/s/view?seller=<addr>`, `/orders`, `/orders/view?process=<id>`).
- **`shared/`** — shell/utility, and `Link` — the one Link the tree imports (never `next/link` directly; the maintainer-side guard `lint-section-map.sh`, private build tooling outside the public tree, enforces it), the one seam through which every in-tree link is emitted; **`ui/`** — design primitives, in the tokens of `docs/DESIGN_TOKENS.md` (every color a CSS custom property written from `lib/shared/designTokenValues.ts`, light on `:root` and dark on `.dark`; `ThemeControl` in the `(app)` and `(tools)` headers chooses the system's theme, light or dark, kept in the visitor's own browser, and `ThemeScript` applies it before first paint; `docs/DESIGN_TOKENS.md` § "Dark theme"); **`icons/`** — SVGs

## Canonical exemplars — copy these shapes

When building a new surface, anchor on the canonical implementation of its
surface-type below — extend or mirror it; never generate the shape from
scratch. (The base-model default shape is a closed-world product app; the
nearest exemplar in this repo beats it. Commission work as "make X work like
Y", not as an open-ended build.)

- **Runtime (phase-4) order surface** — `components/runtime/CapabilityRail.tsx`,
  driven by `deriveProcessModelFromRuntime` → `executeCapability`. The order
  page names NO clause (guarded by the maintainers' pre-commit guard battery).
  Two derived capability shapes: process-log LADDERS (attestations article, the field `block.runtime.ladder` marks →
  one-click next-stage buttons) and WITNESS stages (any composed clause
  declaring `spec.stages[N]` → a form generated from the declared fields via
  the one `FieldControl`, offered to both parties, repeatable while the order
  is active — mechanism owned by `docs/CLAUSES.md` § "Witness stages").
  A blinding field (`blinding: true`, a private set's random value) is no
  one's input: `FieldControl` renders nothing for it, `buyerAuthoredFields`
  and the rail's `inputFields` leave it out, and its value is drawn where the
  data is collected (`lib/checkout/checkoutBlinding.ts`, once per checkout
  draft; `prepareAttestationContent` for the rail's attestations and the
  content delivery's stage-1 evidence).
  `compareStageContent` reads past it, and `describeClause` /
  `describeWitness` list no blinding field and mark the description `blinded`,
  which `AgreementReview` states in words (`docs/CLAUSES.md` § "Clause-spec
  format").
  Order ARRIVAL + acceptance + resolution are CORE (the `OrderCommitted` event +
  the your-turn badge, `components/shared/YourTurnBadge.tsx` in the Header) — never a clause
  lifecycle stage or a capability; clause state/labels surface from the clause
  DATA via the spec's `valueLabels` (`describeAttestation`), never a frontend
  label enum.
- **Declared-semantic component registries** — richer UI mounts keyed on what
  the clause SPEC declares, never a clause id / mechanism kind / component
  name; no entry ⇒ graceful degradation (plain input / nothing). Two seams:
  `components/runtime/fieldFormatInputs.tsx` (a string field's open `format` →
  input component; tenants: `geohash` → `GeohashFieldInput`, device-location
  assisted, and any locality the surface already knows offered as a one-click
  fill through `presets` — the checkout offers the seller's declared locality,
  keyed by format, so a buyer collecting at the counter states origin and
  destination without a device read; `bytes32-hex` → `ContentAnchorFieldInput`, the AFFIX — pick a
  file and keccak256 fills the field; for a public field the file is pinned
  and its locator rides the companion channel to the first sibling declaring
  `format: "uri"`, and for a withheld field (`fieldValueIsWithheld`,
  `components/runtime/fieldPublication.ts`: the field, a field enclosing it or
  that sibling is private) nothing is uploaded and the document stays with the
  party; pasting raw hex is used nowhere as a content fill;
  `evidence-capture` → `EvidenceCaptureInput`, the device-layer witness
  capture — the device's OWN capabilities detected at runtime (geolocation
  cross-check everywhere, NFC tap on Android Chrome, BLE sighting on
  Chromium; browser and mobile, one surface — `lib/shared/deviceEvidence.ts`),
  a capture of a public field pins the artifact and its URI fills the field; a
  withheld field pins nothing and is filled with the artifact's keccak-256
  content address, computed without publishing; manual URI entry
  stays; richer ranging arrives via the wallet-operator agent seam, never the page).
  The format key may be VALUE-DRIVEN: a field declaring `formatFromField`
  resolves its input from the committed VALUE of a named sibling
  (`resolveInputFormat`, `@figaro-protocol/sdk/clauses`) — `figaro-geolocation`'s origin/destination follow
  `geocodeStandard`, so the geohash picker renders only when the committed
  standard is geohash. On every geohash field, its format static or named by a
  sibling, the picker applies the `cap(disposition, geocodeStandard)`
  grain cap — a `public` geohash is coarsened to neighborhood grain, a `private`
  one keeps fine grain. The cap is the SDK's (`@figaro-protocol/sdk/clauses`,
  `sdk/src/clauses/grain.ts`): the picker truncates to it, and the SDK's
  `validateContent` refuses a value past it) and
  `components/runtime/interactionSurfaces.tsx`
  (`block.runtime.interaction.interface` — the party↔party runtime interaction
  standard, the sibling of `block.design.composes` — → order-page surfaces via
  `OrderInteractionSurfaces`, mounted on every order the wallet is a party
  to; tenants: `qr-challenge` → `QrChallengePanel` (order identity over
  the visual channel at a hand-off), `ecdh-address` →
  `AddressDetailPanel` (the private-address ceremony on the geolocation
  clause: seller requests, buyer answers with the ECDH-encrypted addressee
  block over the coordination channel — `lib/data/handoff/addressDetail.ts` —
  its keccak anchored on-chain as a buyer attestation; the chain never
  learns the plaintext), and `ecdh-content` → `ContentDeliveryPanel` (the
  digital-hand-off twin: the artifact itself travels the same encrypted
  channel — `lib/data/handoff/contentDelivery.ts` — and its keccak256 files as
  the clause's stage-1 completion evidence, a private stage-1 set's
  blinding value sealed beside the artifact so the receiver recomputes
  the anchor; both ceremonies share the
  two-message core in `lib/data/handoff/ceremony.ts`)). A third use of the same
  ceremony is mounted by no clause: `PrivateFilingsPanel`
  (`components/runtime/PrivateFilingsPanel.tsx`, on `/orders/view` beside
  each order's interaction surfaces) delivers the private filings of one
  order. The party whose page shows a counterparty's private filing it does
  not hold asks ("Request the private filings", wallet-signed, under
  `<orderHash>#filings`); the attester's page, with a key the counterparty offered present (by that
  request, or with its own send),
  seals every copy it kept for the order on one click ("Send the private
  filings (N)"); the receiver checks each entry against its content
  reference and the `Attestation` the chain holds, and keeps it in the
  kept-witness store marked received (`lib/data/handoff/privateFilings.ts`). The
  three panels share `useCeremonyPanel` and `useCeremonyChannel`
  (`lib/data/handoff/useCeremonyChannel.ts`), whose `expectedAnchor` returns one
  expectation or one per part of the payload, each a content reference or a
  whole attestation place, and `CeremonyPanelFrame` with
  `CeremonyRequestButton` (a request found only by the tab's stored key, as
  in a duplicated tab, can be sent again). The kept-witness store is read
  and written per wallet and chain (`useWitnessHolder` in
  `lib/core/`); `KeptPrivateContentPanel`
  (`components/runtime/KeptPrivateContentPanel.tsx`, on `/orders/view`
  where the process carries a private filing) exports, imports and removes
  the connected wallet's copies (`docs/DATA_LAYER.md`, the paragraph on
  what a party keeps). The same store keeps the wallet's sealing key, one
  per chain, exported and imported in the same file, with a warning before a
  removal that takes it; the panel also sits on `/members/edit/agents`.
  The panel exports in plaintext or encrypted under a key the wallet's
  signature gives (`lib/data/holdingsFile.ts`), and its import opens either.
  Under the count it shows what the browser says of the storage that holds
  the entries (`components/runtime/StorageStandingLine.tsx`, over
  `readStorageStanding` and `askStoragePersistence` in `lib/shared/storage.ts`),
  and no value where the browser does not answer.
  Every send site seals a signed order to the recipient's published key
  through `lib/data/handoff/sealedOrders.ts`; to a recipient that publishes
  no key it sends nothing, and offers no way to send the order unsealed
  (`docs/DATA_LAYER.md` § "The reference frontend's sealing").
- **Clause-composition UI** — `app/(tools)/processes/designer/_components/AgreementDrawer.tsx`
  (reads the list of keys' clause entries live; grouping word is `block.design.article`).
- **On-chain write flow** — `lib/registries/usePublishMemberProfile.ts`
  (`simulateContract` → write → `waitForTransactionReceipt` → verify
  `status === "success"` before navigating).
- **IPFS-hydrated reads** — `hooks/useProcessAgreements.ts` over
  `lib/core/agreementFetch.ts` (one Map per wallet and chain; never a synchronous
  `loadAgreement` in a render path).
- **Event-driven inventory page + smoke** — the `/registries` explorer
  (`frontend/components/registries/RegistryExplorer.tsx` over the pure
  `frontend/lib/registries/explorer.ts`) with
  `frontend/tests/e2e/registries.devnet.spec.ts` (one test per family + a
  facet deep link). The explorer carries the four families
  (`REGISTRY_FAMILIES` in `explorer.ts`) — clauses, agreements, assemblies,
  members; an agreement row shows its key, designer of record, stake state,
  composed clauses, and the pinned document checked against the key (anchor type
  `agreement-hash`), and `RegistryCountLink` counts the family. A row exists only once the pinned content behind
  its on-chain pointer has resolved — an unserved or unverifiable document is
  no row, never a hash standing in for its name — and a resolved spec that
  declares no article groups with no heading. Every network read is a
  `NetworkRead` (`frontend/lib/shared/networkRead.ts`: pending / absent /
  present), and a family whose read is absent renders nothing. Content the gateway has not served
  yet is re-read on `contentRetryDelayMs`'s schedule (10 s, 20 s, 40 s, then
  every 60 s) by the three pointer readers — `useClauseSpecs`,
  `useAssemblyChoices`, `useRegisteredMembers` — so a fresh registration names
  itself without a reload (the agreement family reads once through
  `fetchRegisteredAgreement`, and an unreachable document is absence). A
  document that WAS served and is not what its key or root names — a retired
  registration from before a key format changed, a tampered pin — is a
  PERMANENT failure, recorded (`getClauseSpecLoadError`,
  `getRegisteredAgreementLoadError`, `getAssemblyLoadError`), never re-read,
  and rendered as unavailable; only a gateway miss is re-read. Reads walk the gateway chain (`ipfsService.ts`:
  `NEXT_PUBLIC_IPFS_GATEWAY_URL`, then `NEXT_PUBLIC_IPFS_FALLBACK_GATEWAY_URL`).
- **Scenario e2e** — `frontend/tests/e2e/local-commerce.devnet.spec.ts` is the
  live exemplar (composes on the canvas, pins to IPFS + anchors on-chain, then
  consumes from chain + IPFS — discovers, never imports a roster).
  `scenario-tradelens.devnet.spec.ts` + `tradelens-runtime.devnet.spec.ts` are
  the live producer/consumer pair (the scenario anchors the assembly, the
  runtime spec adopts it and says so in its own assertion message).
- **Network reads** — `lib/core/indexer.ts` (order events) + `lib/registries/membersRegistryIndexer.ts` (registry events) (the canonical read side; reconstructs
  process/clause/seller state from chain events).

## Wallet-provider scope per route

**The wallet is a signer, never a login.** Reading needs no wallet: every page renders what it can from the chain and the registries before any connection, a per-wallet view (`/orders`, `/rewards`, and the registration lists of `/processes/designer` and `/clauses/register`) takes the address to show from the connected wallet or from `?wallet=0x…` (`lib/shared/viewedWallet.ts` — the data is public); with neither, the list's place says in one line that it is one address's and none is named, and how to name one, and no gate stands in for content; and the membership wizard is filled without a wallet under an anonymous draft that the first wallet to connect adopts (`lib/registries/onboardingState.ts`); its review step shows that draft and the registration stake with no wallet, and only its publish asks for one. A connection is asked for only where a signature or a transaction is: the review step that registers, checkout's place-order, counter-signing, claiming, registering a clause, publishing an assembly. A form hidden behind "connect first" is the login pattern and is wrong here.

**Which wallets connect.** The wallets offered are the ones the visitor's browser holds, read at runtime; no list of wallet names or icons is bundled. wagmi's EIP-6963 discovery (`multiInjectedProviderDiscovery` in `lib/shared/wagmi.ts`) makes each wallet that announces itself a connector, under the name and icon it announced. The one connector the config registers is the bare `injected()` for `window.ethereum`, kept for a provider that announces nothing, as the development and test shims do (`lib/shared/devShims.ts`). `offeredWallets` (`lib/shared/connectors.ts`) lists every announced wallet and adds the bare connector only when a provider stands at `window.ethereum` and no announced wallet is that provider. `ConnectWallet` (`components/shared/ConnectWallet.tsx`) shows "Connect Wallet": with one wallet offered a click connects it, and with several it opens the one picker of the page (`components/shared/WalletPicker.tsx`, mounted in `app/providers.tsx`); with none it says that no wallet was found in this browser and shows nothing else in its place. Checkout's place-order button connects through the same hook (`hooks/useConnectInjected.ts`). A wallet on a phone connects by QR code only while the visitor has entered a WalletConnect project id of its own on `/endpoints` (`components/runtime/WalletConnectSetting.tsx`, kept in this browser by `lib/shared/walletConnectSetting.ts`); the build carries none. With an id set, `useOfferedWallets` loads wagmi's `walletConnect` connector by dynamic import (`lib/shared/qrWalletConnector.ts`, `showQrModal: false`) and offers it last; the picker draws the pairing address as a QR code itself (`components/runtime/QrWalletPairing.tsx`). A connector whose provider package (`@walletconnect/ethereum-provider`) is absent or does not start is not offered.

Every route in `frontend/app/` is classified into one of three tiers
governing wallet-provider load. **The per-tier route lists live in the ONE
catalog at § "Routes" above** — do not maintain a second list here.

- **Marketing** — pure publication / explanation. Lives in `app/(marketing)/`; does not load the wallet provider.
- **Reference / read-only (in `(app)/` or `(tools)/`)** — registries / tools whose primary purpose is read-only inspection but which mount the wallet provider for inline write affordances via `WalletGate`.
- **Transactional** — primary purpose is signing or sending transactions; lives in `app/(app)/`; requires a connected wallet.

**Rules:**

1. Do NOT gate read-only pages behind `useAccount` / `isConnected`. Wallet-connect is a signing prerequisite, not a login. A user who has never connected must be able to read every Reference / read-only and Marketing route.
2. For inline write affordances on Reference pages, use `WalletGate` (the canonical inline-gate wrapper).
3. The `(marketing)` / `(app)` route-group split is in place: `app/(marketing)/layout.tsx` does NOT mount `<Providers>`; `app/(app)/layout.tsx` and `app/(tools)/layout.tsx` do. Marketing pages still read on-chain state via the standalone `publicClient` exported from `lib/shared/publicClient.ts` — `/registries` is the canonical event-driven marketing inventory page (the concept pages keep a live count). No module a marketing layout or page reaches by static import or by an `import("…")` with a literal specifier takes anything from the wallet package (`wagmi`, its subpaths, `@wagmi/…`), and no installed package it imports declares the wallet package among its dependencies, followed to the end: a library module that serves a wallet-less read keeps its wallet hooks in a module of their own beside it, in the same tier (`useClauseRegistry.ts` beside `useRegisterClause.ts` and `useWithdrawStake.ts`; `core/indexer.ts` beside `core/useWatchOrderEvents.ts`). `frontend/tests/lib/marketingWalletScopeFileLevel.test.ts` holds this by whole file, and `frontend/tests/lib/marketingWalletScope.test.ts` holds, by the names each page uses, that no `WagmiProvider` and no wagmi hook is reached. `lib/shared/publicClient.ts` imports no wallet code; wagmi's config (`lib/shared/wagmi.ts`, imported by `app/providers.tsx` only), the connectors and the wallet shims (`lib/shared/devShims.ts`: the dev provider and the test signer) load on the `(app)` and `(tools)` pages only. The development-only debug client (`lib/shared/debugClient.ts`: `window.figaroPublicClient` and the RPC trace log) attaches with the public client, on every page that reads the chain.
