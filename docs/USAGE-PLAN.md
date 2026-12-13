# Usage Plan — icesuite-forkkit
_Standard: TOKEN-USAGE-OPTIMIZATION-STANDARD v1.3 · Created 2026-12-03_
_Plan: Claude Max · weekly reset Wednesday ~21:00 Pacific · project share per IceSuite/SUITE-USAGE-PLAN.md_

Sized for the remaining phases: P2 (canary, adopt, reusable workflows; written on `feat/p2-canary-adopt`, not
yet run), P3 (`watch`) and P4 (rollout to the five forks and 1.0). P0 and P1 are merged.

## Routing (A)
Project default effort (`.claude/settings.json` → `effortLevel`): medium
| Task type | Tier | Effort | Why |
|---|---|---|---|
| Phase planning, gate design, owner questions | opus | high | sets what each gate proves; expensive to redo |
| Safety-rule code (mirror, adopt merge policy, tokens) | opus | high | pushes and merges in real forks; irreversible if wrong |
| Command implementation to the plan (watch, workflow edits) | sonnet | medium | executing agreed design with tests |
| Tests on scratch repositories | sonnet | medium | follows the existing helpers |
| Gate runs and test matrix in the lab guest | haiku | low | run a command, report failures |
| Cross-checks against forks (compare API, fork scripts) | haiku | low | read-only lookups, conclusion only |
| Docs, changelog, gate records | sonnet | medium | written from results already in hand |
| Final review before a phase PR | opus | high | unanchored review of the diff |

## Agents (B)
| Agent | Model | Effort | Tools | Used for |
|---|---|---|---|---|
| scout | haiku | low | Read, Grep, Glob | locate code; read harvested fork scripts (hook-count.sh, fork-audit) |
| runner | haiku | low | Bash, Read | `icesuite lab run` tests and gate scripts; failures only |
| implementer | sonnet | medium | Read, Grep, Glob, Edit, Write, Bash | scoped edits to named files |
| reviewer | opus | high | Read, Grep, Glob, Bash | review a phase diff against the safety rules |

Every brief carries the §4.1 usage block; agents spawn no agents of their own.

## Tools (C)
| Tool | Path | Scope | Replaces |
|---|---|---|---|
| gate-p0 | scripts/gate-p0.sh | project | hand-running status over five manifests |
| gate-p1-mirror / gate-p1-markers | scripts/gate-p1-*.{sh,mjs} | project | scratch-copy setup and side-by-side diffs by hand |
| gate-p2-adopt | scripts/gate-p2-adopt.mjs | project | replaying IceRom's adoption by hand |
| test-matrix | scripts/test-matrix.sh | project | per-Node test runs, shellcheck, YAML check |
Candidates to watch: `api-commit.mjs` (one commit of a folder's files to a new branch through GitHub's Git Data API, no local clone; used for the P4 drafts while the forks had no workspace clones). The P3 gate script became `scripts/gate-p3-watch.mjs`.

## Pacing (D)
One L or two S/M sessions per 5-hour window (§6.1); checkpoint (commit, tick PLAN.md, handoff) at ~80% of a window.
The 80% weekly headroom and 70% tight-week rules apply after the owner's 2–9 Dec usage check; budgets are suspended until then.
| Session | Covers | Size | Checkpoint |
|---|---|---|---|
| 1 | P2 lab run, fixes, gate, PR | M | P2 PR open, gate in docs/gates/P2.md |
| 2 | P3 `watch` and its gate against IceSignal's fork audit | M | P3 PR open |
| 3 | P4 rollout PRs (IceTome, IceSignal; requests to IceBreaker, IceFin Player), 1.0 tag after the owner's yes | L | rollout PRs open; tag held for the owner |

## Context (E)
- Never read by default: node_modules/, docs/progress/, docs/images/, *.tgz, docs/standards/ (vendored)
- On-demand docs: docs/PLAN.md, docs/WORKFLOWS.md (P2 branch), docs/gates/*.md, docs/LAB.md
- Fork repositories are read for harvesting only, through scratch copies in the lab guest
- CLAUDE.md line budget: 60

## Log
- 2026-12-03 — adopted v1.3
- 2026-12-11 — P2 resumed and run in the lab; PR #4 merged. Slide: medium → high for the review fix (adopt's checks could read the write token; safety-rule code)
- 2026-12-12 — paused, then resumed the same evening; release prep for 1.0.0 (the owner approved the release; the coordinating session tags it)
- 2026-12-12 — P3 merged (#5, #6). P4 rollout at medium: forkkit #7, drafts icetome#2 and IceSignal#1, requests to IceBreaker and IceFin Player through the coordinating session
- 2026-12-11 — P3 opens with 3.0, adopt's two-job split, at high (same reason); back to medium for `watch` (3.1, 3.2)

## Handoff
Work resumed on 11 Dec. P2 is merged; its gate waits for the owner. Current: P3 (see docs/HANDOFF.md).
