# Changelog

## Unreleased

### Added
- The `fork` section of `.icesuite.json`: a schema (`schemas/fork.schema.json`) that devkit's `icesuite doctor`
  validates, plus rules across fields that `icesuite fork check` adds (a tracking fork follows stable releases
  only; a hard fork names its fork point and never adopts).
- A devkit 1.0.0 plug-in: `icesuite fork status`, `check`, `version`, `help`. `mirror`, `markers`, `canary`,
  `adopt` and `watch` are listed and say which phase brings them.
- `status`: one line per fork, read from a commits-only cache repository per fork, so no checkout is touched.
- Dry-run plumbing shared by every command that changes anything: local runs default to `--dry-run`, CI to acting.
- Manifests for IceRom, IceBreaker, IceFin Player, IceSignal and IceTome under `examples/forks/`.
