# Decision & action log

User decisions and actions on this project, oldest first. Maintained by Claude per REPO-STRUCTURE-STANDARD;
add entries with `icesuite repo-check log <kind> "<text>" --why "<reason>"`.

- **2026-11-28** · approval · Approved the eight foundational projects, one repository each, icesuite-forkkit among them
- **2026-11-28** · decision · A separate npm package that adds `icesuite fork` to devkit, pinned in `.icesuite.json`
- **2026-11-28** · decision · One GitHub App for every fork, with short-lived tokens; IceRom's `THEMEABLE_BOT_TOKEN` is retired when IceRom moves to forkkit
- **2026-11-28** · decision · IceTome adopts automatically when green; IceBreaker adopts in review mode
- **2026-11-28** · decision · Tracking forks follow stable release tags only; no fork follows an upstream branch
- **2026-11-28** · decision · Visibility and license: public, MIT
- **2026-11-29** · note · Budgets suspended until the 9 December reset: work at full pace
- **2026-11-30** · action · Repository created empty as `Stealthx3/icesuite-forkkit` at Phase 0 (go-ahead relayed by the coordinating session); the root commit on `main` holds only LICENSE and a README stub, written as Stealthx3
- **2026-12-12** · decision · adopt runs in two jobs (checks with no token; a trusted job verifies the bundle and pushes) as P3's first item; until it lands no fork adopts through forkkit and no release is tagged — _why:_ forkkit#4 review: upstream code in the checks could otherwise reach the write token (decided by the coordinating session, 11 Dec)
- **2026-12-12** · approval · Accepted forkkit's gates P0, P1, P2 and P3 ("Accept all four"): PLAN 0.7, 1.4, 2.4 and 3.2 ticked; evidence in docs/gates/P0.md–P3.md — _why:_ owner's answer at the sitting, relayed by the coordinating session on 12 Dec; the v1.0.0 tag and the GitHub App remain the owner's
