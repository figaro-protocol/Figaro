# Reference member profiles — the genesis identities

Each file here is a `MemberProfileMetadata` document — committed seed data for
the wallets the maintainer registers at genesis, `clauses/`' and `process-designs/`'
sibling (clauses are the vocabulary, process designs the worked sentences, these
the speakers). `populate-members.mjs` validates each with the strict SDK
parser (`parseMemberProfileDocument`), pins it through the pin service or the
IPFS node its environment names, and registers it from its owner's wallet —
every member from its own balance (RELEASE_READINESS Task 13). The owner of
each file is the wallet `deployments/<chainId>.expected.json` names for it
(`registrations.members`); `scripts/seed/seed.sh member <file>` runs the
registration with that wallet's signer and refuses a signer whose address is
not the plan's.

- `founder.json` — the founder as a BUYER-side member. `buyerProcessDesigns`
  names each reference process design by its file name in `process-designs/`
  (`{ "processDesign": "freelancer" }`). The seeding computes the key the
  deployment registers that design under (`deployedProcessDesignHash`,
  `frontend/scripts/populate-clauses.mjs`) and pins the profile with that
  `processDesignHash`. The key is derived from the design's files, and the key
  of a design that pins its token follows the token the deployment fills into
  it, so no file stores one. The seller side lands later on the same
  profile.
- `dao.json` — the DAO's identity. Its owner is the DAO's OPERATOR EOA
  (`daoOperator` in the plan): the EOA registers it in a transaction signed
  with its own key (`DAO_OPERATOR_KEY`), staking from its own balance. The
  vault address never registers it (`docs/DAO.md` § "Who holds the treasury").
- `deployer.json` — the deployer's wallet as the test seller of the Sepolia batch
  rehearsal: a member so its usage claim credits; it sells nothing outside that rehearsal.

A registered profile evolves by `updateProfile` — the member's own runtime act,
not seeding; these files are the genesis content, not a mirror of live state.
