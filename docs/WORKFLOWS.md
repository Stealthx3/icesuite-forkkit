# Reusable workflows

Each fork keeps a short workflow that sets the schedule and calls forkkit's shared one. A fix to the logic
then reaches every fork with one forkkit release instead of five copies. Everything a workflow does comes from
the fork's `.icesuite.json`. forkkit is installed at the version pinned under `plugins`, and devkit at its
`devkit` pin.

| Workflow | Runs | Permissions | Token |
| --- | --- | --- | --- |
| `fork-mirror.yml` | `icesuite fork mirror --apply` | contents write, issues write | GitHub App |
| `fork-adopt.yml` | job `check`: `icesuite fork adopt --prepare` (input `tag` for another release); job `publish`: `icesuite fork adopt --publish --apply` | `check`: contents read; `publish`: contents, pull-requests, issues write | `check`: none; `publish`: GitHub App |
| `fork-canary.yml` | `icesuite fork canary` (red on a conflict) | contents read | workflow token |
| `fork-markers.yml` | `icesuite fork markers` (red on an unmarked line) | contents read | workflow token |
| `fork-watch.yml` | `icesuite fork watch --apply` (hard forks, weekly: a standing issue of upstream changes) | contents read, issues write | workflow token |

`fork-mirror.yml` and `fork-adopt.yml` share the concurrency group `forkkit-<repository>`, so one fork never runs
two of them at once.

## In a fork

```yaml
# .github/workflows/upstream.yml
name: upstream
on:
  schedule:
    - cron: "17 6 * * *"
  workflow_dispatch:
jobs:
  mirror:
    uses: Stealthx3/icesuite-forkkit/.github/workflows/fork-mirror.yml@v1.0.0
    permissions: { contents: write, issues: write }
    with: { app-id: "${{ vars.FORKKIT_APP_ID }}" }
    secrets: { app-private-key: "${{ secrets.FORKKIT_APP_KEY }}" }
  adopt:
    needs: mirror
    uses: Stealthx3/icesuite-forkkit/.github/workflows/fork-adopt.yml@v1.0.0
    permissions: { contents: write, pull-requests: write, issues: write }
    with: { app-id: "${{ vars.FORKKIT_APP_ID }}" }
    secrets: { app-private-key: "${{ secrets.FORKKIT_APP_KEY }}" }
```

```yaml
# .github/workflows/markers.yml
name: markers
on: [push, pull_request]
jobs:
  markers:
    uses: Stealthx3/icesuite-forkkit/.github/workflows/fork-markers.yml@v1.0.0
    permissions: { contents: read }
```

```yaml
# .github/workflows/watch.yml (a hard fork)
name: watch
on:
  schedule:
    - cron: "23 7 * * 1"
  workflow_dispatch:
jobs:
  watch:
    uses: Stealthx3/icesuite-forkkit/.github/workflows/fork-watch.yml@v1.0.0
    permissions: { contents: read, issues: write }
```

`watch` keeps one open issue per fork, titled `forkkit watch: upstream changes in <upstream>`. Each week it
comments with what is new since the last report: the issue carries a mark of the upstream commit the report
went up to. Close the issue when you've ported what you wanted. The next report opens a new one and still
starts from the last mark.

## The GitHub App

One GitHub App serves every fork (decided 28 Nov 2026). It's installed on the five fork repositories only, with
permissions for contents, pull requests and issues. Its private key lives only in each fork's repository
secrets. Without the App, mirror and adopt fall back to the workflow token. That token works, but GitHub doesn't
start other workflows from its pushes and pull requests, so an adoption pull request would get no CI. The owner
creates the App before rollout (P4).

### Releases that change workflow files

GitHub refuses a push that creates or changes files under `.github/workflows/` unless the token may change
workflows. The workflow token can't. A GitHub App can, if it has the **Workflows** permission. When a release
changes workflow files and the push is refused, `mirror` leaves the branch where it was. It files one issue
(`forkkit: mirror needs the workflows permission to move <branch>`) and the run passes. The issue names the
release, the commit and the workflow files, and gives the two fixes:
- fast-forward the branch once by hand, with a token that has the `workflow` scope;
- or pass `app-id` for an App with that permission.

## When adoption merges itself

Only when all of these hold. Anything short of an explicit pass leaves the pull request for a person.

- the manifest says `"adopt": "auto"`;
- the merge was clean (after `keepOurs`);
- the `reapply` step, if any, exited 0;
- there is at least one check;
- every check exited 0;
- no check moved HEAD.

With no checks, nothing is known to be green, so the pull request is left for review. A failed step leaves it
open and files an issue that names the step. The merge uses a merge commit, and only at the exact head that
was checked.

## Upstream's code never gets the token

The `reapply` step and the checks run upstream's code (`npm test` on the new release, say), so they get no
credentials:

- Their environment has no `GH_TOKEN`, `GITHUB_TOKEN`, `ACTIONS_RUNTIME_*` or `ACTIONS_ID_TOKEN_REQUEST_*`
  variables. It also has nothing whose name ends in `TOKEN`, `SECRET`, `PASSWORD`, `_KEY` or `CREDENTIALS`,
  and no `GIT_CONFIG_*` variables.
- The workflows check out with `persist-credentials: false`, so `.git/config` holds no token. adopt refuses to
  run in a clone whose config has an `http.*.extraheader`.
- Pushes go from a fresh bare repository that borrows the clone's objects. That repository reads no global or
  system config and runs no hooks. The token goes to that one push as a header passed through the environment.
  A hook or setting that a check plants in the clone, or in the user's git config, never sees the token.
- What gets pushed is fixed before the checks run, so a check's commits are never part of the adoption. A
  check that moves HEAD also stops the auto-merge.

### Two jobs

The re-apply step and the checks never share a job with the token. `fork-adopt.yml` runs two jobs:

- `check` has contents read and no token at all, and `adopt --prepare` refuses to run with one. It merges,
  re-applies and checks. Then it uploads `adoption.json`, the outcome, and `adoption.bundle`, the adoption
  commits on top of the working branch.
- `publish` holds the token and runs no upstream code. `adopt --publish` treats the artifact as untrusted. It:
  - reads the release and the working branch from upstream and the fork itself;
  - redoes the merge (merging runs no code) and keeps only report fields of the expected shape;
  - checks that the bundle holds exactly that merge, with the same parents and the same tree, plus at most one
    re-apply commit;
  - checks that the head and tree match the report.

  Any mismatch fails the job. If the working branch moved in the meantime, publish does nothing and the next run
  adopts on the new head. A re-apply commit that touches `.github/` is pushed but left for review.

What publish can't check is whether the checks really passed. That result comes from the job that ran
upstream's code. Code able to forge it could just as well make its own tests pass, so trusting the report gives
upstream nothing that `adopt: auto` doesn't already give it. It never gets the token, and it can't change files
beyond what the merge and the re-apply step produce. Adoption commits are made in the `check` job as
`github-actions[bot]`; the App opens and merges the pull request.

The check job installs Node 24 by default. A fork whose checks need another toolchain passes `node-version`
(for example `'26'`) or `java-version` (a Temurin JDK, for example `'25'`) to `fork-adopt.yml`. Anything else a
check needs, it installs itself, still without a token (`npx -y pnpm@<version> …`, say).

In CI, the single-process form (`adopt --apply` without `--prepare` or `--publish`) refuses to run.

Third-party actions are pinned by full commit SHA. Our own `Stealthx3/icesuite-devkit@v1.1.0` is pinned by
tag.
