import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { loadFork } from '../lib/config.mjs';
import fs from 'node:fs';
import { mirrorDecision, cmdMirrorOne, divergedIssue, isWorkflowsRejection, workflowsIssue } from '../lib/mirror.mjs';
import { GitError } from '../lib/git.mjs';
import { tmp, work, publish, manifest, sh } from './helpers.mjs';

const BIN = new URL('../bin/fork.mjs', import.meta.url).pathname;

/** upstream: v1.0.0, v1.1.0 (annotated), v1.2.0-rc1, v1.2.0, then u5. fork: main past v1.1.0, upstream branch at `mirrorAt`. */
function world(mirrorAt = 'v1.1.0') {
  const root = tmp();
  const base = path.join(root, 'remotes');
  const up = work(path.join(root, 'up'));
  up.commit('u1'); up.tag('v1.0.0');
  up.commit('u2'); up.tag('v1.1.0', true);
  up.commit('u3'); up.tag('v1.2.0-rc1');
  up.commit('u4'); up.tag('v1.2.0');
  up.commit('u5');
  publish(up, base, 'acme/up');
  const fork = work(path.join(root, 'forkwork'));
  fork.git('fetch', '-q', up.dir, '+refs/tags/*:refs/tags/*', '+refs/heads/main:refs/remotes/up/main');
  fork.git('reset', '-q', '--hard', 'v1.1.0');
  fork.commit('own1', 'own.txt');
  if (mirrorAt === 'own') fork.git('branch', 'upstream', 'HEAD');
  else if (mirrorAt) fork.git('branch', 'upstream', `${mirrorAt}^{commit}`);
  const bare = publish(fork, base, 'me/fork', ['+refs/heads/*:refs/heads/*']);
  const clone = path.join(root, 'clone');
  sh(root, 'clone', '-q', bare, clone);
  const env = { ...process.env, FORKKIT_GIT_BASE: `file://${base}`, FORKKIT_CACHE: path.join(root, 'cache'), FORKKIT_GH: '0' };
  delete env.CI;
  const sha = (ref) => sh(up.dir, 'rev-parse', `${ref}^{commit}`);
  const remote = (b = 'upstream') => (sh(bare, 'for-each-ref', '--format=%(objectname)', `refs/heads/${b}`) || null);
  return { root, base, bare, clone, env, up, fork, sha, remote };
}
const fork = (w, extra = {}) => loadFork(manifest(w.root, 'fork', 'me/fork', { upstream: 'acme/up', kind: 'tracking', ...extra }));
const quiet = () => { const lines = []; return { log: (l) => lines.push(l), lines }; };

test('decisions: fast-forward, current, create, ahead, diverged, frozen, hard', async () => {
  let w = world('v1.1.0');
  assert.equal(mirrorDecision(await fork(w), { env: w.env }).state, 'fast-forward');
  w = world('v1.2.0'); assert.equal(mirrorDecision(await fork(w), { env: w.env }).state, 'current');
  w = world(null); assert.equal(mirrorDecision(await fork(w), { env: w.env }).state, 'create');
  w = world('up/main'); assert.equal(mirrorDecision(await fork(w), { env: w.env }).state, 'ahead'); // u5 contains v1.2.0
  w = world('own'); assert.equal(mirrorDecision(await fork(w), { env: w.env }).state, 'diverged');
  assert.equal(mirrorDecision(await fork(w, { frozen: 'v1.1.0', adopt: 'none' }), { env: w.env }).state, 'frozen');
  assert.equal(mirrorDecision(await fork(w, { kind: 'hard', track: 'main', forkPoint: 'v1.0.0' }), { env: w.env }).state, 'n/a');
});

test('pre-releases never count: the rc is skipped for v1.2.0', async () => {
  const w = world('v1.1.0');
  const d = mirrorDecision(await fork(w), { env: w.env });
  assert.equal(d.tag, 'v1.2.0');
  assert.equal(d.to, w.sha('v1.2.0'));
});

test('a dry run changes nothing', async () => {
  const w = world('v1.1.0');
  const before = w.remote();
  const q = quiet();
  assert.equal(await cmdMirrorOne(await fork(w), { dryRun: true, repo: w.clone }, { env: w.env, log: q.log }), 0);
  assert.equal(w.remote(), before);
  assert.match(q.lines.join('\n'), /would fetch v1\.2\.0[\s\S]*would push [0-9a-f]{7} \(v1\.2\.0\) to upstream/);
});

