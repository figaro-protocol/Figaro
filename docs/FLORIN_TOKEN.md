# The Florin — Design Document

The florin is Figaro's own token. It is a Schelling point, and a utility token
wherever a designer gates a process with it: the florin is then the door to
that process (§ "What a designer may do with it"). This document owns what the token is, what it is not, its name, the whole
of its supply and how that supply is allocated, and the contract that enforces
those limits.

Two subjects have their own documents: what the DAO is for and how it spends is `docs/DAO.md`;
how the 600M is earned and paid is `docs/DESIGNER_REWARDS.md`. Contract
surfaces are the NatSpec of `src/rewards/`.

---

## Why a native token

The Figaro protocol does not need a native token for security. The bonding
mechanism's equilibrium holds regardless of which ERC-20 the parties use. The protocol stays token-agnostic for bonding, resolution, and
every coordination primitive, and the florin changes none of that.

The token serves a different purpose: **it is a coordination Schelling point,
and a utility token wherever a designer gates a process with it.**

That the florin can be such a point is a judgment, argued in the paper "The
Florin: A Schelling-Point Token Issued at Zero" (`/papers/florin-schelling-point-token`):
participants converge on one unit because others do, never because an authority
enforces it. The code gives the token no other role. It carries no claim on
revenue, no governance right and no staking function (`src/rewards/FlorinToken.sol`
has `mint`, the minter registry and the ERC-20 and permit functions, nothing else).
A gate is no role in that code: it is a term the parties of a process sign
(§ "What a designer may do with it").

### What the token is not

- **Not a security mechanism.** Cooperation comes from the bonding
  equilibrium, not from token staking or slashing.
- **Not governance.** Minimizing governance is a security property. Every
  governance parameter is an attack surface. The protocol has no admin
  backdoor, no timeout, no arbiter. A governance token would reintroduce
  the discretionary power the protocol was designed to eliminate.
- **Not required for participation.** The protocol gates no order creation,
  bonding or resolution behind a token: that would reintroduce infrastructure
  rent, and the protocol's permissionless nature is load-bearing. Any ERC-20
  token can be a process's token. A designer's gate binds only the processes run
  from its own process design (§ "What a designer may do with it").
- **Not resolution-anchored emission.** The florin is **not minted on
  `resolveProcess`**. There is no per-resolution reward path.
- **Never market-touched by the treasury or the founder.** The token's NatSpec
  (`src/rewards/FlorinToken.sol`) states it, and no contract enforces it: neither
  the DAO treasury nor the founder ever sells, buys, or provides liquidity on any
  market; the first price is a stranger's to name.

### What a designer may do with it

