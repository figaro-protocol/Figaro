#!/usr/bin/env bash
#
# lint-contract-surface-read.sh — every public piece of a contract has a reader,
# or a recorded reason to stay.
#
# For every contract (not an interface) under src/core, src/registries
# and src/composability, each external or public function, each
# public state variable (its getter) and each event the contract itself
# declares must either:
#   1. be named by a reader outside the tests and the ABI lists: another
#      contract under src/ (src/mocks and src/echidna are test apparatus),
#      the deploy scripts under script/, sdk/src (abis.ts there, and in its
#      registries/ and composability/, are ABI lists), frontend/ (its tests and
#      public/ excluded), prover/sequencer/src, scripts/ or
#      ecosystem-agents/runtime; or
#   2. have a line in scripts/contract-surface-read.allowlist, written
#      `Contract.piece  <reason>`, whose reason cites an entry of
#      docs/DESIGN_DECISIONS.md as `DESIGN_DECISIONS.md § <n>` (the entry must
#      exist), or reads `removed by the key change` for a piece the next
#      change of the verification key removes, or reads `awaiting the
#      maintainer's ruling` for a piece this guard found that is not yet ruled
#      (the clean line counts these, so they stay in sight).
#
# A reader is a whole-word mention of the piece's name in code, comments
# stripped; in Solidity a declaration (`function x(`, `event X(`, as in an
# interface) is not a mention, and neither is a guard under scripts/lint-* or the
# mutation script scripts/test-formal-mutants.py, which quotes a source line to change it. The match is by name, so a common name read elsewhere for another
# purpose passes: the guard catches surface nothing names at all, and never
# proves a reader reads this contract's piece. A piece inherited from a
# library (an ERC-20's transfer, EIP-712's eip712Domain) is not the contract's
# own and is not checked.
#
# An allowlist line for a piece that has a reader, or for a piece no contract
# declares, fails too, whatever its reason reads: the list says only what is
# true. The finding names the allowlist's line number.
#
# The ABIs are read from forge's build artifacts (out/), which pre-commit's
# `forge build` has just written.
#
# Usage:
#   bash scripts/lint-contract-surface-read.sh             — 1 when a piece has no reader and no line
#   bash scripts/lint-contract-surface-read.sh --self-test — fires on an unread piece, a stale line
#                                                            of each reason kind, a line for a read
#                                                            piece and a line citing no entry; quiet on a
#                                                            read piece and a listed one
#
# Exit code: 0 on clean, 1 on any finding.

set -uo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
TAG="[contract-surface-read]"

IFS= read -r -d '' PY <<'PYEOF' || true
import json, os, re, subprocess, sys

TAG = "[contract-surface-read]"
DIRS = ["src/core", "src/registries", "src/composability"]
READER_ROOTS = ["src", "script", "sdk/src", "frontend", "prover/sequencer/src", "scripts", "ecosystem-agents/runtime"]
SKIP_PREFIXES = ("src/mocks/", "src/echidna/", "frontend/tests/", "frontend/public/", "frontend/node_modules/",
                 "frontend/.next", "frontend/out/", "frontend/test-results/", "frontend/playwright-report/")
SKIP_FILES = {"sdk/src/abis.ts", "sdk/src/registries/abis.ts", "sdk/src/composability/abis.ts"}
EXTS = (".sol", ".ts", ".tsx", ".js", ".mjs", ".cjs", ".rs", ".sh", ".py")
WORD = re.compile(r"[A-Za-z_][A-Za-z0-9_]*")
KEY_CHANGE = "removed by the key change"
AWAITING = "awaiting the maintainer's ruling"
ALLOW_PATH = "scripts/contract-surface-read.allowlist"

def strip_comments(text, path):
    if path.endswith((".sh", ".py")):
        return "\n".join(l for l in text.split("\n") if not l.lstrip().startswith("#"))
    text = re.sub(r"/\*.*?\*/", " ", text, flags=re.S)
    return re.sub(r"(^|[\s;{}(),])//[^\n]*", r"\1", text)

