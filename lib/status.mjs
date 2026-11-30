// icesuite fork status: one line per fork — kind, fork point or last adopted release, upstream's latest
// stable release, commits behind, the mirror branch, and any open adoption pull request.
//
// Read-only. Git data comes from a commits-only cache repository per fork (see git.mjs: cacheRepo), fetched
// over HTTPS from the fork and its upstream, so no working copy is touched and no clone is needed.
// Open adoptions come from GitHub's REST API (anonymous, or GH_TOKEN in CI); "?" when it can't be read.
import { git, repoUrl, cacheRepo, fetchInto, remoteHeads, isAncestor } from './git.mjs';
import { parseLsRemoteTags, stableTags } from './tags.mjs';

const short = (sha) => (sha ? sha.slice(0, 7) : '');

/**
 * Open pull requests of a public GitHub repository from the REST API: [{ number, headRefName, url }], or
 * null when it can't be read. Uses GH_TOKEN or GITHUB_TOKEN when set (CI), else anonymous requests.
 */
export async function githubOpenPrs(repo, env = process.env) {
  if (env.FORKKIT_GH === '0' || env.FORKKIT_GIT_BASE) return null;
  const api = (env.FORKKIT_GITHUB_API || 'https://api.github.com').replace(/\/$/, '');
  const token = env.GH_TOKEN || env.GITHUB_TOKEN;
  const headers = { accept: 'application/vnd.github+json', 'user-agent': 'icesuite-forkkit', ...(token ? { authorization: `Bearer ${token}` } : {}) };
  try {
    const out = [];
    for (let page = 1; page <= 5; page++) {
      const res = await fetch(`${api}/repos/${repo}/pulls?state=open&per_page=100&page=${page}`, { headers, signal: AbortSignal.timeout(15000) });
      if (!res.ok) return null;
      const batch = await res.json();
      out.push(...batch.map((p) => ({ number: p.number, headRefName: p.head.ref, url: p.html_url })));
      if (batch.length < 100) break;
    }
    return out;
  } catch { return null; }
}

/** The open adoption PRs among `prs`, by head-branch prefix. */
export const adoptionPrs = (prs, prefix) => (prs ? prs.filter((p) => p.headRefName.startsWith(prefix)) : null);

/**
 * Status of one loaded fork (from config.loadFork). Returns a record; `error` is set if it couldn't be read.
 * opts.prs: a function (repo) → open PRs or null, or a promise of them (defaults to GitHub's API).
 */
