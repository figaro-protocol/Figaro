# The DAO — Design Document

The DAO exists to **bootstrap**: to pay for what the network needs before the
network can pay for it itself, by human judgment, at a tier where human
judgment is appropriate. It is the deliberate counterpart to the uniform meter
that mints designer rewards — that mechanism refuses to judge which
contributions matter more than their use, and this body does nothing else.

This document owns what the DAO is for, how it acts, and how it ends. Its 300M
florins are one row of the allocation table in `docs/FLORIN_TOKEN.md`; the
meter it stands beside is `docs/DESIGNER_REWARDS.md`.

---

## The 300M is a grant, not an income

The DAO's allocation is a one-time treasury grant, minted to the DAO wallet at
genesis with no vesting and no unlock. It is not a stream, not a share of
anything, and not replenished by the protocol. The DAO spends it by judgment;
the designer rewards reach only the designers of record of process designs
(`docs/DESIGNER_REWARDS.md` § "Who earns"), and nothing on chain gives the
DAO's wallets a share of them.

Do not conflate the grant with the 600M reserved for designer rewards. They are
different objects at different tiers with different mechanisms: the grant is
held and spent by human decision; the reserve is minted lazily by per-period
usage claims and no one decides who receives it.

---

## DAO governance is NOT Core governance

The Core has no governance and never will — no admin and no vote
decides a resolution. Nothing moves a bonded commitment but its buyer.

The DAO governs **its own treasury**: what the 300M is spent on, which public
goods to fund, which programs to stand up, who gets paid for what. That is the
human-judgment layer, and it reaches nothing else. A DAO vote can move the
DAO's tokens; no DAO vote can touch a commitment, a bond, a registry binding,
or a resolution.

Collapsing these two is the error this section exists to prevent. They are
different objects at different tiers, and the prohibition on governance over
resolution in the Core says nothing about a body governing its own wallet.

---

## The three ways it can spend

Nothing gates which — these are treasury acts, DAO-decided at any time, with
nothing hardcoded:

1. **Stand up a public-goods program** — fund a grant, a bounty, or a commons
   initiative by ordinary token transfer at its own discretion. There is no
   crowd, donation, or match-round mechanism: the DAO decides and pays.
2. **Pay a third party directly** for services rendered — marketing, design,
   audits, anything — as an ordinary token transfer. No protocol involvement
   and no bond: this is trust-based payment, the same as any organization
   paying an invoice.
3. **Procure through the protocol as buyer** when the payment should be bonded
   and atomically resolved rather than trusted.

---

## Who holds the treasury

The treasury is held by a multisig wallet: a treasury decision is its signers'
act under the wallet's threshold, the signer set changes only by the signers'
own act, and no florin carries a vote (`FLORIN_TOKEN.md` § "What the token is
not"). No vault contract exists or is needed; the arrangement is composed, not
written, and it reaches no bond, no commitment, no registry binding and no
resolution (§ "DAO governance is NOT Core governance").

The DAO meets the ecosystem through one operator account, which holds the DAO's
member profile and is its buyer of record when it procures through the protocol
and its seller of record when it sells. The treasury funds that account per
procurement, so what the operator can spend is bounded by what the treasury
hands it for one trade. The operator account is created, and the treasury's
authority over it granted, before the DAO's member profile is registered under
it; the treasury wallet itself holds no profile.

The concrete form of all this (the multisig's signer set and threshold, the
code the operator account carries, the addresses) is deployment configuration,
recorded for each network when that network deploys and changed as the DAO
sees fit; it is never design, and this document states none of it. The release
gate owns the procedure that stands it up (`RELEASE_READINESS.md` Task 9).

---

## What it supports that the meter does not

The meter counts process designs alone: each seller of a resolved process is
one count of the process design its first order names (`docs/DESIGNER_REWARDS.md`). Whoever
develops a clause or a registered agreement for others to compose earns
nothing from the reserve for it. Funding that work, when it is funded, is one
of the DAO's judgments, by the three paths above, case by case. The DAO
carries no projected yield and no income forecast, and none should be added.

**Beyond the sunset.** Each half-year with counted use releases a
thirty-second of what is left of the designers' reserve, so the release shrinks
period after period, and counting ends after the 256th. What sustains the commons afterwards is whatever remains of the 300M —
a grant spent down, not an annuity.

---

## The mortality doctrine

**The DAO's life IS its treasury.** When it runs dry, governance exits to the
community: donations sustain it if the community wants it sustained; otherwise
it dies.

There is no self-perpetuation right — no switch to flip, no charge it can raise,
and no protocol lever reachable by a DAO vote. The Core-governance boundary
above is absolute, and a body that cannot reach the protocol cannot vote itself
an income from it.