def own_pieces(src):
    """Names a contract body declares: functions, events, public state variables."""
    src = strip_comments(src, ".sol")
    names = set(re.findall(r"\b(?:function|event)\s+([A-Za-z_]\w*)\s*\(", src))
    for line in src.split("\n"):
        if re.search(r"\bpublic\b", line) and not re.search(r"\b(function|event)\b", line):
            m = re.search(r"\b([A-Za-z_]\w*)\s*(?:=|;)", line.split("public", 1)[1])
            if m:
                names.add(m.group(1))
    return names

def check(pieces, readers, allow, entries, lines=None):
    """pieces: {(contract, piece): declaring path}; readers: {path: token set};
    allow: {(contract, piece): reason}; entries: set of entry numbers;
    lines: {(contract, piece): line number in the allowlist}.
    Returns the list of findings."""
    lines = lines or {}
    out = []
    for (c, p), path in sorted(pieces.items()):
        read = any(p in toks for f, toks in readers.items() if f != path)
        listed = (c, p) in allow
        if read and listed:
            out.append(f"    {c}.{p}: listed in the allowlist, but read — delete the line")
        elif not read and not listed:
            out.append(f"    {c}.{p} ({path}): no reader and no allowlist line")
    for (c, p), reason in sorted(allow.items()):
        if (c, p) not in pieces:
            # A line for a piece no contract declares fails whatever its reason says:
            # a key-change or awaiting line is exempt from citing an entry, never from naming a real piece.
            out.append(f"    {ALLOW_PATH} line {lines.get((c, p), '?')}: `{c}.{p}` names a piece no contract here declares — delete the line")
            continue
        m = re.search(r"DESIGN_DECISIONS\.md § (\d+)", reason)
        if KEY_CHANGE in reason or AWAITING in reason:
            continue
        if not m:
            out.append(f"    {c}.{p}: its allowlist line cites no DESIGN_DECISIONS.md entry")
        elif m.group(1) not in entries:
            out.append(f"    {c}.{p}: its allowlist line cites DESIGN_DECISIONS.md § {m.group(1)}, which does not exist")
    return out

def parse_allow(text):
    """Returns ({(contract, piece): reason}, {(contract, piece): line number})."""
    allow, lines = {}, {}
    for n, line in enumerate(text.split("\n"), start=1):
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        key, _, reason = line.partition(" ")
        c, _, p = key.partition(".")
        allow[(c, p)] = reason.strip()
        lines[(c, p)] = n
    return allow, lines

def self_test():
    rc = 0
    pieces = {("Reg", "read"): "src/registries/Reg.sol", ("Reg", "unread"): "src/registries/Reg.sol",
              ("Reg", "listed"): "src/registries/Reg.sol", ("Reg", "keyed"): "src/registries/Reg.sol",
              ("Reg", "ruling"): "src/registries/Reg.sol"}
    readers = {"src/registries/Reg.sol": {"read", "unread", "listed", "keyed"}, "sdk/src/x.ts": {"read"}}
    allow, lines = parse_allow("Reg.listed DESIGN_DECISIONS.md § 29\nReg.keyed removed by the key change\n"
                               "Reg.ruling awaiting the maintainer's ruling\n"
                               "Reg.read DESIGN_DECISIONS.md § 29\nReg.gone DESIGN_DECISIONS.md § 29\n"
                               "Reg.goneKeyed removed by the key change\nReg.goneRuling awaiting the maintainer's ruling\n")
    out = "\n".join(check(pieces, readers, allow, {"29"}, lines))
    for name, want in [("Reg.unread (", True), ("Reg.read: listed", True),
                       ("line 5: `Reg.gone` names a piece no contract here declares", True),
                       ("line 6: `Reg.goneKeyed` names a piece no contract here declares", True),
                       ("line 7: `Reg.goneRuling` names a piece no contract here declares", True),
                       ("Reg.listed", False), ("Reg.keyed", False), ("Reg.ruling:", False)]:
        if (name in out) == want:
            print(f"{TAG} self-test: {name} {'fires' if want else 'is quiet'} — ok")
        else:
            print(f"{TAG} self-test: {name} expected to {'fire' if want else 'stay quiet'} — FAIL"); rc = 1
    out = "\n".join(check({("Reg", "x"): "a"}, {}, parse_allow("Reg.x DESIGN_DECISIONS.md § 99\n")[0], {"29"}))
    if "does not exist" in out:
        print(f"{TAG} self-test: a line citing a missing entry fires — ok")
    else:
        print(f"{TAG} self-test: a line citing a missing entry is quiet — FAIL"); rc = 1
    out = "\n".join(check({("Reg", "x"): "a"}, {}, parse_allow("Reg.x because\n")[0], {"29"}))
    if "cites no" in out:
        print(f"{TAG} self-test: a line citing nothing fires — ok")
    else:
        print(f"{TAG} self-test: a line citing nothing is quiet — FAIL"); rc = 1
    return rc

