# CLAUDE.md — icesuite-forkkit

A plug-in for icesuite-devkit that adds `icesuite fork`: one way for the IceSuite forks to keep up with their
upstreams. Read this file, `docs/DECISIONS.md` and `docs/PLAN.md` before changing anything. The binding
development plan lives in the IceSuite planning folder (`plan/components/forkkit.md`), outside this repository.

## Standards in force

These ai-assets standards apply, vendored under `docs/standards/`:

- `docs/standards/REPO-STRUCTURE-STANDARD.md` (v1)
- `docs/standards/PROGRESS-BAR-STANDARD.md` (v1)
- `docs/standards/PII-REDACTION-STANDARD.md` (v1)
- `docs/standards/VM-LAB-STANDARD.md` (v1.2)
- `docs/standards/TOKEN-USAGE-OPTIMIZATION-STANDARD.md` (v1.3)

## Rules

- **No dependencies.** Node 22+ built-in modules, plus devkit's public modules (`icesuite-devkit/manifest`,
  `/schema`) found at run time (`lib/devkit.mjs`). Built against devkit 1.0.0, pinned in `.icesuite.json`.
- **Scratch repositories only.** No test touches a real fork; tests use local bare repositories through
  `FORKKIT_GIT_BASE`. Gate runs read real forks over HTTPS and change nothing.
- **Nothing is ever pushed upstream.** `mirror` only fast-forwards. Every command that changes anything goes
  through `lib/run.mjs` (`Plan`), so `--dry-run` covers it; local runs default to a dry run.
- **Nothing machine-specific or personal in the repository.** Placeholders in examples and tests. Run
  `icesuite pii scan` before every push, tag or release.
- **Lab.** Build/test only in the lab guest via `icesuite lab` (see `docs/LAB.md`); CI runs on GitHub. At most
  3 lab guests at once on the host, across all projects.
- **Git.** Branch `<type>/<kebab-case>`, Conventional Commits, never push to `main`: every change goes
  through a pull request. Identity: Stealthx3 with the GitHub no-reply address.
- **API.** A command's flags, output format and the manifest section are its API: removing one is a major version.
- Progress page: `docs/progress/index.html`, generated from `docs/PLAN.md`.
