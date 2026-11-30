// Gate P1 (markers): `icesuite fork markers` gives the same result as IceFin Player's own hook-count.sh on
// the last 20 commits of its main branch. Clones IceFin Player (read-only) into a temporary folder, checks
// out each commit, runs both, and compares per-file counts, totals, base and exit code.
// Usage: node scripts/gate-p1-markers.mjs [count] [scratch-dir]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const N = Number(process.argv[2] || 20);
const S = process.argv[3] || fs.mkdtempSync(path.join(os.tmpdir(), 'forkkit-gate-'));
const R = path.join(S, 'icefin-player');
const git = (...a) => execFileSync('git', a, { cwd: R, encoding: 'utf8' }).trim();
if (!fs.existsSync(R)) execFileSync('git', ['clone', '-q', '--single-branch', '--branch', 'main', 'https://github.com/Stealthx3/icefin-player.git', R], { stdio: 'inherit' });
git('fetch', '-q', 'origin', '+refs/heads/upstream/master:refs/remotes/origin/upstream/master');
const commits = git('rev-list', '-n', String(N), 'origin/main').split('\n');
// devkit runs from forkkit's root, whose manifest lists the plug-in (IceFin Player's doesn't until P4).
const env = { ...process.env, ICESUITE_PLUGIN_PATH: ROOT, ICESUITE_ROOT: ROOT, CI: '' };

/** hook-count.sh's output → { base, files: { file: [add, del, hooks, unmarked] }, totals }. */
function parseHookCount(out) {
  const head = /hook-count: (\d+) upstream files touched vs (\S+); (\d+) lines added \((\d+) marked, (-?\d+) covered by a marker line above\), (\d+) removed/.exec(out);
  if (!head) return null;
  const files = {};
  for (const l of out.split('\n')) {
    const m = /^  (\S.*?)\s+\+(\d+) -(\d+)  hooks (\d+)(?:  UNMARKED (\d+))?$/.exec(l);
    if (m) files[m[1]] = [+m[2], +m[3], +m[4], +(m[5] || 0)];
  }
  return { base: head[2], totals: { files: +head[1], add: +head[3], marked: +head[4], covered: +head[5], del: +head[6] }, files };
}

/** Compare both tools at commit `c` (checked out). Returns a report row and whether they agree. */
function compare(c, label = c.slice(0, 9)) {
  git('checkout', '-q', '--detach', c);
  const hc = spawnSync('bash', ['scripts/icefin/hook-count.sh'], { cwd: R, encoding: 'utf8' });
  const fk = spawnSync('icesuite', ['fork', 'markers', '--manifest', path.join(ROOT, 'examples/forks/icefin-player.icesuite.json'), '--repo', R, '--json'], { cwd: ROOT, encoding: 'utf8', env });
  if (hc.status === 2 && /no base/.test(hc.stdout + hc.stderr)) return { skip: true, row: `skip  ${label}  that commit's hook-count.sh can't run here: ${(hc.stdout + hc.stderr).trim().split('\n')[0]}` };
  const a = parseHookCount(hc.stdout);
  let b = null; try { b = JSON.parse(fk.stdout); } catch {}
  const why = [];
  if (!a) why.push(`hook-count output not understood (exit ${hc.status}): ${hc.stderr.trim().slice(0, 120)}`);
  if (!b) why.push(`forkkit output not understood (exit ${fk.status}): ${fk.stderr.trim().slice(0, 120)}`);
  if (a && b) {
    if (a.base !== b.base) why.push(`base ${a.base} vs ${b.base}`);
    if (hc.status !== fk.status) why.push(`exit ${hc.status} vs ${fk.status}`);
    // hook-count derives "covered" as add - marked - unmarked; compare the same way.
    const t = b.totals;
    const mine = { files: t.files, add: t.add, marked: t.marked, covered: t.covered, del: t.del };
    if (JSON.stringify(a.totals) !== JSON.stringify(mine)) why.push(`totals ${JSON.stringify(a.totals)} vs ${JSON.stringify(mine)}`);
    const bf = Object.fromEntries(Object.entries(b.files).map(([f, x]) => [f, [x.add, x.del, x.marked, x.unmarked]]));
    const keys = [...new Set([...Object.keys(a.files), ...Object.keys(bf)])].sort();
    for (const k of keys) if (JSON.stringify(a.files[k]) !== JSON.stringify(bf[k])) why.push(`${k}: ${JSON.stringify(a.files[k])} vs ${JSON.stringify(bf[k])}`);
  }
  const ok = why.length === 0;
  const t = b ? b.totals : {};
  return { ok, row: `${ok ? 'same' : 'DIFF'}  ${label}  exit ${hc.status}/${fk.status}  files ${t.files ?? '?'}  +${t.add ?? '?'} -${t.del ?? '?'}  marked ${t.marked ?? '?'}  covered ${t.covered ?? '?'}  unmarked ${t.unmarked ?? '?'}${ok ? '' : `\n      ${why.join('\n      ')}`}` };
}