if len(sys.argv) > 1 and sys.argv[1] == "--self-test":
    sys.exit(self_test())

pieces = {}
for d in DIRS:
    for dp, _, fs in os.walk(d):
        for f in sorted(fs):
            if not f.endswith(".sol"):
                continue
            path = os.path.join(dp, f)
            src = open(path).read()
            decls = re.findall(r"^\s*(?:abstract\s+)?(contract|library|interface)\s+([A-Za-z_]\w*)", src, re.M)
            for kind, name in decls:
                if kind == "interface":
                    continue
                art = os.path.join("out", f, name + ".json")
                if not os.path.exists(art):
                    print(f"{TAG} no build artifact {art} — run forge build first"); sys.exit(1)
                abi = json.load(open(art)).get("abi", [])
                mine = own_pieces(src)
                for e in abi:
                    if e.get("type") in ("function", "event") and e.get("name") in mine:
                        pieces[(name, e["name"])] = path

readers = {}
# The readers are the files the repository holds or would hold: tracked, or untracked and not ignored.
# An ignored file (a build output, or a file kept out of the repository) reads nothing for a stranger.
listed = subprocess.run(["git", "ls-files", "-co", "--exclude-standard", "--", *READER_ROOTS],
                        capture_output=True, text=True, check=True).stdout.split("\n")
for path in sorted(p for p in listed if p):
    if not path.endswith(EXTS) or path in SKIP_FILES or path.startswith(SKIP_PREFIXES):
        continue
    # A guard names a piece to police it, never to read the chain; the formal
    # mutation script quotes a contract's source line to change it.
    if path.startswith("scripts/lint-") or path == "scripts/test-formal-mutants.py":
        continue
    try:
        text = open(path, encoding="utf-8", errors="replace").read()
    except OSError:
        continue
    text = strip_comments(text, path)
    if path.endswith(".sol"):
        # A declaration (an interface's `function x(...)`, an `event X(...)`)
        # names a piece without reading it; a call or an emit reads it.
        text = re.sub(r"\b(?:function|event)\s+[A-Za-z_]\w*", " ", text)
    readers[path] = set(WORD.findall(text))

allow_path = ALLOW_PATH
allow, lines = parse_allow(open(allow_path).read()) if os.path.exists(allow_path) else ({}, {})
entries = set(re.findall(r"^## (\d+)[a-z]?\. ", open("docs/DESIGN_DECISIONS.md").read(), re.M))
out = check(pieces, readers, allow, entries, lines)
if out:
    print(f"{TAG} a public piece of a contract has no reader and no recorded reason, or the allowlist says what is not true:")
    print("\n".join(out))
    print(f"{TAG} → remove the piece, or add `Contract.piece DESIGN_DECISIONS.md § <n>` to {allow_path} with an entry that says why it stays")
    sys.exit(1)
awaiting = sum(1 for r in allow.values() if AWAITING in r)
print(f"{TAG} clean — {len(pieces)} public pieces across {len(DIRS)} layers, each read or recorded ({len(allow)} allowlist lines, {awaiting} awaiting the maintainer's ruling)")
PYEOF

python3 -I -c "$PY" "$@"
