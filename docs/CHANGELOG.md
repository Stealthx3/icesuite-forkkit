# Changelog

## Unreleased

### Added
- `icesuite fork mirror`: moves the fork's mirror branch to upstream's newest stable tag. It creates the branch
  if it's missing, fast-forwards it, and leaves it alone when it already contains the release. When the branch
  has diverged, it refuses and files an issue (or comments on the open one). The push is never forced.
  Deciding needs only commits, read from the cache; `--apply` fetches the release into a working clone (`--repo`)
  and pushes from there. `--fork-url` points it at a scratch copy.
- `icesuite fork markers`: IceFin Player's `hook-count.sh` generalized, rule for rule. The marker and the exempt
  paths come from the manifest, and the base is the merge-base with the mirror branch. It takes `--base`, `--head`,
  `--json` and `--summary` (a CI step summary is written automatically).
- `status` flags a fork whose newest scheduled workflow run is older than `fork.overdueHours` (default 48), the
  plan's guard against GitHub turning schedules off in quiet repositories.
- A new `overdueHours` field in the fork section.
- The `fork` section of `.icesuite.json`: a schema (`schemas/fork.schema.json`) that devkit's `icesuite doctor`
  validates, plus rules across fields that `icesuite fork check` adds (a tracking fork follows stable releases
  only; a hard fork names its fork point and never adopts).
- A devkit 1.0.0 plug-in: `icesuite fork status`, `check`, `version`, `help`. `mirror`, `markers`, `canary`,
  `adopt` and `watch` are listed and say which phase brings them.
- `status`: one line per fork, read from a commits-only cache repository per fork, so no checkout is touched.
- Dry-run plumbing shared by every command that changes anything: local runs default to `--dry-run`, CI to acting.
- Manifests for IceRom, IceBreaker, IceFin Player, IceSignal and IceTome under `examples/forks/`.