This section owns how the gate works. A process design may fix the florin as
its token, as it may fix any token (`clauses/figaro-utility-token.json`, the
design-scoped denomination pin). Every process run from it is then priced and
bonded in florins, so a party takes part only with florins to bond and pay. The
gate is a term the parties sign; the token contract has no function for it. The
Core reads no term and enforces only one token per process
(`src/core/kernel/FigaroCore.sol`, `TokenMismatch`); the signer's tool refuses a
commitment in another token (the SDK's sign gate, `sdk/tests/florinTwins.test.ts`).
The florin is then the door to that process, and in that process a utility token.

Any wallet may register a process design that fixes the florin
(`src/registries/KeyRegistry.sol`, `register`). The reference process designs
include five: florin-gated twins of the logistics designs,
`process-designs/*-florin.json` (the import chain, local commerce, and one
single-order design over each transport agreement), each composing its
original's agreements unchanged plus the pin, filled at seeding with the
deployment record's `florinToken` (the written file's `deployTimeCurrency`, read
by the SDK's `deployTimeCurrencyOf`). The pin is a term of the twin, so each twin
has its own `processDesignHash`. Each original stays registered beside its twin
and open to any ERC-20 token, and whether parties run either form is theirs to
decide. The gate is the designer's choice, never the protocol's. The designer
rewards count a twin and its original by the same rule, each a process design
of its own (`DESIGNER_REWARDS.md`); no rule prefers the florin.

---

## Name

**The florin.** Ticker **FLORIN**, symbol **ƒ** (U+0192).

Figaro is the protocol; the florin is its token. The unit is a **common noun** —
lowercase in prose, natural plural "florins" — because a real currency is a
common noun with a symbol, not a perpetually-capitalized brand.

**The rule this name obeys: a token name DENOMINATES, it never DESCRIBES.** A
name that describes the service reads as a substitutable product brand (the
"Filecoin mismatch"). Historical currency names come mostly from four sources —
weights (peso, lira, pound), places (dollar ← thaler; florin ← Florence),
persons (bolívar, napoleon), and material (guilder, złoty). The florin is the
archetypal trade denomination: the fiorino d'oro (1252) held its unit across
jurisdictions for centuries, which is the job a trade unit does. The name also
plugs into a claim the corpus already makes — the florin era is the era of
double-entry bookkeeping, and a process is framed as a self-closing ledger
period.

The ticker is the full word because FLO, XFL, and FLR are taken or adjacent.
The symbol ƒ is the orphaned guilder/florin sign: universal font support, and
the initial of Figaro — the visual protocol↔unit bridge.

---

## Allocation (canonical, 1B total)

| Allocation | % | Tokens | Distribution |
|---|---|---|---|
| **Founder** | **7%** | **70,000,000** | Genesis mint to founder wallet — **no vesting, no unlock** |
| **Supporters** | **3%** | **30,000,000** | Genesis mint to supporters wallet (friends & family / early supporters) — **no vesting, no unlock** |
| **DAO**      | **30%** | **300,000,000** | Genesis mint to DAO wallet — **no vesting, no unlock**. What the DAO is for: `DAO.md` |
| **Designer rewards** | **60%** | **600,000,000** | The cap of `RpgfMinter`, minted only by claim to the designers of record of process designs, and never minted whole. Who earns, the meter and the schedule: `DESIGNER_REWARDS.md` |
| **Total** | **100%** | **1,000,000,000** | |

The table is the deploy script's (`FOUNDER_ALLOC`, `SUPPORTERS_ALLOC`,
`DAO_ALLOC`, `RPGF_ALLOC` in `script/DeployBase.s.sol`); the token holds only
`MAX_SUPPLY` and each minter's cap. The DAO's 300M and the designers' 600M are
different objects: `DAO.md` § "The 300M is a grant, not an income".

### Rationale

- **No vesting for the founder, supporters, or DAO.** Vesting protects investors
  from founders who abandon a project, and there are no investors. The DAO needs
  its tokens at genesis to bootstrap from the start (`DAO.md`).

- **No resolution-anchored emission.** Coupling the token to each resolved
  process invites gaming and puts the florin on the Core's path. The Core names
  no rewards contract; use is counted by a separate call after the closing
  (`DESIGNER_REWARDS.md` § "Counting follows the resolve"). A count can still
  be fabricated, and nothing prevents it: what it costs, what answers it and
  what its florins are worth are told in `DESIGNER_REWARDS.md` § "The meter is
  uniform".

- **No token sale.** The florin is never sold, in any form: no ICO, IDO, SAFT
  or presale. There is no investment contract.

- **Total supply of 1,000,000,000.** Round and memorable.

- **ERC-20 with EIP-2612 permit.** The common standard, so any wallet and any
  process can hold and bond it as any other ERC-20 token.

- **Immutability.** No contract of the florin stack can be upgraded, paused or
  reconfigured: `FlorinToken`, `RpgfMinter` and `UsageCounter` have no admin. If
  one is wrong, a new one is deployed and holders move to it.

---

## FlorinToken mechanics

The NatSpec of `src/rewards/FlorinToken.sol` states the minter registry
(`registerMinter`, `minters`, `totalRegisteredCap`), the cap check in `mint`,
and `renounceDeployerMint`.
After renounce, no new minters can be registered and the deployer can never
mint again. What the code shows and a reader may miss:

- `registerMinter` refuses a second registration only of a minter whose cap is
  above zero. A minter registered with a cap of zero is no minter (`mint`
  refuses it) and can be registered again.
- The `SupplyCapExceeded` check in `mint` cannot fire while the registered caps
  sum to at most `MAX_SUPPLY`. It stays so the cap is stated in the token
  itself (`docs/DESIGN_DECISIONS.md` § 28).

---

## Deployment flow

`_deployFlorinAndMinter` and `_mintGenesisAndRenounce` in
`script/DeployBase.s.sol` hold the sequence, and every script that deploys the florin runs them.
The one constraint on its order: `registerMinter` works only before
`renounceDeployerMint`, which cannot be undone, so `RpgfMinter` must exist and
be registered at genesis. After the renounce, the deployer's own minter is
exhausted at 400M, `totalRegisteredCap` is the full 1B, and no minter can be
registered again: the 600M can come only through `RpgfMinter`'s claims.
