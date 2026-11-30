#!/usr/bin/env bash
# Gate P0: `icesuite fork status` over the five forks' manifests, run through devkit as a plug-in.
# Reads the forks and their upstreams over HTTPS (read-only) into a commits-only cache; changes nothing.
set -euo pipefail
cd "$(dirname "$0")/.."
export ICESUITE_PLUGIN_PATH="$PWD"
args=()
for f in examples/forks/*.icesuite.json; do args+=(--manifest "$f"); done
echo "devkit $(icesuite version), forkkit $(icesuite fork version)"
icesuite fork check "${args[@]}"
echo
icesuite fork status "${args[@]}"
