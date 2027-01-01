#!/usr/bin/env python3
"""The gate on Slither's High and Medium results, for foundry-ci.yml.

    slither-gate.py <report.json> [<triaged>]

<report.json> is what `slither --json` wrote. <triaged> holds the accepted
results, one identity a line; without it none is accepted. Exits 1 when the
High and Medium results differ from the accepted ones, naming each that is new
and each that is gone.
"""
import collections
import json
import sys


def identity(result):
    """The detector, the function it names, and the source text of each
    statement it points at, never a line number: an edit that moves a line
    keeps a finding's identity, and a new finding of a triaged detector is a
    new identity."""
    head, *rest = result["elements"]
    parent = head.get("type_specific_fields", {}).get("parent", {}).get("name")
    where = head["source_mapping"]["filename_relative"] + ":" + (parent + "." if parent else "") + head["name"]
    nodes = " ; ".join(e["name"] for e in rest if e["type"] == "node")
    return f'{result["impact"]} {result["check"]} {where} :: {nodes}'


def main(report, triaged_list=None):
    with open(report) as f:
        results = json.load(f)["results"].get("detectors", [])
    found = collections.Counter(identity(r) for r in results if r["impact"] in ("High", "Medium"))
    triaged = collections.Counter()
    if triaged_list:
        with open(triaged_list) as f:
            triaged.update(line.strip() for line in f if line.strip())
    if found != triaged:
        print(f"Slither's High and Medium results in {report} differ from the accepted ones:")
        for key in sorted((found - triaged).elements()):
            print(f"  new:     {key}")
        for key in sorted((triaged - found).elements()):
            print(f"  missing: {key}")
        return 1
    print(f"Slither: {len(results)} results; {sum(found.values())} High or Medium, each accepted")
    return 0


if __name__ == "__main__":
    sys.exit(main(*sys.argv[1:]))