test('--apply fast-forwards the branch to the release, and a second run has nothing to do', async () => {
  const w = world('v1.1.0');
  const f = await fork(w);
  assert.equal(await cmdMirrorOne(f, { dryRun: false, repo: w.clone }, { env: w.env, log: quiet().log }), 0);
  assert.equal(w.remote(), w.sha('v1.2.0'));
  assert.equal(w.remote('main'), w.fork.git('rev-parse', 'main')); // the working branch is untouched
  const q = quiet();
  assert.equal(await cmdMirrorOne(f, { dryRun: false, repo: w.clone }, { env: w.env, log: q.log }), 0);
  assert.match(q.lines[0], /already at v1\.2\.0/);
});

test('--apply creates a missing mirror branch at the release', async () => {
  const w = world(null);
  assert.equal(await cmdMirrorOne(await fork(w), { dryRun: false, repo: w.clone }, { env: w.env, log: quiet().log }), 0);
  assert.equal(w.remote(), w.sha('v1.2.0'));
});

test('a branch already past the release is left alone', async () => {
  const w = world('up/main');
  const before = w.remote();
  assert.equal(await cmdMirrorOne(await fork(w), { dryRun: false, repo: w.clone }, { env: w.env, log: quiet().log }), 0);
  assert.equal(w.remote(), before);
});

test('a diverged branch is refused and an issue is filed; the branch is unchanged', async () => {
  const w = world('own');
  const before = w.remote();
  const filed = [];
  const issue = async (repo, title, body) => { filed.push({ repo, title, body }); return { number: 4, url: 'u', created: true }; };
  const f = await fork(w);
  const dry = quiet();
  assert.equal(await cmdMirrorOne(f, { dryRun: true, repo: w.clone }, { env: w.env, log: dry.log, issue }), 1);
  assert.equal(filed.length, 0);
  assert.match(dry.lines.join('\n'), /would file an issue in me\/fork/);
  assert.equal(await cmdMirrorOne(f, { dryRun: false, repo: w.clone }, { env: w.env, log: quiet().log, issue }), 1);
  assert.equal(filed.length, 1);
  assert.equal(filed[0].title, 'forkkit: the upstream branch has diverged from acme/up');
  assert.match(filed[0].body, /only fast-forwards/);
  assert.equal(w.remote(), before);
});

test('the push itself is never forced: git rejects a non-fast-forward even if the decision were stale', async () => {
  const w = world('v1.1.0');
  const f = await fork(w);
  const d = mirrorDecision(f, { env: w.env });
  w.fork.git('branch', '-f', 'upstream', 'HEAD'); // someone commits to the mirror after the decision
  publish(w.fork, w.base, 'me/fork', ['+refs/heads/*:refs/heads/*']);
  sh(w.clone, 'fetch', '-q', w.up.dir, 'refs/tags/v1.2.0');
  const r = spawnSync('git', ['push', '-q', d.forkUrl, `${d.to}:refs/heads/upstream`], { cwd: w.clone, encoding: 'utf8' });
  assert.notEqual(r.status, 0);
  assert.equal(w.remote(), w.fork.git('rev-parse', 'HEAD'));
});

test('--apply outside a git repository fails cleanly', async () => {
  const w = world('v1.1.0');
  await assert.rejects(cmdMirrorOne(await fork(w), { dryRun: false, repo: tmp() }, { env: w.env, log: quiet().log }), /not a git repository/);
});

test('CLI: local runs default to a dry run; --apply and --fork-url act on a scratch copy', async () => {
  const w = world('v1.1.0');
  const m = manifest(w.root, 'cli', 'me/elsewhere', { upstream: 'acme/up', kind: 'tracking' });
  const run = (...a) => spawnSync(process.execPath, [BIN, 'mirror', '--manifest', m, '--fork-url', w.bare, '--repo', w.clone, ...a], { env: w.env, encoding: 'utf8' });
  let r = run();
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /dry run: nothing changed/);
  assert.notEqual(w.remote(), w.sha('v1.2.0'));
  r = run('--apply');
  assert.equal(r.status, 0, r.stderr);
  assert.equal(w.remote(), w.sha('v1.2.0'));
  r = spawnSync(process.execPath, [BIN, 'mirror', '--manifest', m, '--manifest', m, '--fork-url', w.bare], { env: w.env, encoding: 'utf8' });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /--fork-url takes one manifest/);
});

test('the issue text names the branch, release and both commits', () => {
  const d = { branch: 'upstream', tag: 'v2', to: 'a'.repeat(40), from: 'b'.repeat(40) };
  const { title, body } = divergedIssue({ fork: { upstream: 'acme/up' } }, d);
  assert.equal(title, 'forkkit: the upstream branch has diverged from acme/up');
  assert.ok(body.includes('a'.repeat(40)) && body.includes('b'.repeat(40)) && body.includes('**v2**'));
});

