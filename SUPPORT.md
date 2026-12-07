# Support

Figaro is a protocol project developed in the open. This file says where to
look and how to ask.

## Before asking

- **`README.md`** — what the repository contains and how it is laid out.
- **`docs/`** — the canonical documentation. Start at `docs/README.md`
  (the doc map + ownership map + reading path).
- **`CONTRIBUTING.md`** — local setup, the test commands, repository conventions.
- **`docs/DESIGN_DECISIONS.md`** — read this before reporting anything that
  looks like a bug in the Core; the deliberate patterns are cataloged there.

## Asking

- **A bug** — open an issue with the bug-report issue form.
- **A protocol or design question** — open a GitHub discussion, or a regular
  issue if discussions are not enabled.
- **A security vulnerability** — do not open an issue. Follow `SECURITY.md`.

## What each release receives

- **A deployed contract** is never patched, and receives no update at any
  time. It has no admin, no pause and no upgrade. A fix is a new contract at a
  new address in `deployments/<chainId>.json`, and each party moves to it one
  trade at a time (`SECURITY.md` § "Incident response"). A process open on the
  earlier contract stays there and closes there.
- **The SDK** (`@figaro-protocol/sdk`): only the latest published release
  receives fixes, security fixes included. An earlier release stops receiving
  them on the day the next one is published.
- **The relay** (`figaro-sequencer`): only the latest release receives fixes,
  on the same rule. A release serves the verifiers that pin its proof
  program's key; its release notes name them.
- **The site**: one version is live at a time, and it is the only one served.

## What this is not

There is no paid support, no SLA, and no guaranteed response time. Questions
are answered on a best-effort basis.
