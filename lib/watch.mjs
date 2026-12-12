// icesuite fork watch: for a hard fork, what upstream changed since the fork point, in the paths and topics the
// fork cares about (fork.watch), as a report and a standing issue. Hard forks never merge anything: watch
// only tells you what is worth porting.
//
// The range is the fork point (or, when watch has filed before, the upstream commit its last report went up to)
// to the head of the upstream branch the fork follows (fork.track). --base and --head set it by hand. Merge
// commits are left out. A commit is listed when it touches a watched path or mentions a watched topic (in its
// message or in a file path it touches); with neither configured, every commit is listed.
//
// Upstream is read into its own cache repository with trees but no file contents (--filter=blob:none), next to
// status's commits-only cache. No upstream code runs: watch reads history and file names only.
import fs from 'node:fs';
import path from 'node:path';
import { git, repoUrl, cacheRoot, isAncestor } from './git.mjs';
import * as gh from './github.mjs';
import { Plan } from './run.mjs';

const short = (sha) => sha.slice(0, 7);
export const MARK = /<!-- forkkit-watch: through ([0-9a-f]{40}|[0-9a-f]{64}) -->/g;
export const issueTitle = (f) => `forkkit watch: upstream changes in ${f.fork.upstream}`;
const MAX_LISTED = 150;

/** A bare cache of upstream with commits and trees (no blobs), for file names. Returns its path. */
function watchCache(f, env) {
  const fk = f.fork;
  const dir = path.join(cacheRoot(env), `${f.repo.replace(/[^A-Za-z0-9._-]+/g, '-')}-watch.git`);
  if (!fs.existsSync(path.join(dir, 'HEAD'))) { fs.mkdirSync(dir, { recursive: true }); git(['init', '-q', '--bare', dir]); }
  const url = repoUrl(fk.upstream, env);
  if (git(['remote', 'get-url', 'upstream'], { cwd: dir, allowFail: true }) === null) git(['remote', 'add', 'upstream', url], { cwd: dir });
  else git(['remote', 'set-url', 'upstream', url], { cwd: dir });
  git(['config', 'remote.upstream.promisor', 'true'], { cwd: dir });
  git(['config', 'remote.upstream.partialclonefilter', 'blob:none'], { cwd: dir });
  git(['fetch', '-q', '--filter=blob:none', '--no-tags', 'upstream', `+refs/heads/${fk.track}:refs/up/heads/${fk.track}`, '+refs/tags/*:refs/up/tags/*'], { cwd: dir });
  return dir;
}

/** A revision (sha, tag or branch of upstream) as a commit sha in the cache, or null. */
function resolve(dir, rev) {
  for (const r of [rev, `refs/up/tags/${rev}`, `refs/up/heads/${rev}`]) {
    const sha = git(['rev-parse', '--verify', '-q', `${r}^{commit}`], { cwd: dir, allowFail: true });
    if (sha) return sha;
  }
  return null;
}

/** "services/" → prefix; "a/*.js" or "**" → glob. Returns (file) → boolean. */
export function pathMatcher(p) {
  if (!p.includes('*')) return p.endsWith('/') ? (f) => f.startsWith(p) : (f) => f === p || f.startsWith(`${p}/`);
  const re = new RegExp(`^${p.split('**').map((part) => part.split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('[^/]*')).join('.*')}(/|$)`);
  return (f) => re.test(f);
}

/** A topic matches its words in a commit message (as words), or in a file path (joined by -, _, . or /). */
export function topicMatcher(t) {
  const words = t.trim().split(/\s+/).map((w) => w.replace(/[.+?^${}()|[\]\\*]/g, '\\$&'));
  const text = new RegExp(`\\b${words.join('\\s+')}\\b`, 'i');
  const file = new RegExp(words.join('[-_./]?'), 'i');
  return { text: (s) => text.test(s), file: (f) => file.test(f) };
}

