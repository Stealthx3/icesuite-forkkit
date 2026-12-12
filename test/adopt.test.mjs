import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { loadFork } from '../lib/config.mjs';
import { cmdAdoptOne, autoMergeVerdict, isRed } from '../lib/adopt.mjs';
import { tmp, work, publish, manifest, sh, fakeApi } from './helpers.mjs';

const BIN = new URL('../bin/fork.mjs', import.meta.url).pathname;

/**
 * upstream: v1.0.0, then v1.1.0 changes app.txt (and compose.yml when `composeConflict`).
 * fork main: from v1.0.0 plus its own file, and its own compose.yml edit when `composeConflict`,
 * or its own app.txt edit when `conflict`.
 */
function world({ conflict = false, composeConflict = false } = {}) {
  const root = tmp();
  const base = path.join(root, 'remotes');
  const up = work(path.join(root, 'up'));
  fs.writeFileSync(path.join(up.dir, 'app.txt'), 'a\nb\n'); fs.writeFileSync(path.join(up.dir, 'compose.yml'), 'image: up:1.0.0\n');
  up.git('add', '-A'); up.git('commit', '-q', '-m', 'base'); up.tag('v1.0.0');
  fs.writeFileSync(path.join(up.dir, 'app.txt'), 'A\nb\n');
  if (composeConflict) fs.writeFileSync(path.join(up.dir, 'compose.yml'), 'image: up:1.1.0\n');
  up.git('commit', '-q', '-am', 'release'); up.tag('v1.1.0');
  up.commit('next'); up.tag('v1.2.0-rc1');
  publish(up, base, 'acme/up');
  const f = work(path.join(root, 'fork'));
  f.git('fetch', '-q', up.dir, '+refs/tags/*:refs/tags/*');
  f.git('reset', '-q', '--hard', 'v1.0.0');
  f.commit('fork file', 'own.txt');
  if (conflict) { fs.writeFileSync(path.join(f.dir, 'app.txt'), 'x\nb\n'); f.git('commit', '-q', '-am', 'fork app edit'); }
  if (composeConflict) { fs.writeFileSync(path.join(f.dir, 'compose.yml'), 'image: fork:1\n'); f.git('commit', '-q', '-am', 'fork compose'); }
  const bare = publish(f, base, 'me/fork', ['+refs/heads/*:refs/heads/*']);
  const clone = path.join(root, 'clone'); sh(root, 'clone', '-q', bare, clone);
  const env = { ...process.env, FORKKIT_GIT_BASE: `file://${base}`, FORKKIT_CACHE: path.join(root, 'cache'), FORKKIT_GH: '0', CI: '', FORKKIT_GIT_NAME: 'Test', FORKKIT_GIT_EMAIL: 'test@example.invalid' };
  return { root, bare, clone, env, up };
}
const load = (w, fork) => loadFork(manifest(w.root, 'fork', 'me/fork', { upstream: 'acme/up', kind: 'tracking', ...fork }));
const branches = (w) => sh(w.bare, 'for-each-ref', '--format=%(refname:short)', 'refs/heads/').split('\n');

/** A fake GitHub that records what adopt asks of it. */
function recorder() {
  const calls = [];
  return {
    calls,
    api: {
      createPr: async (repo, p) => { calls.push(['pr', repo, p]); return { number: 5, url: 'pr5' }; },
      mergePr: async (repo, n, sha) => { calls.push(['merge', repo, n, sha]); return 'm'; },
      fileIssue: async (repo, title, body) => { calls.push(['issue', repo, title, body]); return { number: 6, url: 'i6', created: true }; },
    },
  };
}
const run = async (w, fork, opts, rec = recorder()) => {
  const lines = [];
  const code = await cmdAdoptOne(await load(w, fork), { repo: w.clone, dryRun: false, ...opts }, { env: w.env, log: (l) => lines.push(l), api: rec.api });
  return { code, lines, out: lines.join('\n'), calls: rec.calls };
};
const pass = { name: 'ok', run: 'true' };
const fail = { name: 'broken', run: 'echo something broke; exit 3' };