// GitHub refuses a push that changes workflow files when the token lacks the workflows permission.
const REFUSAL = "git push -q failed: ! [remote rejected] abc -> upstream (refusing to allow a GitHub App to create or update workflow `.github/workflows/build.yml` without `workflows` permission) | error: failed to push some refs";

test('a push refused for the workflows permission files one issue naming the release, commit and workflow files, and passes', async () => {
  const root = tmp();
  const base = path.join(root, 'remotes');
  const up = work(path.join(root, 'up'));
  up.commit('u1'); up.tag('v1.0.0');
  fs.mkdirSync(path.join(up.dir, '.github/workflows'), { recursive: true });
  fs.writeFileSync(path.join(up.dir, '.github/workflows/build.yml'), 'on: push\n');
  up.commit('u2'); up.tag('v1.1.0');
  publish(up, base, 'acme/up');
  const fw = work(path.join(root, 'forkwork'));
  fw.git('fetch', '-q', up.dir, '+refs/tags/*:refs/tags/*');
  fw.git('reset', '-q', '--hard', 'v1.0.0');
  fw.commit('own1', 'own.txt');
  fw.git('branch', 'upstream', 'v1.0.0^{commit}');
  const bare = publish(fw, base, 'me/fork', ['+refs/heads/*:refs/heads/*']);
  const clone = path.join(root, 'clone');
  sh(root, 'clone', '-q', bare, clone);
  const env = { ...process.env, FORKKIT_GIT_BASE: `file://${base}`, FORKKIT_CACHE: path.join(root, 'cache'), FORKKIT_GH: '0' };
  delete env.CI;
  const before = sh(bare, 'rev-parse', 'upstream');
  const f = await loadFork(manifest(root, 'fork', 'me/fork', { upstream: 'acme/up', kind: 'tracking' }));
  const filed = [];
  const issue = async (repo, title, body) => { filed.push({ repo, title, body }); return { number: 7, url: 'u7', created: filed.length === 1 }; };
  const push = () => { throw new GitError(REFUSAL); };
  const q = quiet();
  assert.equal(await cmdMirrorOne(f, { dryRun: false, repo: clone }, { env, log: q.log, issue, push }), 0);
  assert.equal(sh(bare, 'rev-parse', 'upstream'), before); // unchanged
  assert.equal(filed.length, 1);
  const to = sh(up.dir, 'rev-parse', 'v1.1.0^{commit}');
  assert.equal(filed[0].title, 'forkkit: mirror needs the workflows permission to move upstream');
  assert.match(filed[0].body, /\*\*v1\.1\.0\*\*/);
  assert.ok(filed[0].body.includes(to) && filed[0].body.includes(before));
  assert.match(filed[0].body, /- `\.github\/workflows\/build\.yml`/);
  assert.match(filed[0].body, /`workflow` scope/);
  assert.match(filed[0].body, /`app-id`.*\*\*Workflows\*\* permission/);
  assert.match(q.lines.join('\n'), /refused: v1\.1\.0 changes workflow files \(\.github\/workflows\/build\.yml\)/);
  // The next run updates the same issue (same title), and a dry run files nothing.
  await cmdMirrorOne(f, { dryRun: false, repo: clone }, { env, log: quiet().log, issue, push });
  assert.equal(filed[1].title, filed[0].title);
  assert.equal(await cmdMirrorOne(f, { dryRun: true, repo: clone }, { env, log: quiet().log, issue, push }), 0);
  assert.equal(filed.length, 2);
});

test('any other push failure still fails the run', async () => {
  const w = world('v1.1.0');
  const push = () => { throw new GitError('git push -q failed: ! [rejected] (non-fast-forward)'); };
  await assert.rejects(cmdMirrorOne(await fork(w), { dryRun: false, repo: w.clone }, { env: w.env, log: quiet().log, issue: async () => assert.fail('no issue'), push }), /non-fast-forward/);
});

test('isWorkflowsRejection: GitHub App, OAuth App and token wordings', () => {
  assert.ok(isWorkflowsRejection(new Error(REFUSAL)));
  assert.ok(isWorkflowsRejection('refusing to allow an OAuth App to create or update workflow `.github/workflows/ci.yml` without `workflow` scope'));
  assert.ok(isWorkflowsRejection('refusing to allow a Personal Access Token to create or update workflow `.github/workflows/ci.yml` without `workflow` scope'));
  assert.ok(!isWorkflowsRejection('! [rejected] main -> main (non-fast-forward)'));
  const { body } = workflowsIssue({ fork: { upstream: 'a/b' } }, { branch: 'upstream', tag: 'v2', to: 'f'.repeat(40), from: null }, null);
  assert.match(body, /could not list them/);
});
