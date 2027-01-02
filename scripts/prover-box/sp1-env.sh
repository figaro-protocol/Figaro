# shellcheck shell=bash
#
# sp1-env.sh — what provision.sh and the two build scripts share about SP1:
# where its tools are installed, and the name of its build image. Sourced,
# never run.

# install-sp1.sh and rustup edit no shell profile a command sent over ssh
# reads, so each script puts the two on its own path.
export PATH="$HOME/.sp1/bin:$HOME/.cargo/bin:$PATH"

# The image the guest is built in, without its tag.
SP1_IMAGE="ghcr.io/succinctlabs/sp1"
