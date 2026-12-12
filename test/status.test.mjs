import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { loadFork } from '../lib/config.mjs';
import { forkStatus, cells, formatTable, adoptionPrs } from '../lib/status.mjs';
import { tmp, work, publish, manifest } from './helpers.mjs';

const BIN = new URL('../bin/fork.mjs', import.meta.url).pathname;

/**
 * upstream: v1.0.0 → v1.1.0 (annotated) → v1.2.0-rc1 → v1.2.0, then one unreleased commit.
 * fork "tracking": main = v1.1.0 merged + 2 own commits; upstream branch at v1.1.0.
 * fork "hard": main from upstream's v1.0.0 commit; no upstream branch.
 */
function world() {
  const root = tmp();
  const base = path.join(root, 'remotes');
  const up = work(path.join(root, 'up'));
  up.commit('u1'); up.tag('v1.0.0');
  const v100 = up.git('rev-parse', 'HEAD');
  up.commit('u2'); up.tag('v1.1.0', true);
  up.commit('u3'); up.tag('v1.2.0-rc1');
  up.commit('u4'); up.tag('v1.2.0');
  up.commit('u5');
  publish(up, base, 'acme/up');

  const t = work(path.join(root, 'tracking'));
  t.git('fetch', '-q', up.dir, 'refs/tags/v1.1.0:refs/tags/v1.1.0');
  t.git('reset', '-q', '--hard', 'v1.1.0');
  t.git('branch', 'upstream', 'v1.1.0^{commit}');
  t.commit('own1', 'own.txt'); t.commit('own2', 'own.txt');
  publish(t, base, 'me/tracking', ['+refs/heads/*:refs/heads/*']);

  const h = work(path.join(root, 'hard'));
  h.git('fetch', '-q', up.dir, 'refs/tags/v1.0.0:refs/tags/v1.0.0');
  h.git('reset', '-q', '--hard', 'v1.0.0');
  h.commit('fork1', 'own.txt');
  publish(h, base, 'me/hard', ['+refs/heads/*:refs/heads/*']);

  const env = { ...process.env, FORKKIT_GIT_BASE: `file://${base}`, FORKKIT_CACHE: path.join(root, 'cache'), FORKKIT_GH: '0' };
  return { root, base, env, v100, up, t, h };
}

test('tracking fork: adopted, latest, behind, mirror', async () => {
  const w = world();
  const f = await loadFork(manifest(w.root, 'tracking', 'me/tracking', { upstream: 'acme/up', kind: 'tracking', adopt: 'auto' }));
  const r = await forkStatus(f, { env: w.env, prs: () => [{ number: 7, headRefName: 'forkkit/adopt/v1.2.0' }, { number: 8, headRefName: 'feat/x' }] });
  assert.equal(r.error, undefined);
  assert.equal(r.adopted, 'v1.1.0');
  assert.equal(r.latest, 'v1.2.0');          // the rc is skipped, the unreleased commit ignored
  assert.equal(r.behind, 2);                 // u3 and u4
  assert.deepEqual(r.mirror.state, 'release');
  assert.equal(r.mirror.tag, 'v1.1.0');
  assert.deepEqual(r.adoption.prs.map((p) => p.number), [7]);
  assert.deepEqual(cells(r), ['tracking', 'tracking', 'adopted v1.1.0', 'latest v1.2.0', 'behind 2', 'mirror v1.1.0 (old)', 'adoption #7']);
});

test('mirror states: current, behind, not a release, missing', async () => {
  const w = world();
  const file = manifest(w.root, 'tracking', 'me/tracking', { upstream: 'acme/up', kind: 'tracking' });
  const f = await loadFork(file);
  const move = (ref) => { w.t.git('fetch', '-q', w.up.dir, '+refs/tags/*:refs/tags/*', 'refs/heads/main:refs/remotes/up/main'); w.t.git('branch', '-f', 'upstream', ref); publish(w.t, w.base, 'me/tracking', ['+refs/heads/*:refs/heads/*']); };
  move('v1.2.0^{commit}');
  assert.equal((await forkStatus(f, { env: w.env })).mirror.state, 'current');
  move('v1.2.0-rc1^{commit}');
  assert.equal((await forkStatus(f, { env: w.env })).mirror.state, 'behind');
  move('up/main');
  const r = await forkStatus(f, { env: w.env });
  assert.equal(r.mirror.state, 'other');
  assert.match(cells(r)[5], /not a release/);
  const g = await loadFork(manifest(w.root, 'nomirror', 'me/tracking', { upstream: 'acme/up', kind: 'tracking', branches: { upstream: 'mirror' } }));
  assert.equal(cells(await forkStatus(g, { env: w.env }))[5], 'mirror mirror: missing');
});