export async function forkStatus(f, { env = process.env, prs = (repo) => githubOpenPrs(repo, env) } = {}) {
  const fk = f.fork;
  const rec = { name: f.name, repo: f.repo, kind: fk.kind, upstream: fk.upstream, frozen: fk.frozen || null, problems: [] };
  if (!f.repo) return { ...rec, error: 'project.repo is not set, so the fork repository is unknown' };
  try {
    const forkUrl = repoUrl(f.repo, env), upUrl = repoUrl(fk.upstream, env);
    const dir = cacheRepo(f.repo, forkUrl, upUrl, env);
    const { work, upstream: mirror, adoptPrefix } = fk.branches;

    const heads = remoteHeads(forkUrl);
    if (!heads[work]) return { ...rec, error: `the fork has no "${work}" branch` };
    fetchInto(dir, 'fork', [work, mirror].filter((b) => heads[b]).map((b) => `+refs/heads/${b}:refs/fork/${b}`));

    const tags = parseLsRemoteTags(git(['ls-remote', '--tags', upUrl]));
    const stable = stableTags(tags, fk.tagPattern);
    const latest = stable[0] || null;
    const upRefs = ['+refs/tags/*:refs/up/tags/*'];
    if (fk.kind === 'hard') upRefs.push(`+refs/heads/${fk.track}:refs/up/heads/${fk.track}`);
    fetchInto(dir, 'upstream', upRefs);
    rec.latest = latest ? latest.name : null;
    if (!latest) rec.problems.push(`no upstream tag matches ${fk.tagPattern}`);

    const workRef = `refs/fork/${work}`;
    if (fk.kind === 'tracking') {
      const merged = new Set(git(['for-each-ref', '--merged', workRef, '--format=%(refname)', 'refs/up/tags/'], { cwd: dir })
        .split('\n').filter(Boolean).map((r) => r.replace(/^refs\/up\/tags\//, '')));
      const adopted = stable.find((t) => merged.has(t.name)) || null;
      rec.adopted = adopted ? adopted.name : null;
      rec.behind = latest ? Number(git(['rev-list', '--count', `${workRef}..${latest.sha}`], { cwd: dir })) : null;
      rec.behindOf = latest ? latest.name : null;
      if (fk.frozen && rec.adopted !== fk.frozen) rec.problems.push(`frozen on ${fk.frozen} but ${work} ${rec.adopted ? `contains ${rec.adopted}` : 'contains no release'}`);
    } else {
      const point = git(['rev-parse', '--verify', '-q', `${fk.forkPoint}^{commit}`], { cwd: dir, allowFail: true })
        || (tags.find((t) => t.name === fk.forkPoint) || {}).sha;
      if (!point) return { ...rec, error: `fork point ${fk.forkPoint} is not in upstream's history` };
      const trackRef = `refs/up/heads/${fk.track}`;
      rec.forkPoint = point;
      rec.trackHead = git(['rev-parse', trackRef], { cwd: dir });
      rec.behind = Number(git(['rev-list', '--count', `${point}..${trackRef}`], { cwd: dir }));
      rec.behindOf = fk.track;
    }

    if (!heads[mirror]) rec.mirror = { state: fk.kind === 'hard' ? 'n/a' : 'missing', branch: mirror };
    else {
      const at = heads[mirror];
      const tag = stable.find((t) => t.sha === at);
      if (tag) rec.mirror = { state: tag === latest ? 'current' : 'release', branch: mirror, tag: tag.name, sha: at };
      else if (latest && isAncestor(dir, at, latest.sha)) rec.mirror = { state: 'behind', branch: mirror, sha: at };
      else rec.mirror = { state: 'other', branch: mirror, sha: at };
    }

    if (fk.kind === 'hard' || fk.adopt === 'none') rec.adoption = { state: 'n/a' };
    else {
      const open = adoptionPrs(await prs(f.repo), adoptPrefix);
      rec.adoption = open === null ? { state: 'unknown' } : { state: open.length ? 'open' : 'none', prs: open };
    }
  } catch (e) {
    return { ...rec, error: e.message };
  }
  return rec;
}

/** Columns of one status line. */
export function cells(r) {
  if (r.error) return [r.name, r.kind, `error: ${r.error}`];
  const base = r.kind === 'hard' ? `fork point ${short(r.forkPoint)}`
    : r.frozen ? `frozen ${r.frozen}` : `adopted ${r.adopted ?? 'none'}`;
  const latest = `latest ${r.latest ?? 'none'}`;
  const behind = r.behind === null || r.behind === undefined ? 'behind ?'
    : r.kind === 'hard' ? `behind ${r.behind} on ${r.behindOf}` : `behind ${r.behind}`;
  const m = r.mirror || {};
  const mirror = m.state === 'n/a' ? 'mirror -' : m.state === 'missing' ? `mirror ${m.branch}: missing`
    : m.state === 'current' || m.state === 'release' ? `mirror ${m.tag}${m.state === 'release' ? ' (old)' : ''}`
      : m.state === 'behind' ? `mirror ${short(m.sha)} (behind)` : `mirror ${short(m.sha)} (not a release)`;
  const a = r.adoption || {};
  const adoption = a.state === 'open' ? `adoption ${a.prs.map((p) => `#${p.number}`).join(',')}`
    : a.state === 'unknown' ? 'adoption ?' : a.state === 'n/a' ? 'adoption -' : 'adoption none';
  const row = [r.name, r.kind, base, latest, behind, mirror, adoption];
  if (r.problems.length) row.push(`! ${r.problems.join('; ')}`);
  return row;
}

/** Align rows of cells into lines. */
export function formatTable(rows) {
  const widths = [];
  for (const row of rows) row.forEach((c, i) => { if (i < row.length - 1) widths[i] = Math.max(widths[i] || 0, c.length); });
  return rows.map((row) => row.map((c, i) => (i < row.length - 1 ? c.padEnd(widths[i]) : c)).join('  ').trimEnd());
}
