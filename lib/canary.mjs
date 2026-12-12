// icesuite fork canary: test-merge upstream into the working branch and report conflicts.
//
// Harvested from IceFin Player's icefin-upstream-canary.yml. The merge happens in a throwaway worktree of a
// working clone (--repo), from commits fetched to FETCH_HEAD, and is thrown away: canary pushes nothing,
// leaves no refs and never merges. What it merges: the fork's mirror branch when it has one (IceFin Player's
// upstream/master), else upstream's newest stable tag.
import fs from 'node:fs';
import path from 'node:path';
import { git, repoUrl, remoteHeads } from './git.mjs';
import { upstreamReleases } from './releases.mjs';
import { fetchSha, requireRepo, withWorktree, conflicted, identity } from './worktree.mjs';

/** Run the test merge. Returns { state, target, label, work, base, behind, ours, conflicts }. */
export async function canaryRun(f, { repo, forkUrl = null, env = process.env }) {
  const fk = f.fork;
  if (fk.kind === 'hard') return { state: 'n/a', message: 'a hard fork merges nothing from upstream' };
  requireRepo(repo);
  const url = forkUrl || repoUrl(f.repo, env);
  const heads = remoteHeads(url);
  const { work: workBranch, upstream: mirror } = fk.branches;
  if (!heads[workBranch]) throw new Error(`the fork has no "${workBranch}" branch`);
  let target, label;
  if (heads[mirror]) { target = fetchSha(repo, url, `refs/heads/${mirror}`); label = mirror; }
  else {
    const rel = upstreamReleases(fk, env);
    if (!rel.latest) throw new Error(`no ${mirror} branch and no upstream tag matches ${fk.tagPattern}`);
    target = fetchSha(repo, rel.url, `refs/tags/${rel.latest.name}`); label = rel.latest.name;
  }
  const work = fetchSha(repo, url, `refs/heads/${workBranch}`);
  const base = git(['merge-base', work, target], { cwd: repo, allowFail: true });
  const count = (range) => Number(git(['rev-list', '--count', range], { cwd: repo }));
  const out = { target, label, work, workBranch, base, behind: base ? count(`${base}..${target}`) : count(target), ours: base ? count(`${base}..${work}`) : count(work) };
  return withWorktree(repo, work, (dir) => {
    const ok = git([...identity(repo, env), 'merge', '--no-commit', '--no-ff', '-q', target], { cwd: dir, allowFail: true }) !== null;
    const conflicts = ok ? [] : conflicted(dir);
    git(['merge', '--abort'], { cwd: dir, allowFail: true });
    if (!ok && !conflicts.length) throw new Error(`the test merge failed without conflicts (unrelated histories?)`);
    return { ...out, state: ok ? 'clean' : 'conflict', conflicts };
  });
}

export function formatCanary(f, r) {
  if (r.state === 'n/a') return [`canary ${f.name}: ${r.message}`];
  const lines = [
    `canary ${f.name}: ${r.label} (${r.target.slice(0, 7)}) into ${r.workBranch} (${r.work.slice(0, 7)}): ${r.state === 'clean' ? 'clean' : `CONFLICT in ${r.conflicts.length} file(s)`}`,
    `  ${r.behind} upstream commit(s) not yet merged; ${r.ours} of the fork's since the merge base ${r.base ? r.base.slice(0, 7) : '(none)'}`,
  ];
  r.conflicts.forEach((c) => lines.push(`  conflict: ${c}`));
  return lines;
}

export function markdownCanary(f, r) {
  if (r.state === 'n/a') return '';
  return ['## Upstream canary', `- ${r.label}: \`${r.target.slice(0, 7)}\`, ${r.behind} commits not yet merged`,
    `- ${f.name}: ${r.ours} commits since the merge base \`${r.base ? r.base.slice(0, 7) : 'none'}\``,
    `- result: **${r.state === 'clean' ? 'clean' : 'conflict'}**`, ...(r.conflicts.length ? ['```', ...r.conflicts, '```'] : []), ''].join('\n');
}

export async function cmdCanaryOne(f, opts, { env = process.env, log = console.log } = {}) {
  const repo = path.resolve(opts.repo || env.ICESUITE_ROOT || process.cwd());
  const r = await canaryRun(f, { repo, forkUrl: opts.forkUrl, env });
  if (opts.json) log(JSON.stringify(r, null, 2)); else formatCanary(f, r).forEach((l) => log(l));
  const summary = opts.summary || (env.GITHUB_STEP_SUMMARY && env.CI === 'true' ? env.GITHUB_STEP_SUMMARY : null);
  if (summary) fs.appendFileSync(summary, markdownCanary(f, r));
  return r.state === 'conflict' ? 1 : 0;
}