test('adoption is "?" without gh, "-" when the fork never adopts', async () => {
  const w = world();
  const f = await loadFork(manifest(w.root, 'tracking', 'me/tracking', { upstream: 'acme/up', kind: 'tracking' }));
  assert.equal(cells(await forkStatus(f, { env: w.env }))[6], 'adoption ?');
  assert.equal(cells(await forkStatus(f, { env: w.env, prs: () => [] }))[6], 'adoption none');
  const n = await loadFork(manifest(w.root, 'none', 'me/tracking', { upstream: 'acme/up', kind: 'tracking', adopt: 'none' }));
  assert.equal(cells(await forkStatus(n, { env: w.env }))[6], 'adoption -');
  assert.equal(adoptionPrs(null, 'x'), null);
});

test('frozen fork: shows the release it is held on and flags a mismatch', async () => {
  const w = world();
  const f = await loadFork(manifest(w.root, 'frozen', 'me/tracking', { upstream: 'acme/up', kind: 'tracking', frozen: 'v1.1.0', adopt: 'none' }));
  const r = await forkStatus(f, { env: w.env });
  assert.equal(cells(r)[2], 'frozen v1.1.0');
  assert.deepEqual(r.problems, []);
  const g = await loadFork(manifest(w.root, 'frozen2', 'me/tracking', { upstream: 'acme/up', kind: 'tracking', frozen: 'v1.0.0', adopt: 'none' }));
  assert.match((await forkStatus(g, { env: w.env })).problems.join(), /frozen on v1.0.0 but main contains v1.1.0/);
  const h = await loadFork(manifest(w.root, 'frozen3', 'me/hard', { upstream: 'acme/up', kind: 'tracking', frozen: 'v1.1.0', adopt: 'none', tagPattern: '^v9' }));
  assert.match((await forkStatus(h, { env: w.env })).problems.join(), /frozen on v1.1.0 but main contains no release/);
});