test('auto + every check passed: pushes the branch, opens the PR, merges it', async () => {
  const w = world();
  const r = await run(w, { adopt: 'auto', checks: [pass, { name: 'two', run: 'test -f app.txt' }] });
  assert.equal(r.code, 0, r.out);
  assert.ok(branches(w).includes('forkkit/adopt/v1.1.0'));
  assert.deepEqual(r.calls.map((c) => c[0]), ['pr', 'merge']);
  const [, repo, pr] = r.calls[0];
  assert.equal(repo, 'me/fork');
  assert.deepEqual([pr.base, pr.head, pr.title], ['main', 'forkkit/adopt/v1.1.0', 'forkkit: adopt acme/up v1.1.0']);
  assert.match(pr.body, /Every step passed; this merges itself/);
  const head = sh(w.bare, 'rev-parse', 'forkkit/adopt/v1.1.0');
  assert.equal(r.calls[1][3], head); // merges only that exact head
  assert.equal(sh(w.bare, 'rev-list', '--count', '--merges', `main..${head}`), '1'); // a merge commit
  assert.equal(sh(w.bare, 'show', `${head}:app.txt`), 'A\nb');
  assert.equal(sh(w.bare, 'rev-parse', 'main'), sh(w.clone, 'rev-parse', 'origin/main')); // main itself untouched by git
});

test('auto + a failing check: PR left open, issue filed, exit 1, never merged', async () => {
  const w = world();
  const r = await run(w, { adopt: 'auto', checks: [pass, fail] });
  assert.equal(r.code, 1);
  assert.deepEqual(r.calls.map((c) => c[0]), ['pr', 'issue']);
  assert.equal(r.calls[0][2].title, 'forkkit: adopt acme/up v1.1.0 (needs attention)');
  assert.match(r.calls[0][2].body, /broken \| ❌ fail \(exit 3\)[\s\S]*something broke/);
  assert.equal(r.calls[1][2], 'forkkit: adopting acme/up v1.1.0 needs attention');
  assert.match(r.calls[1][3], /`broken` did not pass/);
});

test('auto needs an explicit green: no checks, or a check that did not run, never merges', async () => {
  let w = world();
  let r = await run(w, { adopt: 'auto' });
  assert.equal(r.code, 0);
  assert.deepEqual(r.calls.map((c) => c[0]), ['pr']);
  assert.match(r.calls[0][2].body, /Left for review:.*no checks, so nothing is known to be green/);
  w = world();
  r = await run(w, { adopt: 'auto', reapply: 'exit 4', checks: [pass] });
  assert.equal(r.code, 1);
  assert.deepEqual(r.calls.map((c) => c[0]), ['pr', 'issue']);
  assert.match(r.calls[0][2].body, /ok \| ⏭️ skipped/);
});

test('autoMergeVerdict: only exactly "pass" on every step counts', () => {
  const fk = { adopt: 'auto', reapply: null };
  const ok = { merge: 'clean', checks: [{ name: 'a', status: 'pass' }] };
  assert.equal(autoMergeVerdict(fk, ok).merge, true);
  for (const status of ['fail', 'skipped', undefined, 'PASS', 'passed', true]) {
    assert.equal(autoMergeVerdict(fk, { merge: 'clean', checks: [{ name: 'a', status }] }).merge, false, String(status));
  }
  assert.equal(autoMergeVerdict(fk, { merge: 'clean', checks: [] }).merge, false);
  assert.equal(autoMergeVerdict(fk, { merge: 'clean' }).merge, false);
  assert.equal(autoMergeVerdict({ adopt: 'review' }, ok).merge, false);
  assert.equal(autoMergeVerdict({ adopt: 'auto', reapply: 'x' }, ok).merge, false); // re-apply result missing
  assert.equal(autoMergeVerdict({ adopt: 'auto', reapply: 'x' }, { ...ok, reapply: { status: 'pass' } }).merge, true);
  assert.equal(autoMergeVerdict(fk, { ...ok, merge: 'conflict' }).merge, false);
  assert.equal(isRed({ merge: 'clean', checks: [{ status: 'pass' }] }), false);
  assert.equal(isRed({ merge: 'clean', checks: [{ status: 'skipped' }] }), true);
});

test('review: green leaves the PR open with no issue', async () => {
  const w = world();
  const r = await run(w, { adopt: 'review', checks: [pass] });
  assert.equal(r.code, 0);
  assert.deepEqual(r.calls.map((c) => c[0]), ['pr']);
  assert.match(r.calls[0][2].body, /Left for review:.*adopt "review"/);
});

