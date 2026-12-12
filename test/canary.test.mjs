import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { loadFork } from '../lib/config.mjs';
import { canaryRun, cmdCanaryOne, markdownCanary } from '../lib/canary.mjs';
import { tmp, work, publish, manifest, sh } from './helpers.mjs';

/** upstream edits shared.txt line 1 after v1.0.0; fork edits the same line (conflict) or another file (clean). */
function world({ conflict, mirror = true }) {
  const root = tmp();
  const base = path.join(root, 'remotes');
  const up = work(path.join(root, 'up'));
  fs.writeFileSync(path.join(up.dir, 'shared.txt'), 'one\ntwo\n'); up.git('add', '-A'); up.git('commit', '-q', '-m', 'base'); up.tag('v1.0.0');
  fs.writeFileSync(path.join(up.dir, 'shared.txt'), 'ONE\ntwo\n'); up.git('commit', '-q', '-am', 'upstream edit'); up.tag('v1.1.0');
  publish(up, base, 'acme/up');
  const f = work(path.join(root, 'fork'));
  f.git('fetch', '-q', up.dir, '+refs/tags/*:refs/tags/*');
  f.git('reset', '-q', '--hard', 'v1.0.0');
  if (mirror) f.git('branch', 'upstream', 'v1.1.0^{commit}');
  if (conflict) { fs.writeFileSync(path.join(f.dir, 'shared.txt'), 'uno\ntwo\n'); f.git('commit', '-q', '-am', 'fork edit'); }
  else f.commit('fork file', 'own.txt');
  const bare = publish(f, base, 'me/fork', ['+refs/heads/*:refs/heads/*']);
  const clone = path.join(root, 'clone'); sh(root, 'clone', '-q', bare, clone);
  const env = { ...process.env, FORKKIT_GIT_BASE: `file://${base}`, FORKKIT_CACHE: path.join(root, 'cache'), FORKKIT_GH: '0', CI: '' };
  return { root, bare, clone, env };
}
const load = (w, extra = {}) => loadFork(manifest(w.root, 'fork', 'me/fork', { upstream: 'acme/up', kind: 'tracking', ...extra }));

test('clean: merges without conflicts; nothing is left behind', async () => {
  const w = world({ conflict: false });
  const before = { refs: sh(w.clone, 'for-each-ref'), head: sh(w.clone, 'rev-parse', 'HEAD'), wt: sh(w.clone, 'worktree', 'list') };
  const r = await canaryRun(await load(w), { repo: w.clone, env: w.env });
  assert.equal(r.state, 'clean');
  assert.equal(r.label, 'upstream');
  assert.equal(r.behind, 1);
  assert.equal(r.ours, 1);
  assert.deepEqual({ refs: sh(w.clone, 'for-each-ref'), head: sh(w.clone, 'rev-parse', 'HEAD'), wt: sh(w.clone, 'worktree', 'list') }, before);
  assert.equal(sh(w.clone, 'status', '--porcelain'), '');
  assert.equal(sh(w.bare, 'for-each-ref', '--format=%(refname)'), 'refs/heads/main\nrefs/heads/upstream'); // pushed nothing
});

test('conflict: names the files, exit 1, step summary', async () => {
  const w = world({ conflict: true });
  const f = await load(w);
  const r = await canaryRun(f, { repo: w.clone, env: w.env });
  assert.equal(r.state, 'conflict');
  assert.deepEqual(r.conflicts, ['shared.txt']);
  assert.match(markdownCanary(f, r), /result: \*\*conflict\*\*\n```\nshared\.txt\n```/);
  const lines = [];
  const summary = path.join(w.root, 'sum.md');
  assert.equal(await cmdCanaryOne(f, { repo: w.clone, summary }, { env: w.env, log: (l) => lines.push(l) }), 1);
  assert.match(lines.join('\n'), /CONFLICT in 1 file\(s\)[\s\S]*conflict: shared\.txt/);
  assert.match(fs.readFileSync(summary, 'utf8'), /## Upstream canary/);
  assert.equal(sh(w.clone, 'status', '--porcelain'), '');
});

test('without a mirror branch it test-merges upstream\'s newest stable tag', async () => {
  const w = world({ conflict: false, mirror: false });
  const r = await canaryRun(await load(w), { repo: w.clone, env: w.env });
  assert.equal(r.label, 'v1.1.0');
  assert.equal(r.state, 'clean');
});

test('a hard fork has nothing to test-merge', async () => {
  const w = world({ conflict: false });
  const r = await canaryRun(await load(w, { kind: 'hard', track: 'main', forkPoint: 'v1.0.0' }), { repo: w.clone, env: w.env });
  assert.equal(r.state, 'n/a');
});