test('hard fork: fork point and upstream commits since, on the tracked branch', async () => {
  const w = world();
  const f = await loadFork(manifest(w.root, 'hard', 'me/hard', { upstream: 'acme/up', kind: 'hard', track: 'main', forkPoint: w.v100 }));
  const r = await forkStatus(f, { env: w.env });
  assert.equal(r.error, undefined);
  assert.equal(r.forkPoint, w.v100);
  assert.equal(r.behind, 4); // u2..u5
  assert.deepEqual(cells(r).slice(2, 6), [`fork point ${w.v100.slice(0, 7)}`, 'latest v1.2.0', 'behind 4 on main', 'mirror -']);
  const tagPoint = await loadFork(manifest(w.root, 'hard2', 'me/hard', { upstream: 'acme/up', kind: 'hard', track: 'main', forkPoint: 'v1.1.0' }));
  assert.equal((await forkStatus(tagPoint, { env: w.env })).behind, 3);
  const lost = await loadFork(manifest(w.root, 'hard3', 'me/hard', { upstream: 'acme/up', kind: 'hard', track: 'main', forkPoint: 'deadbeef' }));
  assert.match((await forkStatus(lost, { env: w.env })).error, /not in upstream's history/);
});

test('a missing work branch or repository is an error line, not a crash', async () => {
  const w = world();
  const f = await loadFork(manifest(w.root, 'nowork', 'me/tracking', { upstream: 'acme/up', kind: 'tracking', branches: { work: 'develop' } }));
  assert.match((await forkStatus(f, { env: w.env })).error, /no "develop" branch/);
  const g = await loadFork(manifest(w.root, 'gone', 'me/gone', { upstream: 'acme/up', kind: 'tracking' }));
  assert.match(cells(await forkStatus(g, { env: w.env }))[2], /^error: /);
});

test('status reads nothing but the cache: the scratch remotes are unchanged', async () => {
  const w = world();
  const before = execFileSync('git', ['for-each-ref'], { cwd: path.join(w.base, 'me/tracking.git'), encoding: 'utf8' });
  await forkStatus(await loadFork(manifest(w.root, 'tracking', 'me/tracking', { upstream: 'acme/up', kind: 'tracking' })), { env: w.env });
  assert.equal(execFileSync('git', ['for-each-ref'], { cwd: path.join(w.base, 'me/tracking.git'), encoding: 'utf8' }), before);
});

test('a scheduled run older than overdueHours is flagged; a recent one is not', async () => {
  const w = world();
  const f = await loadFork(manifest(w.root, 'tracking', 'me/tracking', { upstream: 'acme/up', kind: 'tracking', overdueHours: 24 }));
  const now = new Date('2026-12-01T12:00:00Z');
  const run = (created) => async () => ({ name: 'mirror', created, conclusion: 'success', url: 'u' });
  const old = await forkStatus(f, { env: w.env, prs: () => [], runs: run('2026-11-25T12:00:00Z'), now });
  assert.match(old.problems.join(), /last scheduled run \(mirror\) was 6 days ago: overdue \(limit 24h\)/);
  assert.match(cells(old).at(-1), /^! /);
  const fresh = await forkStatus(f, { env: w.env, prs: () => [], runs: run('2026-12-01T06:00:00Z'), now });
  assert.deepEqual(fresh.problems, []);
  assert.equal(fresh.lastRunHours, 6);
  assert.deepEqual((await forkStatus(f, { env: w.env, runs: async () => null, now })).problems, []);
});

test('formatTable aligns every column but the last', () => {
  assert.deepEqual(formatTable([['a', 'bb', 'x'], ['ccc', 'd', 'yy']]), ['a    bb  x', 'ccc  d   yy']);
});

test('CLI: status over several manifests, exit codes, --json', async () => {
  const w = world();
  const a = manifest(w.root, 'tracking', 'me/tracking', { upstream: 'acme/up', kind: 'tracking' });
  const b = manifest(w.root, 'hard', 'me/hard', { upstream: 'acme/up', kind: 'hard', track: 'main', forkPoint: w.v100 });
  const run = (...args) => spawnSync(process.execPath, [BIN, ...args], { env: w.env, encoding: 'utf8' });
  let r = run('status', '--manifest', a, '--manifest', b);
  assert.equal(r.status, 0, r.stderr);
  const lines = r.stdout.trim().split('\n');
  assert.equal(lines.length, 2);
  assert.match(lines[0], /^tracking\s+tracking\s+adopted v1\.1\.0\s+latest v1\.2\.0\s+behind 2\s+mirror v1\.1\.0 \(old\)\s+adoption \?$/);
  assert.match(lines[1], /^hard\s+hard\s+fork point [0-9a-f]{7}\s+latest v1\.2\.0\s+behind 4 on main\s+mirror -\s+adoption -$/);
  r = run('status', '--json', '--manifest', a);
  assert.equal(JSON.parse(r.stdout)[0].latest, 'v1.2.0');
  const bad = manifest(w.root, 'bad', 'me/x', { upstream: 'acme/up', kind: 'tracking', track: 'main' });
  r = run('status', '--manifest', bad);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /stable releases only/);
  assert.equal(run('status', '--manifest', manifest(w.root, 'gone', 'me/gone', { upstream: 'acme/up', kind: 'tracking' })).status, 1);
  r = run('check', '--manifest', a, '--manifest', bad);
  assert.equal(r.status, 2);
  assert.match(r.stdout, /✓ .*tracking, tracking fork of acme\/up/);
  assert.equal(run('nope').status, 2);
  assert.equal(run('status', 'stray').status, 2);
  assert.match(run('help').stdout, /watch .*for hard forks/);
  assert.doesNotMatch(run('help').stdout, /coming in/);
});