/** Upstream commits in base..head (no merges): [{ sha, date, subject, body, files }]. */
function commits(dir, base, head) {
  const out = git(['log', '--no-merges', '--name-only', '--format=%x1e%H%x1f%cI%x1f%s%x1f%b%x1f', `${base}..${head}`], { cwd: dir });
  return out.split('\x1e').filter((r) => r.trim()).map((r) => {
    const [sha, date, subject, body, rest = ''] = r.split('\x1f');
    return { sha: sha.trim(), date: date.slice(0, 10), subject, body: body.trim(), files: rest.split('\n').map((l) => l.trim()).filter(Boolean) };
  });
}

/**
 * Work out the report. `since` is the commit the last report went up to (from the standing issue), if any.
 * Returns { base, baseLabel, head, headLabel, total, listed: [{ sha, date, subject, files, paths, topics }], byPath }.
 */
export function watchRun(f, { base: baseOpt, head: headOpt, since = null, env = process.env }) {
  const fk = f.fork;
  const dir = watchCache(f, env);
  const head = headOpt ? resolve(dir, headOpt) : resolve(dir, `refs/up/heads/${fk.track}`);
  if (!head) throw new Error(`${headOpt || fk.track} is not in ${fk.upstream}`);
  const point = resolve(dir, fk.forkPoint);
  if (!point) throw new Error(`fork point ${fk.forkPoint} is not in ${fk.upstream}`);
  let base = point;
  let baseLabel = `fork point ${short(point)}`;
  let note = null;
  if (baseOpt) {
    base = resolve(dir, baseOpt);
    if (!base) throw new Error(`${baseOpt} is not in ${fk.upstream}`);
    baseLabel = `${baseOpt === base ? short(base) : `${baseOpt} (${short(base)})`}`;
  } else if (since) {
    if (resolve(dir, since) && isAncestor(dir, since, head) && isAncestor(dir, point, since)) { base = since; baseLabel = `last report ${short(since)}`; }
    else note = `the last report's commit ${short(since)} is no longer in ${fk.track}'s history; reporting from the fork point`;
  }
  if (!isAncestor(dir, base, head)) throw new Error(`${short(base)} is not in the history of ${short(head)}`);
  const all = commits(dir, base, head);
  const paths = fk.watch.paths.map((p) => [p, pathMatcher(p)]);
  const topics = fk.watch.topics.map((t) => [t, topicMatcher(t)]);
  const byPath = Object.fromEntries(fk.watch.paths.map((p) => [p, 0]));
  const listed = [];
  for (const c of all) {
    const hitPaths = paths.filter(([, m]) => c.files.some(m)).map(([p]) => p);
    const msg = `${c.subject}\n${c.body}`;
    const hitTopics = topics.filter(([, m]) => m.text(msg) || c.files.some(m.file)).map(([t]) => t);
    hitPaths.forEach((p) => { byPath[p] += 1; });
    if ((!paths.length && !topics.length) || hitPaths.length || hitTopics.length) {
      listed.push({ sha: c.sha, date: c.date, subject: c.subject, files: c.files.length, paths: hitPaths, topics: hitTopics });
    }
  }
  return { upstream: fk.upstream, track: fk.track, forkPoint: point, base, baseLabel, head, headLabel: `${fk.track} ${short(head)}`, total: all.length, listed, byPath, note };
}

/** Text lines for the terminal. */
export function textWatch(f, r) {
  const lines = [`watch ${f.name}: ${r.upstream} ${r.baseLabel} → ${r.headLabel}: ${r.listed.length} of ${r.total} upstream commit(s) in watched paths or topics`];
  if (r.note) lines.push(`  note: ${r.note}`);
  for (const c of r.listed) {
    const tags = [c.paths.length ? `[${c.paths.join(', ')}]` : '', c.topics.length ? `{${c.topics.join(', ')}}` : ''].filter(Boolean).join(' ');
    lines.push(`  ${short(c.sha)} ${c.date} ${c.subject}${tags ? `  ${tags}` : ''}`);
  }
  return lines;
}

/**
 * Text from upstream (commit subjects) as one inline code span, so nothing in it is live Markdown in the fork's
 * issue: no @mentions, no #123 or owner/repo#45 references, no links, images or HTML. The fence is one backtick
 * longer than the longest run inside; a leading or trailing backtick gets a space so the fence stays intact.
 * Pipes are escaped for the table it sits in, and line breaks become spaces.
 */
