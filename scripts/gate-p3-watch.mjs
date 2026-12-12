// Gate P3 (watch): `icesuite fork watch` on IceSignal lists the same upstream changes its fork audit finds for the
// same range.
//
// In a scratch folder (the lab guest): a read-only clone of IceSignal's fork-audit tool, and MonitoRSS read by each
// tool into its own cache. Both run over one range, IceSignal's fork point to MonitoRSS main pinned at one commit:
//   - fork-audit.mjs (without --build: no installs, no builds), its "changes since the baseline" section;
//   - icesuite fork watch --json, once with no filter and once with IceSignal's watched paths and topics.
// Checks:
// A second, older range (150 first-parent commits before the fork point, up to it) exercises merges and the
// audit's 60-commit log limit. For each range:
//   1. the audit's commit count = watch's total (merges left out) + the merges in the range;
//   2. the audit's commits (it logs up to 60) without the merges = watch's unfiltered list (all of it when the
//      range has 60 commits or fewer);
//   3. every area the audit lists under a watched path (services/x, packages/y) is touched by a commit watch lists
//      with IceSignal's filter, and every commit that touches a watched path is listed.
// Read only: nothing is pushed and no issue, PR or workflow run is made on either repository (FORKKIT_GH=0). The
// output holds counts and commit ids only, no commit subjects (they can carry user names). The scratch folder,
// with both copies, is deleted at the end.
// Usage: node scripts/gate-p3-watch.mjs [scratch-dir]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const S = process.argv[2] ? path.resolve(process.argv[2]) : fs.mkdtempSync(path.join(os.tmpdir(), 'forkkit-gate3-'));
const UPSTREAM = 'https://github.com/synzen/MonitoRSS';
const FORK_POINT = 'b00857357305fc64455f59c915a26686dea869a2';
const git = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 }).trim();
const hide = (s) => s.split(S).join('<scratch>');
const results = [];

