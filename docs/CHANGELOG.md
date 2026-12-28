# Changelog

## Unreleased

## [1.0.1] — 2026-12-27

### Fixed
- `mirror`: when GitHub refuses the push because the release changes workflow files and the token lacks the
  workflows permission, mirror leaves the branch alone, files (or comments on) one issue per mirror branch, and
  passes. The issue names the release, the commit and the workflow files, and gives both fixes: a one-off push
  with a token that has the `workflow` scope, or an `app-id` for a GitHub App with the Workflows permission.
  Any other push failure still fails the run.

### Changed
- Built against devkit 1.1.0: `.icesuite.json` pins it, and the workflows (the CI, the release and the five
  reusable fork workflows) use `Stealthx3/icesuite-devkit@v1.1.0`. The action installs the devkit a fork pins,
  so forks on 1.0.0 are unaffected.

## [1.0.0] — 2026-12-12

### Security
- adopt's re-apply step and checks run upstream's code, so they never get the fork's write token:
  - Credentials are removed from their environment.
  - The workflows check out with `persist-credentials: false`, and adopt refuses a clone that keeps a token.
  - Pushes go from a fresh bare repository with no hooks and no global config.
  - The pushed head is fixed before the checks run, and a check that moves HEAD stops the auto-merge.
- `fork-adopt.yml` runs in two jobs. `check` has no token and runs `adopt --prepare`, which uploads a report and
  a git bundle. `publish` holds the token and runs `adopt --publish`, which redoes the merge and checks the
  bundle's parents, tree and head against it before it pushes, opens the pull request and merges. A re-apply
  commit that touches `.github/` is left for review. In CI, the single-process `adopt --apply` refuses to run.
- Third-party actions in the workflows are pinned by commit SHA.

### Changed
- `fork-adopt.yml` takes `node-version` (default `24`) and `java-version` (a Temurin JDK, default none) for the
  check job, so a fork's checks can build with their own toolchain.

### Added
- `icesuite fork watch`, for hard forks. It lists the upstream commits since the fork point, leaving out merges,
  that touch a watched path or mention a watched topic, either in the commit message or in a file path.
  - `--base` and `--head` set the range. `--json` prints the report, and a step summary is written in CI.
  - `--apply` keeps one standing issue per fork and comments each week with what is new. The issue carries a
    mark of the upstream commit the report went up to, so the next run starts there.
  - Upstream is read into a cache with trees but no file contents. No upstream code runs.
  - Commit subjects and paths go into the issue as inline code, so upstream text can't mention people,
    reference issues or render links, images or HTML in the fork's issue.
  - A reusable `fork-watch.yml` runs it weekly with contents read and issues write.
- `icesuite fork canary`: test-merges the fork's mirror branch (or upstream's newest stable tag) into the working
  branch in a throwaway worktree and reports conflicts. It pushes nothing and leaves no refs; it's red on a conflict.
- `icesuite fork adopt`: merges a stable release into the working branch (a merge commit) in a throwaway worktree,
  resolves `keepOurs` files, runs `reapply` and commits what it changes, runs each check, then pushes the
  adoption branch and opens a pull request with the report. It merges only when `adopt` is `auto` and every step
  explicitly passed; with no checks, or any step that failed or didn't run, the PR stays open. A red adoption
  files an issue naming the failing step; a merge conflict files an issue naming the files and opens no PR.
  `--tag` adopts a stable release other than the newest.
- Reusable workflows `fork-mirror.yml`, `fork-adopt.yml`, `fork-canary.yml` and `fork-markers.yml`
  ([docs/WORKFLOWS.md](WORKFLOWS.md)), and a release workflow.
- New `keepOurs` field in the fork section.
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