function section(title, list) {
  console.log(`\n${title}`);
  let pass = 0, n = 0;
  for (const [c, label] of list) { const r = compare(c, label); console.log(r.row); if (r.skip) continue; n++; if (r.ok) pass++; }
  console.log(`  → ${pass}/${n} identical${n < list.length ? ` (${list.length - n} skipped)` : ''}`);
  return [pass, n];
}

const totals = [];
// 1. The gate as written: the last N commits of main.
totals.push(section(`IceFin Player, last ${commits.length} commits of main; hook-count.sh (from each commit) vs icesuite fork markers:`, commits.map((c) => [c])));

// 2. Older history, so the counts differ: N commits spread over main's first-parent history since hook-count.sh
//    exists. The base each tool picks is merge-base(commit, today's mirror), the same for both.
const since = git('log', '--diff-filter=A', '--format=%H', 'origin/main', '--', 'scripts/icefin/hook-count.sh').split('\n').pop();
const hist = git('rev-list', '--first-parent', `${since}..origin/main`).split('\n');
const step = Math.max(1, Math.floor(hist.length / N));
totals.push(section(`Older commits: ${N} spread over ${hist.length} first-parent commits since hook-count.sh was added:`, hist.filter((_, i) => i % step === 0).slice(0, N).map((c) => [c])));

// 3. Planted commits on top of main: the cases the history may not show.
const counted = git('diff', '--name-only', '--diff-filter=M', git('merge-base', 'origin/main', 'origin/upstream/master'), 'origin/main', '--', '.', ':(exclude)README.md').split('\n').filter((f) => /\.(cpp|h|txt|cmake|py)$/.test(f));
const target = counted[0];
const plant = (label, edit) => {
  git('checkout', '-q', '--detach', 'origin/main');
  edit();
  git('-c', 'user.name=gate', '-c', 'user.email=gate@example.invalid', 'commit', '-q', '-am', label);
  return [git('rev-parse', 'HEAD'), label];
};
const append = (file, text) => fs.appendFileSync(path.join(R, file), text);
const cmt = target.endsWith('.txt') || target.endsWith('.cmake') || target.endsWith('.py') ? '#' : '//';
totals.push(section(`Planted on top of main (in ${target}):`, [
  plant('unmarked line', () => append(target, `${cmt} gate: an unmarked line\n`)),
  plant('marked + covered + unmarked', () => append(target, `${cmt} ICEFIN-HOOK: gate\n${cmt} covered by the line above\n${cmt} not covered\n`)),
  plant('README only (exempt)', () => append('README.md', 'gate\n')),
]));

const pass = totals.reduce((a, [p]) => a + p, 0), all = totals.reduce((a, [, n]) => a + n, 0);
console.log(`\nGATE markers: ${pass === all ? 'PASS' : 'FAIL'} (${pass}/${all} identical; the gate's own set is the first ${commits.length})`);
process.exitCode = pass === all ? 0 : 1;
