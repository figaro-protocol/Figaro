# Checking the site's release

This document tells a reader how to build the site's static export from a clean checkout, how to compare it with the one the project's workflow built, and how to check the attestation on that export. It covers the file tree the site ships. It does not cover the host that serves it, the domain, or the pin of the export on IPFS. The upload is the maintainer's act and no workflow does it.

## What the workflow does

`.github/workflows/site-export.yml` runs on every push to `main` or `develop` that touches the site, on every pull request that does, and on a manual run. It uses no secret and publishes nothing.

1. Two legs, `ubuntu-24.04` and `ubuntu-22.04`, each check out the commit, install every package with `npm ci`, and build the export for chain 11155111 (`NEXT_PUBLIC_CHAIN=sepolia`, which compiles in `deployments/11155111.json`, and the one free public endpoint named in `NEXT_PUBLIC_RPC_URL_BY_CHAIN`). The steps are those of `docs/LOCAL_DEV.md` § "Public site export".
2. Each leg runs `scripts/check-export-no-personal-info.mjs` over the export, serves it as plain files with `frontend/scripts/serve-export.mjs`, reads seven pages over HTTP, and checks that an unknown page answers 404.
3. Each leg writes a list of every file's sha256 (`scripts/site-export-digest.mjs list`) and a deterministic archive of the export, and keeps both as a run artifact.
4. The `compare` job reads the two lists. It fails, and names each file that differs, unless the two exports are byte-equal.
5. On a push or a manual run, the `attest` job signs the 24.04 archive with a GitHub build-provenance attestation, and keeps the archive, its checksum, the file list and the attestation bundle in the artifact `site-export-attested`.

## Check a release of the site

You need `gh` (GitHub's command line) and the artifact of a run.

1. Download the artifact: `gh run download <run-id> --repo figaro-protocol/Figaro --name site-export-attested`.
2. Check the archive against its checksum: `sha256sum -c site-export.tar.gz.sha256`.
3. Check who built it: `gh attestation verify site-export.tar.gz --repo figaro-protocol/Figaro`. The answer names the repository, the commit and the workflow run (`.github/workflows/site-export.yml`) that built the archive. To check without a network, add `--bundle site-export.attestation.jsonl`.
4. Check that the archive is the site you are served. Unpack it and list it: `mkdir out && tar -xzf site-export.tar.gz -C out && node scripts/site-export-digest.mjs list out`. The last line, `tree <sha256>`, equals the last line of `files.sha256` in the artifact.

## Rebuild it yourself and compare

1. Clone the repository and check out the commit the attestation names.
2. Install Node.js of the version in `.nvmrc`, and Tectonic at the release the `tectonic` line of `tool-versions` states (the build typesets each paper's PDF with it).
3. Run the steps of `docs/LOCAL_DEV.md` § "Public site export" with `NEXT_PUBLIC_CHAIN=sepolia`, `NEXT_PUBLIC_XMTP_ENV=production` and `NEXT_PUBLIC_RPC_URL_BY_CHAIN='{"11155111":"https://ethereum-sepolia-rpc.publicnode.com"}'` set, and no `NEXT_PUBLIC_IPFS_API_URL` (a public build refuses one).
4. Run `node scripts/site-export-digest.mjs list frontend/out my-files.sha256`, then `node scripts/site-export-digest.mjs compare my-files.sha256 files.sha256`. It names each file that differs and exits 1, or prints that the two exports are byte-equal.

## What this does not show

1. The list of file hashes is not an IPFS content address. A reader needs no IPFS tool to check it. The pin and its address are the maintainer's, and this document does not give one.
2. The workflow builds with the free public endpoint above and no site address (`NEXT_PUBLIC_SITE_URL` unset). The site the maintainer uploads sets its own values, so its files differ from the workflow's in those places. The attestation is about the workflow's export of a commit, not about the uploaded files.
3. The attestation says which workflow run built the archive. It does not say the source is free of faults. The checks of `docs/VERIFICATION_MAP.md` say that.
4. A run shows that its own commit builds the same on two machines, and says nothing of another commit. Run 50142581676, at `138f2d338`, built 3,840 byte-equal files (`docs/VERIFICATION_MAP.md` § 15).
