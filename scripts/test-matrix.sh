#!/usr/bin/env bash
# Run the test suite on every provisioned Node major (inside the lab guest), then shellcheck.
set -uo pipefail
status=0
for n in /opt/node/*/bin/node; do
  v=$("$n" --version)
  if PATH="$(dirname "$n"):$PATH" npm test >"/tmp/test-$v.log" 2>&1; then echo "node $v: pass ($(grep -E "^(# |ℹ )pass" "/tmp/test-$v.log"))"
  else echo "node $v: FAIL"; tail -n 40 "/tmp/test-$v.log"; status=1; fi
done
mapfile -t files < <(find scripts -name '*.sh')
if shellcheck --severity=warning "${files[@]}"; then echo "shellcheck: clean"; else status=1; fi
if python3 -c 'import sys, yaml; [yaml.safe_load(open(f)) for f in sys.argv[1:]]' .github/workflows/*.yml; then echo "workflows: valid YAML"; else status=1; fi
exit $status
