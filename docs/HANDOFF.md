# Handoff — 12 Dec 2026

## Where it stands

- **P0–P2** are merged (PRs #1, #2, #4). Their gates are recorded in `docs/gates/P0.md`, `P1.md` and `P2.md`
  and wait for the owner. P2 is item 20 in the sitting queue.
- **P3**: item 3.0, adopt in two jobs (`adopt --prepare` with no token, then `adopt --publish` with the token),
  is merged (PR #5). The evidence is in `docs/gates/P3.md`. With that, the hold the coordinating session set on
  11 Dec (no fork adopts through forkkit, no release is tagged) is met. Tags still wait for the owner.
- **3.1** (`watch`) is in a PR from `feat/p3-watch`. Lab: 89/89 tests pass. A dry run against MonitoRSS found 9
  commits since IceSignal's fork point, all in `services/`.
- The lab guest `lab-icesuite-forkkit-main` is shut down.

## Next

1. **3.2** is the P3 gate: `watch` on IceSignal matches its fork audit for the same range. The fork is read
   through a scratch copy in the guest. Waiting on the coordinating session: may forkkit read IceSignal (its
   fork audit) while sitting-queue row 9, the clones, is open?
2. Then **P4**: rollout PRs; the 1.0 tag waits for the owner.
