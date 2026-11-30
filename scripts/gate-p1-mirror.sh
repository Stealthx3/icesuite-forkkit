#!/usr/bin/env bash
# Gate P1 (mirror): on a scratch copy of IceBreaker, mirror moves the upstream branch to upstream's newest
# stable release. The scratch copy is a bare clone in a temporary folder with its upstream branch set back
# to an older release; the real fork is only read (cloned), never pushed to.
set -euo pipefail
cd "$(dirname "$0")/.."
export ICESUITE_PLUGIN_PATH="$PWD"
M=examples/forks/icebreaker.icesuite.json
UP=https://github.com/rommapp/argosy-launcher.git
OLD="${OLD:-v3.1.0}"
S="${SCRATCH:-$(mktemp -d)}"
echo "scratch: $S"
[ -d "$S/fork.git" ] || git clone -q --bare https://github.com/Stealthx3/icebreaker-client.git "$S/fork.git"
git -C "$S/fork.git" fetch -q --no-tags "$UP" "refs/tags/$OLD"
git -C "$S/fork.git" update-ref refs/heads/upstream "$(git -C "$S/fork.git" rev-parse 'FETCH_HEAD^{commit}')"
rm -rf "$S/work"; git clone -q --no-checkout "$S/fork.git" "$S/work"
latest=$(git ls-remote --tags --refs "$UP" | sed 's#.*refs/tags/##' | grep -E '^v?[0-9]+\.[0-9]+\.[0-9]+$' | sort -V | tail -1)
want=$(git ls-remote "$UP" "refs/tags/$latest^{}" "refs/tags/$latest" | awk 'NR==1{print $1}')
echo "scratch upstream branch set to $OLD ($(git -C "$S/fork.git" rev-parse --short upstream)); upstream's newest stable tag: $latest ($want)"
echo; echo "== dry run"
icesuite fork mirror --manifest "$M" --fork-url "file://$S/fork.git" --repo "$S/work"
echo; echo "== --apply"
icesuite fork mirror --manifest "$M" --fork-url "file://$S/fork.git" --repo "$S/work" --apply
echo; echo "== again"
icesuite fork mirror --manifest "$M" --fork-url "file://$S/fork.git" --repo "$S/work" --apply
got=$(git -C "$S/fork.git" rev-parse upstream)
echo
if [ "$got" = "$want" ]; then echo "GATE mirror: PASS (upstream branch = $latest, $got)"; else echo "GATE mirror: FAIL (upstream branch $got, want $want)"; exit 1; fi
