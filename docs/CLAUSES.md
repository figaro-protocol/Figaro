# Clauses — adding one here, and why the format has its limits

A clause is data: a JSON spec, registered in the list of keys under the clause
kind. The builder's description of it is public, and this file does not repeat
it:

- the format, its hashes and its registration: the manual's page
  `docs-site/site/protocol/clauses.mdx`, served at `/docs/protocol/clauses/`;
- the normative definition, for a tool in any language, the field tree of a
  private set included: `sdk/src/clauses/clause-spec.schema.json`;
- the SDK's engine: `sdk/README.md` § "`@figaro-protocol/sdk/clauses` —
  Clause-Spec Format + Content Encoding";
- how to write a clause, when a value deserves one, and when to merge or split
  two: `ecosystem-agents/figaro-clause-designer.md`, Steps 1 and 2.

This file holds what a contributor needs beside them: the checklist for adding
a clause to this repository, and the reasons behind the format's limits. The
list of clauses is the directory `clauses/`, and its count is derived, never
stored.

## Adding a new clause — checklist

A new clause is a spec plus a registration, nothing else. The proof program
reads no clause, so the proof apparatus needs no step, and no contract
validates content, so no validator step exists.

1. Write the spec at `clauses/<clause>.json`. It is the canonical spec and the
   registry's seed data; nothing bundles a copy.
2. Express every attribute, as zero, empty or `null`, never absent. The one
   exception is `emptyAnchor`, which is present only as `true`, so a clause
   that commits content leaves it out. The conformance suite
   (`sdk/tests/clauses/schema-conformance.test.ts`) reads each spec in
   `clauses/` as a fixture and holds this rule. It binds this repository's
   specs only: readers treat an absent attribute as its empty value, so a
   stranger's sparser spec works.
3. Register it: `frontend/scripts/populate-clauses.mjs` pins the spec to IPFS
   and calls `register(kind, key, contentURI)` on the list of keys under the
   clause kind, with the stake; the key is `computeClauseKey(spec)`. The
   Solidity deploy scripts register no clause. No interface step exists: every
   surface reads the clause set from the list of keys and each spec from IPFS.

The surfaces that move with a spec, each held by a check:

| Surface | What holds it |
|---|---|
| The spec's verdicts and bytes | `sdk/tests/clauses/engineVectors.test.ts`, `clauseFuzz.test.ts`, `safeRegex.test.ts` (each pattern in `clauses/` against `RegExp`) |
| The block's phase order | `frontend/tests/lib/blockDesignPhaseReads.test.ts`, `sdk/tests/clauses/blockPhase.test.ts` |
| No code reads a field by its name | `frontend/tests/lib/noFieldNameReads.test.ts` |
| The agreement and process design schemas, against the composer and the builder | `sdk/tests/documents/schema-conformance.test.ts` |
| A clause naming outside contracts per chain | `sdk/tests/clauses/klerosCourts.test.ts` and `klerosCoreCourts.test.ts`, against the court lists read on each chain (`test/fixtures/kleros-courts.json`, `sdk/tests/fixtures/kleros-core-courts.json`) |
| A choice field is a bounded `enum` | a commit guard in the maintainer's private tooling |

On the devnet a redeploy (`FORCE_REDEPLOY=1 scripts/devup.sh`) seeds a fresh
list of keys from `clauses/`, so a spec there is edited in place and its
`version` is not bumped for the edit. On a
public chain a registered spec never changes: a change outside `block` is a
new spec and a new key.

A spec and its registration that drift apart leave the clause unread: a
document at `contentURI` whose spec, without `block`, does not hash to the
registered key, or a key with no pinned spec, is absence to every reader.

## Why the format has these limits

Anyone registers a spec, and every party's tool reads it before it signs. Each
limit keeps one property: two readers in two languages give one verdict, and a
hostile spec cannot make the sign gate's work large.

- **An `enum` names at most 256 values.** A value encodes as its `uint8`
  position.
- **An attribute stands only on a field of its own type.** `min` on a string
  field, or `values` on a boolean one, is refused. A reader that ignored it
  and a reader that applied it would give two verdicts on one value. An
  attribute no reader knows is still accepted: the set is open.
- **An `integer` stays inside ±(2^53 − 1), and a `bigint` is a decimal
  string.** A JSON number past 2^53 is rounded by the readers of most
  languages, so a larger integer would not read the same everywhere. The same
  bound holds for every integer a spec declares.
- **No string holds a lone UTF-16 surrogate.** `JSON.parse` keeps one, and a
  strict reader such as Rust's `serde_json` refuses it, so no party signs
  content another reader cannot read.
- **A pattern is written in a portable core.** Regex libraries in different
  languages read other constructs differently; the core is what they read
  alike. A pattern is untrusted, so the SDK never runs it by backtracking,
  which takes exponential time on `(a+)+$`: it runs a Thompson automaton,
  linear in the value's length (`sdk/src/clauses/safeRegex.ts`).
- **A pattern's expanded size is bounded at 4,096, one value's work at
  4,194,304, and one content's work at 16,777,216.** The size counts every
  state of the automaton, so nesting cannot hide cost: `(?:(?:a)*)*` counts
  five, and the longest pattern in `clauses/` counts 129. The work of a value
  is its length times its pattern's size. Under these bounds a pattern of size
  4,096 runs on up to 1,024 characters, and one content holds 1,925 32-byte
  hashes. The costliest content found at the edge took the SDK about 0.6
  seconds (`docs/DESIGN_DECISIONS.md` § 42).
- **A `default` lies within its field's own bounds.** A default fills content
  the parties sign, and content past `min`, `max`, `minLength`, `maxLength`,
  `pattern`, `minItems` or `maxItems` does not validate, so an order that kept
  the default could not be signed.
- **A location's grain is capped by its disposition.** Each public cap is the
  finest grade whose cells are, on average, no smaller than a six-character
  geohash cell at 45 degrees of latitude, about 0.53 km²: H3 resolution 8
  averages 0.74 km², S2 level 13 1.27 km², and an Open Location Code of length
  6 is 0.05 degrees a side. Each private cap is the standard's finest grade,
  except geohash's, which stops at 12 characters (`docs/DESIGN_DECISIONS.md`
  § 37). A geohash's grain is its length. A value that is no code of its
  standard is refused: a geohash is written in its lowercase base32 alphabet.
- **`emptyAnchor` is never declared beside a top-level `default`.** A default
  fills the signed content, and the empty anchor has none.
- **`version` is an integer, never semver.** Semver is a promise of
  compatibility to consumers that resolve a range of versions. Here a consumer
  names one exact key, every change outside `block` makes another key, and in
  a registry where the first write wins a claim of compatibility is data
  nobody can check. Two specs' compatibility, where it matters, is derived by
  diffing the two documents.
- **A Kleros clause names a court by its policy name, never its number.**
  Kleros numbers its courts per deployment: the "Non-Technical" court is
  number 2 on Ethereum mainnet, and number 2 on Ethereum Sepolia is another
  court. KlerosLiquid reads a number past its list as the General Court, and
  KlerosCore reads 0 or a number past its list the same way, so a stored
  number would put a dispute in the wrong court with no error.
