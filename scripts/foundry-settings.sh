# shellcheck shell=bash
#
# foundry-settings.sh — the compiler settings of foundry.toml's default
# profile and the import remappings, for the scripts that call solc or another
# tool themselves and must compile as forge does. Sourced, never run: sourcing
# defines functions and runs nothing. A script that writes one of these values
# by hand states the build a second time.

# foundry_setting <key> — the value of `<key> = …` in foundry.toml, the first
# one (the default profile's), with its quotes removed; nothing when absent.
foundry_setting() {
    sed -n "s/^$1 *= *\"\{0,1\}\([^\" #]*\)\"\{0,1\}.*/\1/p" "$(dirname "${BASH_SOURCE[0]}")/../foundry.toml" | head -1
}

# foundry_remappings — remappings.txt, one `prefix=path` a line: the one list
# of import remappings (forge reads the file itself).
foundry_remappings() {
    grep -v '^[[:space:]]*$' "$(dirname "${BASH_SOURCE[0]}")/../remappings.txt"
}
