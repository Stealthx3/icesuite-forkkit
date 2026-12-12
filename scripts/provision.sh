#!/usr/bin/env bash
# Provision the forkkit lab guest (idempotent): Node 22 and 24 from nodejs.org with checksums verified,
# ShellCheck, git and rsync from Debian, and devkit (the version .icesuite.json pins) from its GitHub release
# for each Node. Run inside the guest: icesuite lab run 'bash scripts/provision.sh'
set -euo pipefail
NODE_MAJORS="${NODE_MAJORS:-22 24}"
PREFIX=/opt/node
sudo apt-get update -qq
sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq shellcheck rsync git curl python3-yaml xz-utils ca-certificates >/dev/null
arch=$(dpkg --print-architecture); case "$arch" in amd64) arch=x64 ;; arm64) arch=arm64 ;; esac
for major in $NODE_MAJORS; do
  if [ -x "$PREFIX/$major/bin/node" ]; then echo "node $major: $("$PREFIX/$major/bin/node" --version) (present)"; continue; fi
  base="https://nodejs.org/dist/latest-v${major}.x"
  sums=$(curl -fsSL "$base/SHASUMS256.txt")
  file=$(printf '%s\n' "$sums" | awk -v a="linux-$arch.tar.xz" '$2 ~ a"$" {print $2; exit}')
  [ -n "$file" ] || { echo "no linux-$arch tarball for node $major" >&2; exit 1; }
  tmp=$(mktemp -d); curl -fsSL -o "$tmp/$file" "$base/$file"
  (cd "$tmp" && printf '%s\n' "$sums" | grep " $file\$" | sha256sum -c --quiet -)
  sudo mkdir -p "$PREFIX/$major"; sudo tar -xJf "$tmp/$file" -C "$PREFIX/$major" --strip-components=1; rm -rf "$tmp"
  echo "node $major: $("$PREFIX/$major/bin/node" --version) (installed)"
done
default=$(echo "$NODE_MAJORS" | awk '{print $1}')
sudo ln -sf "$PREFIX/$default/bin/node" /usr/local/bin/node
sudo ln -sf "$PREFIX/$default/bin/npm" /usr/local/bin/npm
sudo ln -sf "$PREFIX/$default/bin/npx" /usr/local/bin/npx
DEVKIT="${DEVKIT:-$(sed -n 's/.*"devkit": *"\([^"]*\)".*/\1/p' .icesuite.json | head -1)}"
for major in $NODE_MAJORS; do
  have=$("$PREFIX/$major/bin/node" -e 'try{console.log(require(process.argv[1]+"/icesuite-devkit/package.json").version)}catch{}' "$PREFIX/$major/lib/node_modules")
  if [ "$have" = "$DEVKIT" ]; then echo "devkit $DEVKIT on node $major (present)"; continue; fi
  sudo env PATH="$PREFIX/$major/bin:$PATH" npm install -g --no-audit --no-fund --silent \
    "https://github.com/Stealthx3/icesuite-devkit/releases/download/v$DEVKIT/icesuite-devkit-$DEVKIT.tgz"
  echo "devkit $DEVKIT on node $major (installed)"
done
sudo ln -sf "$PREFIX/$default/bin/icesuite" /usr/local/bin/icesuite
