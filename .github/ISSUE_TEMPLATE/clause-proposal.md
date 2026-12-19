---
name: Clause proposal
about: Propose a new clause for the protocol's permissionless clause registry
title: ""
labels: clause-proposal
---

<!--
  A clause is a spec, not a code change — registering it on the list of keys under the clause kind is
  permissionless and requires no maintainer approval. This issue is for
  discussion before you register, not a gate you need cleared to register.
  See the manual's clause page, https://figaroprotocol.com/docs/protocol/clauses/,
  and the published format, sdk/src/clauses/clause-spec.schema.json.
-->

## What it expresses

<!-- The relationship this clause defines: buyer<->seller or seller<->seller.
     What does agreeing to it commit either party to? -->

## Spec draft

<!-- A draft of the JSON spec (fields, types, constraints), or a link to it in
     a fork/branch. Doesn't need to be final — this is for feedback before
     you pin it. -->

## Composes with

<!-- Which existing clauses (clauses/*.json) this is meant to sit alongside
     or nest under (block.design.article), and why. -->

## Staked-registration acknowledgment

<!-- Registration on the list of keys under the clause kind requires a live ETH stake tied to the
     registering wallet (see src/registries/KeyRegistry.sol and
     script/DeployBase.s.sol for current sizing) — confirm you understand
     registration is permissionless, first-write-wins, and immutable, and
     that a key whose stake is withdrawn can never be registered again. A clause
     earns no reward: rewards go to designers of process designs, by counted use. -->
