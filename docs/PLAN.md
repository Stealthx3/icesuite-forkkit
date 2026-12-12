# icesuite-forkkit plan

The working plan for forkkit 1.0, from the binding development plan (IceSuite master plan, Phase 1b,
week 2: 30 November – 6 December 2026; `plan/components/forkkit.md` in the planning folder). Each phase
ends at a gate the owner reviews. The progress page is generated from the checkboxes below (Progress Bar
Standard).

## Phase 0 — Scaffold
- [x] **0.1** Repository with the MIT license, README, decision log and changelog
- [x] **0.2** The `fork` section of the manifest: schema, rules across fields, loaded through devkit's manifest loader
- [x] **0.3** A devkit 1.0.0 plug-in: `icesuite fork`, and `icesuite doctor` validating the section
- [x] **0.4** `--dry-run` plumbing: local runs default to a dry run, CI acts; `--apply` and `--dry-run` override
- [x] **0.5** `icesuite fork status` and `check`, with manifests for the five forks under `examples/forks/`
- [x] **0.6** CI on Node 22 and 24 with devkit's Action at v1.0.0: tests, PII scan
- [ ] **0.7** Gate: `icesuite fork status` prints a correct line for each of the five forks

## Phase 1 — Mirror, status, markers
- [x] **1.1** `mirror`: the fork's upstream branch to upstream's newest stable tag, fast-forward only
- [x] **1.2** `markers`, generalized from IceFin Player's `hook-count.sh`
- [x] **1.3** `status` flags a fork whose last scheduled run is overdue
- [ ] **1.4** Gate: `markers` matches `hook-count.sh` on IceFin Player's last 20 commits; `mirror` on a scratch copy of IceBreaker lands on upstream's latest tag

## Phase 2 — Canary, adopt, reusable workflows
- [x] **2.1** `canary`: test-merge in a throwaway branch, report conflicts
- [x] **2.2** `adopt`: merge a release, re-apply, checks, pull request; merge when green where the manifest allows; an issue when red
- [x] **2.3** Reusable workflows for mirror, canary, adopt and markers
- [ ] **2.4** Gate: `adopt` replays IceRom's last adopted release on a scratch copy to the same tree; a broken check leaves the PR open and files an issue

## Phase 3 — Watch
- [x] **3.0** `adopt` in two jobs: the checks run in a job with no token and upload a bundle; a trusted job verifies its head and tree, then pushes, opens the PR and merges. Until this lands, no fork adopts through forkkit and no release is tagged
- [ ] **3.1** `watch`: upstream changes since the fork point, filtered by paths and topics, as a weekly issue
- [ ] **3.2** Gate: `watch` on IceSignal matches its fork audit for the same range

## Phase 4 — Rollout and 1.0
- [ ] **4.1** Tag 1.0; IceTome and IceSignal on forkkit; mirror and adopt for IceBreaker; IceFin Player's markers and canary on the shared workflows
- [ ] **4.2** Gate: each fork's first scheduled run succeeds, or fails only on a real upstream conflict