export function inlineCode(text) {
  const t = String(text).replace(/[\r\n]+/g, ' ').replace(/\|/g, '\\|') || ' ';
  const fence = '`'.repeat(Math.max(0, ...(t.match(/`+/g) || []).map((r) => r.length)) + 1);
  const pad = /^[`\s]|[`\s]$/.test(t) ? ' ' : '';
  return `${fence}${pad}${t}${pad}${fence}`;
}

/** The report as Markdown (issue body and step summary), with the mark the next run starts from. */
export function markdownWatch(f, r) {
  const fk = f.fork;
  const link = (sha) => `[\`${short(sha)}\`](https://github.com/${fk.upstream}/commit/${sha})`;
  const lines = [`## Upstream changes: ${fk.upstream}`, '',
    `${link(r.base)} → ${link(r.head)} on \`${r.track}\` (${r.baseLabel}): **${r.listed.length}** of ${r.total} commit(s) touch the watched paths or topics.`, ''];
  if (r.note) lines.push(`> ${r.note}`, '');
  if (Object.keys(r.byPath).length) {
    lines.push('| Watched path | Commits |', '|---|---|');
    for (const [p, n] of Object.entries(r.byPath)) lines.push(`| ${inlineCode(p)} | ${n} |`);
    lines.push('');
  }
  if (fk.watch.topics.length) lines.push(`Topics: ${fk.watch.topics.map((t) => `${t} (${r.listed.filter((c) => c.topics.includes(t)).length})`).join(', ')}`, '');
  if (r.listed.length) {
    lines.push('| Commit | Date | Subject | Paths | Topics |', '|---|---|---|---|---|');
    for (const c of r.listed.slice(0, MAX_LISTED)) {
      lines.push(`| ${link(c.sha)} | ${c.date} | ${inlineCode(c.subject.slice(0, 120))} | ${c.paths.map(inlineCode).join(' ')} | ${c.topics.join(', ')} |`);
    }
    if (r.listed.length > MAX_LISTED) lines.push('', `… and ${r.listed.length - MAX_LISTED} more: \`icesuite fork watch\` lists them all.`);
    lines.push('');
  }
  lines.push('A hard fork merges nothing from upstream: port what is worth taking by hand.', '', `<!-- forkkit-watch: through ${r.head} -->`);
  return lines.join('\n');
}

/** Run watch for one fork. Returns an exit code: 0 (watch only reports). */
export async function cmdWatchOne(f, opts, { env = process.env, log: logOut = console.log, api = gh } = {}) {
  const fk = f.fork;
  const log = opts.json && logOut === console.log ? console.error : logOut; // --json: only the JSON on stdout
  if (fk.kind !== 'hard') { log(`watch ${f.name}: a tracking fork adopts upstream instead; watch is for hard forks`); return 0; }
  const title = issueTitle(f);
  const since = opts.base || opts.head ? null : await api.lastWatchMark(f.repo, title, env);
  const r = watchRun(f, { base: opts.base, head: opts.head, since, env });
  if (opts.json) logOut(JSON.stringify(r, null, 2));
  else textWatch(f, r).forEach((l) => log(l));
  const md = markdownWatch(f, r);
  const summary = opts.summary || (env.GITHUB_STEP_SUMMARY && env.CI === 'true' ? env.GITHUB_STEP_SUMMARY : null);
  if (summary) fs.appendFileSync(summary, `${md}\n`);
  if (!r.listed.length) { log(`  nothing new to report${r.total ? ` (${r.total} commit(s) outside the watched paths and topics)` : ''}`); return 0; }
  const plan = new Plan({ dryRun: opts.dryRun, log: (l) => log(`  ${l}`) });
  plan.step(`report ${r.listed.length} commit(s) in ${f.repo}: "${title}"`, async () => {
    const i = await api.fileIssue(f.repo, title, md, env);
    log(`  issue #${i.number}${i.created ? '' : ' (open; commented)'}: ${i.url}`);
  });
  await plan.run();
  return 0;
}