async function checkRange(label, from, head, sig) {
  console.log(`\n### ${label}: ${from.slice(0, 7)} → ${head.slice(0, 7)}`);
  // 1. The fork audit, without --build.
  const out = path.join(S, `audit-out-${label}`);
  const a = spawnSync(process.execPath, [path.join(sig, 'tools/fork-audit/fork-audit.mjs'), '--ref', head, '--baseline', from, '--out', out, '--cache', path.join(S, 'audit-cache')], { cwd: sig, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  console.log(`\n== fork-audit.mjs --ref ${head.slice(0, 7)} --baseline ${from.slice(0, 7)} (exit ${a.status}: 0 no blockers, 1 blockers, 2 failed)`);
  if (a.status === 2 || a.status === null) { console.log(hide(`${a.stdout}${a.stderr}`).trim().split('\n').slice(-10).join('\n')); throw new Error('the fork audit failed'); }
  const audit = JSON.parse(fs.readFileSync(path.join(out, fs.readdirSync(out).find((n) => n.endsWith('.json'))), 'utf8'));
  const ch = audit.changes;
  if (!ch || !ch.known) throw new Error('the audit did not compare the range');
  const auditShort = ch.log.map((l) => l.split(' ')[0]);
  console.log(`audit: ${ch.count} commit(s), ${ch.filesChanged} file(s); logged ${auditShort.length}; areas ${Object.keys(ch.byArea).length}`);

  // 2. watch, unfiltered and with IceSignal's filter.
  const base = JSON.parse(fs.readFileSync(path.join(ROOT, 'examples/forks/icesignal.icesuite.json'), 'utf8'));
  const write = (name, fork) => { const f = path.join(S, `${name}.icesuite.json`); fs.writeFileSync(f, JSON.stringify({ ...base, fork }, null, 2)); return f; };
  const { watch: watched, ...unfiltered } = base.fork;
  const env = { ...process.env, ICESUITE_PLUGIN_PATH: ROOT, ICESUITE_ROOT: ROOT, FORKKIT_GH: '0', FORKKIT_CACHE: path.join(S, 'forkkit-cache'), CI: '' };
  delete env.GH_TOKEN; delete env.GITHUB_TOKEN;
  const watch = (m) => {
    const r = spawnSync('icesuite', ['fork', 'watch', '--manifest', m, '--base', from, '--head', head, '--json'], { cwd: ROOT, env, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    if (r.status !== 0) throw new Error(`watch failed: ${hide(r.stderr).trim()}`);
    return JSON.parse(r.stdout);
  };
  const all = watch(write('unfiltered', unfiltered));
  const filtered = watch(write('watched', base.fork));
  console.log(`\n== icesuite fork watch --base ${from.slice(0, 7)} --head ${head.slice(0, 7)} --json`);
  console.log(`unfiltered: ${all.listed.length} of ${all.total} commit(s) (merges left out)`);
  console.log(`IceSignal's paths ${JSON.stringify(watched.paths)} and topics ${JSON.stringify(watched.topics)}: ${filtered.listed.length} of ${filtered.total}; commits per path ${JSON.stringify(filtered.byPath)}`);

  // The upstream copy watch read, for merges and file names.
  const up = path.join(S, 'forkkit-cache', `${base.project.repo.replace(/[^A-Za-z0-9._-]+/g, '-')}-watch.git`);
  const merges = new Set(git(up, 'rev-list', '--merges', `${from}..${head}`).split('\n').filter(Boolean));
  console.log(`merges in the range: ${merges.size}`);

  // Check 1.
  results.push([`${label}: audit count ${ch.count} = watch total ${all.total} + merges ${merges.size}`, ch.count === all.total + merges.size]);
  // Check 2.
  const isMerge = (s) => [...merges].some((m) => m.startsWith(s));
  const auditNonMerge = auditShort.filter((s) => !isMerge(s));
  const watchSet = all.listed.map((c) => c.sha);
  const inWatch = (s) => watchSet.some((w) => w.startsWith(s));
  const missing = auditNonMerge.filter((s) => !inWatch(s));
  const complete = ch.count <= auditShort.length;
  const extra = complete ? watchSet.filter((w) => !auditNonMerge.some((s) => w.startsWith(s))) : [];
  console.log(`\naudit commits without merges: ${auditNonMerge.length}; not in watch: ${missing.length ? missing.join(' ') : 'none'}${complete ? `; in watch, not in the audit: ${extra.length ? extra.map((x) => x.slice(0, 7)).join(' ') : 'none'}` : ' (the audit logs only its newest 60)'}`);
  results.push([`${label}: the audit's ${auditNonMerge.length} non-merge commit(s) are the ones watch lists${complete ? ', no more, no fewer' : ''}`, missing.length === 0 && extra.length === 0]);
  // Check 3.
  const areaOf = (f) => f.split('/').slice(0, 2).join('/');
  const touched = new Map();
  for (const c of all.listed) {
    const files = git(up, 'diff-tree', '--no-commit-id', '--name-only', '-r', c.sha).split('\n').filter(Boolean);
    touched.set(c.sha, files);
  }
  const listedSet = new Set(filtered.listed.map((c) => c.sha));
  const inPaths = (f) => watched.paths.some((p) => f.startsWith(p));
  const watchedAreas = Object.keys(ch.byArea).filter((ar) => watched.paths.some((p) => `${ar}/`.startsWith(p)));
  const areaCovered = (ar) => [...touched].some(([sha, files]) => listedSet.has(sha) && files.some((f) => areaOf(f) === ar));
  const uncovered = watchedAreas.filter((ar) => !areaCovered(ar));
  const shouldList = [...touched].filter(([, files]) => files.some(inPaths)).map(([sha]) => sha);
  const notListed = shouldList.filter((sha) => !listedSet.has(sha));
  console.log(`audit areas under the watched paths: ${watchedAreas.length} (${watchedAreas.map((x) => `${x} ${ch.byArea[x]}`).join(', ')}); not covered by a listed commit: ${uncovered.length ? uncovered.join(', ') : 'none'}`);
  console.log(`commits touching a watched path: ${shouldList.length}; not listed: ${notListed.length}`);
  results.push([`${label}: every audit area under a watched path (${watchedAreas.length}) is touched by a commit watch lists`, uncovered.length === 0]);
  results.push([`${label}: every commit touching a watched path (${shouldList.length}) is listed`, notListed.length === 0]);
  return up;
}

try {
  fs.mkdirSync(S, { recursive: true });
  // IceSignal's fork-audit tool, read only (it lives on the fork-planning branch).
  const sig = path.join(S, 'icesignal');
  execFileSync('git', ['clone', '-q', '--depth', '1', '--branch', 'chore/fork-planning', 'https://github.com/Stealthx3/IceSignal.git', sig], { stdio: 'inherit' });
  const head = git(S, 'ls-remote', UPSTREAM, 'refs/heads/main').split('\t')[0];
  console.log(`range: fork point ${FORK_POINT.slice(0, 7)} → MonitoRSS main ${head.slice(0, 7)} (pinned)`);
  const up = await checkRange('IceSignal\'s range', FORK_POINT, head, sig);
  // A wider, older range too, so merges and the audit's 60-commit log limit are exercised.
  const older = git(up, 'rev-parse', `${FORK_POINT}~150`);
  await checkRange('wider range', older, FORK_POINT, sig);

} catch (e) {
  console.log(`\nerror: ${hide(e.message)}`);
  results.push(['the gate ran', false]);
} finally {
  fs.rmSync(S, { recursive: true, force: true });
  console.log(`\nscratch copies deleted: ${!fs.existsSync(S)}`);
}

console.log('');
for (const [name, ok] of results) console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}`);
const ok = results.length > 0 && results.every(([, x]) => x);
console.log(`\nGATE watch: ${ok ? 'PASS' : 'FAIL'}`);
process.exitCode = ok ? 0 : 1;
