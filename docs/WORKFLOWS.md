# Reusable workflows

Each fork keeps a short workflow that sets the schedule and calls forkkit's shared one. A fix to the logic
then reaches every fork with one forkkit release instead of five copies. Everything a workflow does comes from
the fork's `.icesuite.json`. forkkit is installed at the version pinned under `plugins`, and devkit at its
`devkit` pin.

| Workflow | Runs | Permissions | Token |
| --- | --- | --- | --- |
| `fork-mirror.yml` | `icesuite fork mirror --apply` | contents write, issues write | GitHub App |
| `fork-adopt.yml` | `icesuite fork adopt --apply` (input `tag` for another release) | contents, pull-requests, issues write | GitHub App |
| `fork-canary.yml` | `icesuite fork canary` (red on a conflict) | contents read | workflow token |
| `fork-markers.yml` | `icesuite fork markers` (red on an unmarked line) | contents read | workflow token |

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

## The GitHub App

One GitHub App serves every fork (decided 28 Nov 2026). It's installed on the five fork repositories only, with
permissions for contents, pull requests and issues. Its private key lives only in each fork's repository
secrets. Without the App, mirror and adopt fall back to the workflow token. That token works, but GitHub doesn't
start other workflows from its pushes and pull requests, so an adoption pull request would get no CI. The owner
creates the App before rollout (P4).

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

What's left: the checks still run in the same job as the push and the API calls. On a GitHub-hosted runner,
code with root access can leave a process behind that reads the token from the job's later steps.

Third-party actions are pinned by full commit SHA. Our own `Stealthx3/icesuite-devkit@v1.0.0` is pinned by
tag.
