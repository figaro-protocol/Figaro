# The DAO — Design Document

The DAO pays for what the network needs that no single party pays for, by
human judgment, at a tier where human judgment is appropriate. This document
owns what the DAO is for, where its funds come from, how it acts, and what it
cannot reach.

---

## What it receives

The DAO's treasury is a Safe, named in each deployment record as
`daoTreasury`. It receives 30% of the order fee that the project's frontend
and the SDK's `commitWithOrderFee` send with each direct-path commit, and the
designer's 60% of an order whose designer is not paid: an order that names no
process design, one nobody registered, one whose designer withdrew the
registration's deposit, or one whose designer's address refuses ETH; and the
founder's 10% when the founder's address refuses it. The fee is a third of the
gas of the order's commit and resolve at the base fee, sent in the same
Multicall3 transaction as the commit (`sdk/src/orderFee.ts`,
`frontend/lib/fee/orderFee.ts`; `docs/DESIGN_DECISIONS.md` § 62).

No contract charges the fee and the Core takes none. The DAO's share comes only
from orders sent through a tool that sends the fee, and only when they are
sent: an order sent another way pays the DAO nothing, and the batch path
carries no fee. When the DAO's address refuses ETH, the tool sends nothing, so
an order the fee would reach is never sent without the DAO's share.

---

## DAO governance is NOT Core governance

The Core has no governance: no admin and no vote decides a resolution, and
only the buyer of a process closes it (`resolveProcess`, `FigaroCore.sol`).

The DAO governs **its own treasury**: which public goods to fund, which
programs to stand up, who gets paid for what. That is the human-judgment
layer, and it reaches nothing else. The signers can move the DAO's funds; no
act of theirs can touch a commitment, a bond, a registry binding, or a
resolution. Nor can they set the order fee: its size and division are the
tool's that sends it, and the DAO is one of its recipients.

The refusal of governance over resolution in the Core says nothing about a
body governing its own wallet: the two are different objects at different
tiers.

---

## The three ways it can spend

Nothing gates which: these are treasury acts, DAO-decided at any time, with
nothing hardcoded.

1. **Stand up a public-goods program**: fund a grant or a commons initiative
   by ordinary transfer at its own discretion. There is no crowd, donation,
   or match-round mechanism: the DAO decides and pays.
2. **Pay a third party directly** for services rendered (design, audits,
   anything) as an ordinary transfer. No protocol involvement and no bond:
   this is trust-based payment, the same as any organization paying an
   invoice.
3. **Procure through the protocol as buyer** when the payment should be bonded
   and atomically resolved rather than trusted.

---

## Who holds the treasury

The treasury is held by a multisig wallet: a treasury decision is its signers'
act under the wallet's threshold, and the signer set changes only by the
signers' own act. No token carries a vote. No vault contract exists or is
needed; the arrangement is composed, not written, and it reaches no bond, no
commitment, no registry binding and no resolution (§ "DAO governance is NOT
Core governance").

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
gate owns the procedure that stands it up (`SHIP_READINESS.md` Task 9).

---

## What it supports that the fee does not

The fee pays the designer of a process design. Whoever develops a clause or a
registered agreement for others to compose is paid nothing by it for that
work. Funding that work, when it is funded, is one of the DAO's judgments, by
the three paths above, case by case. The DAO carries no projected yield and no
income forecast, and none should be added.

---

## What sustains it

The DAO's funds are its share of the fee and whatever it is given. There is no
other source: no charge it can levy, no switch to flip, and no protocol lever
its signers can reach. The Core-governance boundary above is absolute, and a
body that cannot reach the protocol cannot vote itself an income from it.