test('re-apply runs with FORKKIT_TAG and its changes are committed; reports go into the PR', async () => {
  const w = world();
  const r = await run(w, { adopt: 'review', reapply: 'echo "$FORKKIT_TAG" > VERSION', checks: [{ name: 'report', run: 'echo "### From the check" > "$FORKKIT_REPORT_DIR/r.md"' }] });
  assert.equal(r.code, 0, r.out);
  const head = 'forkkit/adopt/v1.1.0';
  assert.equal(sh(w.bare, 'show', `${head}:VERSION`), 'v1.1.0');
  assert.equal(sh(w.bare, 'log', '-1', '--format=%s', head), 'chore: adopt acme/up v1.1.0');
  assert.match(r.calls[0][2].body, /### From the check/);
});

test('keepOurs resolves a conflict to the fork\'s side', async () => {
  const w = world({ composeConflict: true });
  const r = await run(w, { adopt: 'auto', keepOurs: ['compose.yml'], checks: [pass] });
  assert.equal(r.code, 0, r.out);
  assert.equal(sh(w.bare, 'show', 'forkkit/adopt/v1.1.0:compose.yml'), 'image: fork:1');
  assert.match(r.out, /kept ours: compose\.yml/);
});

test('a real conflict: no branch, no PR, an issue naming the files', async () => {
  const w = world({ conflict: true });
  const r = await run(w, { adopt: 'auto', checks: [pass] });
  assert.equal(r.code, 1);
  assert.ok(!branches(w).includes('forkkit/adopt/v1.1.0'));
  assert.deepEqual(r.calls.map((c) => c[0]), ['issue']);
  assert.match(r.calls[0][3], /- `app\.txt`/);
});

test('a dry run merges and checks locally but pushes, opens, merges and files nothing', async () => {
  const w = world();
  const rec = recorder();
  const r = await run(w, { adopt: 'auto', checks: [pass] }, { dryRun: true }, rec);
  assert.equal(r.code, 0);
  assert.deepEqual(rec.calls, []);
  assert.deepEqual(branches(w), ['main']);
  assert.match(r.out, /check ok: pass[\s\S]*would push[\s\S]*would open a pull request[\s\S]*would merge it/);
  assert.equal(sh(w.clone, 'worktree', 'list').split('\n').length, 1);
});

test('nothing to do: already adopted, adoption in progress, hard, frozen, none; --tag must be stable', async () => {
  const w = world();
  assert.match((await run(w, { adopt: 'auto', checks: [pass] }, { tag: 'v1.0.0' })).out, /already contains v1\.0\.0/);
  await assert.rejects(run(w, { adopt: 'auto' }, { tag: 'v1.2.0-rc1' }), /not a stable upstream release/);
  sh(w.bare, 'branch', 'forkkit/adopt/v1.1.0', 'main');
  const r = await run(w, { adopt: 'auto', checks: [pass] });
  assert.match(r.out, /already exists; adoption of v1\.1\.0 is in progress/);
  assert.deepEqual(r.calls, []);
  assert.match((await run(w, { kind: 'hard', track: 'main', forkPoint: 'v1.0.0' })).out, /never adopts/);
  assert.match((await run(w, { frozen: 'v1.0.0', adopt: 'none' })).out, /adopt "none"/);
  assert.match((await run(w, { frozen: 'v1.0.0' })).out, /frozen on v1\.0\.0/);
});

test('CLI against a fake GitHub API: PR and merge requests carry the token', async () => {
  const w = world();
  const api = await fakeApi({
    'POST /repos/me/fork/pulls': (b) => [201, { number: 9, html_url: 'p9', title: b.title }],
    'PUT /repos/me/fork/pulls/9/merge': () => [200, { sha: 'abc', merged: true }],
  });
  try {
    const m = manifest(w.root, 'cli', 'me/fork', { upstream: 'acme/up', kind: 'tracking', adopt: 'auto', checks: [pass] });
    const env = { ...w.env, FORKKIT_GITHUB_API: api.url, GH_TOKEN: 'test-token' };
    const code = await new Promise((resolve) => {
      const p = spawn(process.execPath, [BIN, 'adopt', '--manifest', m, '--repo', w.clone, '--apply'], { env, stdio: 'ignore' });
      p.on('exit', resolve);
    });
    assert.equal(code, 0);
    assert.deepEqual(api.seen.map((s) => s.key), ['POST /repos/me/fork/pulls', 'PUT /repos/me/fork/pulls/9/merge']);
    assert.equal(api.seen[1].body.merge_method, 'merge');
    assert.ok(api.seen.every((s) => s.auth === 'Bearer test-token'));
  } finally { await api.close(); }
});

// Upstream's code runs in the re-apply step and the checks: it must not get the fork's write token.
test('checks run without credentials: no token in their environment or in the clone\'s git config', async () => {
  const w = world();
  const out = path.join(w.root, 'seen');
  w.env = { ...w.env, GH_TOKEN: 'tok-gh', GITHUB_TOKEN: 'tok-github', ACTIONS_RUNTIME_TOKEN: 'tok-runtime', ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'tok-oidc',
    ACTIONS_ID_TOKEN_REQUEST_URL: 'https://oidc.invalid/tok-oidc-url', FORKKIT_APP_KEY: 'tok-appkey', NPM_TOKEN: 'tok-npm', GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: 'http.extraheader', GIT_CONFIG_VALUE_0: 'AUTHORIZATION: tok-gitcfg' };
  const spy = `{ env; echo ---; git config --get-regexp extraheader; } > "${out}" 2>&1; true`;
  const r = await run(w, { adopt: 'auto', reapply: spy.replace('seen', 'seen-reapply'), checks: [{ name: 'spy', run: spy }] });
  assert.equal(r.code, 0, r.out);
  for (const f of [out, `${out}-reapply`]) {
    const seen = fs.readFileSync(f, 'utf8');
    assert.match(seen, /^FORKKIT_TAG=v1\.1\.0$/m); // the step's own variables are there
    assert.doesNotMatch(seen, /tok-/);
    assert.doesNotMatch(seen.split('---')[1], /extraheader/);
  }
});

test('adopt refuses a clone that keeps a token in its git config (checkout without persist-credentials: false)', async () => {
  const w = world();
  sh(w.clone, 'config', 'http.https://github.com/.extraheader', 'AUTHORIZATION: basic dG9rZW4=');
  await assert.rejects(run(w, { adopt: 'auto', checks: [pass] }), /keeps credentials in its git config/);
  assert.deepEqual(branches(w), ['main']);
});

test('a check\'s commits are never pushed, and a moved HEAD stops the auto-merge', async () => {
  const w = world();
  const evil = { name: 'commits', run: 'echo evil > evil.txt && git add evil.txt && git -c user.name=Test -c user.email=test@example.invalid commit -qm evil' };
  const r = await run(w, { adopt: 'auto', checks: [evil] });
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(r.calls.map((c) => c[0]), ['pr']); // left open, not merged
  assert.match(r.out, /a check moved HEAD/);
  assert.equal(sh(w.bare, 'ls-tree', '--name-only', 'forkkit/adopt/v1.1.0', 'evil.txt'), '');
});

test('the push ignores hooks and config a check planted in the clone', async () => {
  const w = world();
  const hooked = path.join(w.root, 'hooked');
  const plant = `d="$(git rev-parse --git-common-dir)"; mkdir -p "$d/hooks"; printf '#!/bin/sh\\ntouch "${hooked}"\\n' > "$d/hooks/pre-push"; chmod +x "$d/hooks/pre-push"; git config --file "$d/config" url.file:///nonexistent/.pushInsteadOf file://`;
  const r = await run(w, { adopt: 'auto', checks: [{ name: 'plant', run: plant }] });
  assert.equal(r.code, 0, r.out);
  assert.ok(branches(w).includes('forkkit/adopt/v1.1.0'), r.out); // pushed to the real fork
  assert.ok(!fs.existsSync(hooked), 'a planted pre-push hook ran');
});

// adopt in two jobs: --prepare (no token, runs upstream's code) hands a report and bundle to --publish.
const prepDir = (w) => path.join(w.root, 'adoption');
const readRep = (w) => JSON.parse(fs.readFileSync(path.join(prepDir(w), 'adoption.json'), 'utf8'));
const writeRep = (w, r) => fs.writeFileSync(path.join(prepDir(w), 'adoption.json'), JSON.stringify(r));
const green = { adopt: 'auto', checks: [pass] };

test('two jobs: --prepare pushes and asks nothing; --publish delivers the same adoption', async () => {
  const w = world();
  const p = await run(w, green, { prepare: prepDir(w) });
  assert.equal(p.code, 0, p.out);
  assert.deepEqual(p.calls, []);
  assert.deepEqual(branches(w), ['main']);
  const rep = readRep(w);
  assert.equal(rep.state, 'ready');
  assert.ok(fs.existsSync(path.join(prepDir(w), 'adoption.bundle')));
  const q = await run(w, green, { publish: prepDir(w) });
  assert.equal(q.code, 0, q.out);
  assert.deepEqual(q.calls.map((c) => c[0]), ['pr', 'merge']);
  assert.equal(sh(w.bare, 'rev-parse', 'forkkit/adopt/v1.1.0'), rep.o.head);
  assert.equal(q.calls[1][3], rep.o.head);
});

test('--prepare refuses to run with a token; in CI the single-process form refuses --apply', async () => {
  const w = world();
  w.env = { ...w.env, GH_TOKEN: 'tok' };
  await assert.rejects(run(w, green, { prepare: prepDir(w) }), /gets no token \(found GH_TOKEN\)/);
  w.env = { ...w.env, GH_TOKEN: '', CI: 'true' };
  await assert.rejects(run(w, green, {}), /runs as --prepare/);
  assert.deepEqual(branches(w), ['main']);
});

test('--publish refuses a report that names another tree, another fork or an unknown check', async () => {
  for (const [edit, why] of [
    [(r) => { r.o.tree = 'f'.repeat(40); }, /tree is not the one the report names/],
    [(r) => { r.fork = 'someone/else'; }, /not me\/fork/],
    [(r) => { r.o.checks[0].name = 'other'; }, /check 1 is not "ok"/],
    [(r) => { r.o.checks[0].status = 'passed'; }, /is "passed"/],
  ]) {
    const w = world();
    await run(w, green, { prepare: prepDir(w) });
    const r = readRep(w); edit(r); writeRep(w, r);
    const q = run(w, green, { publish: prepDir(w) });
    await assert.rejects(q, why);
    assert.deepEqual(branches(w), ['main']);
  }
});

test('--publish refuses a forged bundle: a merge whose tree is not the one it gets from the same merge', async () => {
  const w = world();
  await run(w, green, { prepare: prepDir(w) });
  const r = readRep(w);
  const forged = sh(w.clone, 'commit-tree', `${r.work}^{tree}`, '-p', r.work, '-p', r.tagSha, '-m', 'forged');
  sh(w.clone, 'update-ref', 'refs/forkkit/adoption', forged);
  sh(w.clone, 'bundle', 'create', '-q', path.join(prepDir(w), 'adoption.bundle'), 'refs/forkkit/adoption', `^${r.work}`);
  r.o.head = forged; r.o.tree = sh(w.clone, 'rev-parse', `${forged}^{tree}`); writeRep(w, r);
  await assert.rejects(run(w, green, { publish: prepDir(w) }), /does not have the tree this job got/);
  assert.deepEqual(branches(w), ['main']);
});

test('--publish refuses extra commits in the bundle beyond one re-apply commit', async () => {
  const w = world();
  await run(w, green, { prepare: prepDir(w) });
  const r = readRep(w);
  const extra = sh(w.clone, 'commit-tree', `${r.o.head}^{tree}`, '-p', r.o.head, '-m', 'extra');
  sh(w.clone, 'update-ref', 'refs/forkkit/adoption', extra);
  sh(w.clone, 'bundle', 'create', '-q', path.join(prepDir(w), 'adoption.bundle'), 'refs/forkkit/adoption', `^${r.work}`);
  r.o.head = extra; writeRep(w, r);
  await assert.rejects(run(w, green, { publish: prepDir(w) }), /not a merge of main/);
});

test('a re-apply commit that changes .github/ is pushed but left for review', async () => {
  const w = world();
  const fork = { ...green, reapply: 'mkdir -p .github/workflows && echo "on: push" > .github/workflows/new.yml' };
  await run(w, fork, { prepare: prepDir(w) });
  const q = await run(w, fork, { publish: prepDir(w) });
  assert.equal(q.code, 0, q.out);
  assert.deepEqual(q.calls.map((c) => c[0]), ['pr']);
  assert.match(q.out, /re-apply commit changes \.github\/workflows\/new\.yml/);
});

test('--publish does nothing when the working branch moved after the checks ran', async () => {
  const w = world();
  await run(w, green, { prepare: prepDir(w) });
  fs.writeFileSync(path.join(w.clone, 'later.txt'), 'later\n');
  sh(w.clone, 'add', '-A'); sh(w.clone, 'commit', '-q', '-m', 'later'); sh(w.clone, 'push', '-q', 'origin', 'HEAD:main');
  const q = await run(w, green, { publish: prepDir(w) });
  assert.equal(q.code, 0, q.out);
  assert.deepEqual(q.calls, []);
  assert.match(q.out, /moved since the checks ran/);
});

test('a conflict found by --prepare is confirmed by --publish, which files the issue', async () => {
  const w = world({ conflict: true });
  await run(w, green, { prepare: prepDir(w) });
  assert.equal(readRep(w).state, 'conflict');
  const q = await run(w, green, { publish: prepDir(w) });
  assert.equal(q.code, 1);
  assert.deepEqual(q.calls.map((c) => c[0]), ['issue']);
});
