# Handoff — paused 30 Nov 2026

The owner paused IceSuite development, so forkkit stopped partway through P2.

## Where it stands

- **P0** (PR #1) and **P1** (PR #2) are merged. Both gates are recorded (`docs/gates/P0.md`, `P1.md`) and wait for
  the owner's review at sitting 2.
- **P2 is in progress** on branch `feat/p2-canary-adopt`, pushed with no PR. Everything is written but **not
  yet run**: the host was at its 3-guest limit, so the lab never started for P2.
  - `lib/canary.mjs`, `lib/adopt.mjs`, `lib/worktree.mjs`, plus PR and merge calls in `lib/github.mjs`
  - Auto-merge needs an explicit pass on every step (`autoMergeVerdict` in `lib/adopt.mjs`). With no checks, or a
    step that failed or was skipped, the PR stays open.
  - Reusable workflows `.github/workflows/fork-{mirror,adopt,canary,markers}.yml`, `release.yml`, and `docs/WORKFLOWS.md`
  - Tests: `test/canary.test.mjs`, `test/adopt.test.mjs`, `test/workflows.test.mjs`
  - Gate script: `scripts/gate-p2-adopt.mjs`. It replays IceRom's RomM 5.4.1 adoption on a scratch bare copy and
    expects the tree of `f88ae0654`. A merge-tree check on the host already gave the real merge tree. It also
    runs a broken check, which must leave the PR open and file an issue. GitHub is a local stand-in.

## Next, when work resumes

1. Lab: `icesuite lab up`, then `lab push`, then `lab run 'bash scripts/provision.sh'`. Provisioning now also
   installs python3-yaml. Then `lab run 'bash scripts/test-matrix.sh'`, and fix whatever fails (none of the
   P2 tests have run yet).
2. Gate P2: `lab run 'node scripts/gate-p2-adopt.mjs ~/gate'`. Record the output in `docs/gates/P2.md`.
3. PII scan, open the P2 PR, message the coordinating session, and queue the P2 gate in SITTING-QUEUE (sitting 2).
4. Then P3 (`watch`).

The lab guest `lab-icesuite-forkkit-main` is shut down.
