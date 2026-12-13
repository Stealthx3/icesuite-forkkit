# Handoff — 12 Dec 2026

## Where it stands

- **P0–P3** are merged (PRs #1, #2, #4, #5, #6). Their gates are recorded in `docs/gates/P0.md`–`P3.md` and wait
  for the owner. P2 is sitting-queue item 20 and P3 is item 21. forkkit stays untagged until the owner accepts
  them.
- **P4, rollout** (12 Dec):
  - forkkit PR #7: adopt's check job takes `node-version` and `java-version`. IceTome needs Node 26 and Java 25.
  - IceTome draft: Stealthx3/icetome#2, with mirror, canary and adopt (auto, with backend and frontend checks)
    and markers.
  - IceSignal draft: Stealthx3/IceSignal#1, with a weekly watch and a `.gitignore` exception for the manifest.
  - Both are drafts because `@v1.0.0` doesn't resolve until the owner tags forkkit. Their commits were made
    through the GitHub API, with no local clone (sitting-queue row 9). Each was checked first with forkkit in a
    scratch clone in the lab guest, and the clones were deleted.
  - The requests to IceBreaker (mirror, canary, adopt in review mode) and IceFin Player (markers and canary on
    the shared workflows) went to the coordinating session for those repositories' own sessions, in the shared
    note `forkkit-p4-requests.md`.
- The lab guest `lab-icesuite-forkkit-main` is shut down.

## Next

1. Release prep for 1.0.0 is in a PR (`chore/release-1.0.0`); the gates P0–P3 are accepted (#8). After it
   merges, the coordinating session tags v1.0.0, and the release workflow publishes the `.tgz` the shared
   workflows install. Then the owner sets up the GitHub App and enters `FORKKIT_APP_ID` and `FORKKIT_APP_KEY`
   themselves; forkkit never handles the key.
2. Then mark icetome#2 and IceSignal#1 ready. In IceTome, merge `upstream.yml` and let `mirror` run once before
   relying on `markers`.
3. **4.2**, the P4 gate: each fork's first scheduled run succeeds, or fails only on a real upstream conflict.
