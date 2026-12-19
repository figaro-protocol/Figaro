# The cryptography Figaro rests on

Figaro writes no cipher, curve or hash of its own. It uses those of other
teams. This page lists each one: where Figaro uses it, who maintains it, what
breaks if it fails, whether a quantum computer would break it, and what is done
then.

It covers cryptography alone. The services a trade passes through, such as a
node or a relay, are in `docs/VERIFICATION_MAP.md` § 15. The libraries the
contracts trust are in `docs/AUDITOR_HANDOVER.md` § "Actors, privileges and
external dependencies". How a dependency is added or updated is in
`CONTRIBUTING.md` § "Dependencies".

**How to read "quantum".** *Breaks*: a large enough quantum computer finds the
private key from the public one (Shor's algorithm). *Holds*: the known quantum
attack (Grover's algorithm) only shortens a search that stays out of reach; of
those listed, AES-128 has the least margin. No quantum computer that breaks any
of these is known to exist.

## What the contracts rest on

No key can change these contracts (`docs/DESIGN_DECISIONS.md` § 3). The remedy
for a failure is always a new deployment, which parties move to one trade at a
time. Trades already open stay where they were opened.

| Cryptography | Where | Maintained by | If it fails | Quantum | What is done then |
|---|---|---|---|---|---|
| ECDSA over secp256k1, recovered by the chain (`ecrecover`) | `FigaroCore.commit` checks both parties' signatures; the florin's `permit`; every account's own transactions | Ethereum's client teams; the Solidity wrapper is OpenZeppelin's `ECDSA` | Whoever can forge a wallet's signature can commit it to an order, take the tokens it approved, and send transactions as that wallet. Every Ethereum account has the same exposure | Breaks | Revoke approvals. Ethereum plans accounts with other signatures (https://pq.ethereum.org). `resolveProcess` and the attestation calls check who called, not a signature, so a buyer whose account has moved to a new key at the same address still resolves. `commit` accepts ECDSA alone, so new orders need a new Core |
| Keccak-256 | Every order and process hash, agreement root, clause key, EIP-712 digest and state root | Ethereum's client teams | Two contents could share one fingerprint: a party could present terms other than those signed | Holds | A new Core over another hash. Ethereum itself rests on the same function |
| Merkle proofs | `AttestationCoordinator`, `UsageCounter` (OpenZeppelin `MerkleProof`) | OpenZeppelin | A clause could be attested that is not in the agreement | Holds, as Keccak-256 does | A new coordinator or counter beside the same Core |
| ECDSA inside Permit2 | `WitnessSwapAndCommitCoordinator`, for a bond paid through a swap | Uniswap Labs | A forged signature could move what the wallet approved to Permit2 | Breaks | Revoke the Permit2 approval, hold the bond's token and commit on the Core directly |

## What the batch path adds

| Cryptography | Where | Maintained by | If it fails | Quantum | What is done then |
|---|---|---|---|---|---|
| **BN254**, the curve the chain checks the proof over | The SP1 verifier that `FigaroBatchVerifier` binds for good | Succinct (SP1 and its verifier); Ethereum's client teams (the curve operations) | One forged proof could take every allowance given to the batch verifier and every bond it holds. **The Ethereum Foundation has advised since December 6, 2026 that BN254 be treated as insecure** | Breaks | Revoke approvals to the batch verifier and trade on the direct path. A new batch verifier once SP1 proves over another curve: `docs/DESIGN_DECISIONS.md` § 51, with what that does to designer rewards. BLS12-381, the curve SP1 is moving to, also breaks under a quantum computer, so that move is not the last one |
| SP1, the proving system | `prover/program`, `prover/script`, `prover/sequencer` | Succinct | A proof of something the program never computed, with the result above | The last step is BN254, so breaks | The same. An SP1 release that changes the proof program's key needs a new batch verifier |
| ECDSA over secp256k1, recovered inside the proof program | `recover_signer` in `prover/lib/src/eip712.rs`, with Succinct's patched `k256` and `ecdsa` | RustCrypto; Succinct for the patch | As for the Core's signatures. A change on the chain that retires an account's old key does not reach this check: the proof program would still accept the retired key | Breaks | Revoke approvals to the batch verifier. A new proof program and verifier |

## What the parties' tools add

These can be replaced in a release of the SDK or the site. No deployment
changes.

| Cryptography | Where | Maintained by | If it fails | Quantum | What is done then |
|---|---|---|---|---|---|
| X-Wing (X25519 with ML-KEM-768), for sealed messages: the scheme every new key is made under | `sdk/src/handoff/`, on `@noble/post-quantum` | Paul Miller (noble), whose ML-KEM code has had no independent audit; X-Wing is an Internet-Draft, not a standard, over ML-KEM, which is one (FIPS 203) | Both halves must fail. Whoever kept a sealed message then reads the order in it, private fields included. No token moves | Holds: ML-KEM is made for it | A third scheme beside these: a member publishes its key under a named scheme (`SEALING_KEY_SCHEME`). What was already sent cannot be protected afterward |
| Key agreement over secp256k1, for messages to a key made before X-Wing | `sdk/src/handoff/`, on `@noble/curves` | Paul Miller (noble); the construction is this project's and has had no outside review | As above | Breaks, and **a message copied today can be opened on the day it does** | The member publishes a new key, and nothing more is sealed under this scheme |
| HKDF-SHA-256 and AES-256-GCM | The same messages, and the encrypted export of private entries (`frontend/lib/data/holdingsFile.ts`) | Paul Miller (noble) for HKDF; the browser's or Node's Web Crypto for AES | Sealed content is read or altered | Holds. The export's key comes from a wallet signature, so it falls with the wallet's key | A new scheme, as above |
| Random numbers | Keys, message nonces and the values that blind private fields, from the browser's or Node's Web Crypto | The browser's maker; Node | A guessed key opens a message; a guessed blinding value exposes a short private field | Holds | Update the browser or Node, make new keys |
| MLS, X25519, Ed25519 and ChaCha20-Poly1305 | The XMTP messaging network, under the project's own sealing (`frontend/lib/data/handoff/xmtpChannel.ts`) | XMTP | The network or a listener holds the sealed message, which stays sealed by the rows above | Only the message that opens a conversation is protected, by XMTP's own account (https://docs.xmtp.org/protocol/security) | Use another carrier, or a link |
| SHA-256 and Keccak-256 content addresses | IPFS content, checked in `sdk/src/contentAddress.ts` | viem and noble | A gateway could serve other bytes under one address. A clause, agreement or order is also checked against the chain's Keccak-256 fingerprint | Holds | Read and publish under another hash; the address names its own |
| P-256, P-384, P-521 and Ed25519 signatures | Credentials a party presents: `sdk/src/sdJwtVc.ts`, `sdk/src/x509.ts` | Paul Miller (noble); the issuers choose the algorithm | A forged credential passes the check | Breaks | Register another verifier under the standard its issuer moves to |
| The policy signer's keystore: scrypt or PBKDF2, AES-128-CTR, Keccak-256 | `sdk/src/signer/keystore.ts`, the Ethereum keystore format | Node's crypto module | Whoever has the file and breaks it has the agent's wallet | Holds; the passphrase is the weaker part | Move the tokens to a new wallet |

## What a release rests on

| Cryptography | Where | Maintained by | If it fails | Quantum | What is done then |
|---|---|---|---|---|---|
| Sigstore signatures | The attestations of the SDK, the relay's binaries and the site's export | Sigstore, GitHub, npm | A changed package could carry a valid attestation | Breaks | Build from source and compare (`docs/SITE_RELEASE_CHECK.md` for the site) |
| TLS certificates | The site, the nodes it reads, the package registries | The certificate authorities | A changed page or package is served | Breaks | Nothing in this project replaces TLS. The wallet's own display of what it signs is the last check |
| The deployer's hardware wallet, ECDSA over secp256k1 | Deployments, and the florin's minter list until the deployer renounces it | Ledger | Someone else deploys as the project, or registers a minter before the renounce | Breaks | Deploy from a new wallet. After the renounce the key has no power over the contracts |

## What would be lost for good

Most failures above end with a move to something new. Three do not:

1. **Tokens approved to, or held by, a contract whose cryptography breaks.** An
   approval can be revoked in time. A bond in an open trade leaves only when the
   buyer resolves.
2. **What a sealed message says**, if someone kept a copy.
3. **Designer rewards for a second batch verifier**, once the florin's deployer
   has renounced (`docs/DESIGN_DECISIONS.md` § 15 and § 51).

## How a failure is noticed

- **Published advisories on packages**: CI reads them on every pull request and
  every week (`.github/workflows/supply-chain.yml`,
  `scripts/check-sp1-advisories.mjs`).
- **Everything else**: nothing automated. The BN254 warning was a blog post, and
  no check here would have found it. Before each release the maintainer reads
  the Ethereum Foundation's blog, https://pq.ethereum.org, and the releases and
  open pull requests of SP1, noble and OpenZeppelin, and corrects this page.
