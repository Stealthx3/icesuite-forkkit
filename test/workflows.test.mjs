// The reusable workflows: each is callable, runs one forkkit command, holds the per-fork lock, asks only for
// the permissions its command needs, and never forces a push. (YAML syntax is checked in the lab with
// scripts/test-matrix.sh; GitHub checks the rest when a sandbox fork calls them.)
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const dir = new URL('../.github/workflows/', import.meta.url).pathname;
const wf = (n) => fs.readFileSync(`${dir}fork-${n}.yml`, 'utf8');
const WRITES = { mirror: ['contents: write', 'issues: write'], adopt: ['contents: write', 'pull-requests: write', 'issues: write'], canary: ['contents: read'], markers: ['contents: read'], watch: ['contents: read', 'issues: write'] };

for (const [name, perms] of Object.entries(WRITES)) {
  test(`fork-${name}.yml`, () => {
    const y = wf(name);
    assert.match(y, /^on:\n {2}workflow_call:/m);
    assert.match(y, new RegExp(`run: icesuite fork ${name}\\b`));
    const block = /^permissions:\n((?: {2}.+\n)+)/m.exec(y)[1].trim().split('\n').map((l) => l.trim());
    assert.deepEqual(block, perms);
    assert.match(y, /^concurrency:\n {2}group: forkkit-\$\{\{ github\.repository \}\}/m);
    assert.doesNotMatch(y, /--force|push -f\b/);
    assert.match(y, /uses: Stealthx3\/icesuite-devkit@v1\.0\.0/);
    assert.match(y, /plugins\['icesuite-forkkit'\]/);
  });
}

test('mirror and adopt share one lock per fork, so two schedules never race', () => {
  const group = (n) => /^ {2}group: (.+)$/m.exec(wf(n))[1];
  assert.equal(group('mirror'), group('adopt'));
  assert.equal(group('mirror'), 'forkkit-${{ github.repository }}');
});

test('only mirror and adopt take the GitHub App token', () => {
  for (const n of ['mirror', 'adopt']) assert.match(wf(n), /create-github-app-token/);
  for (const n of ['canary', 'markers', 'watch']) assert.doesNotMatch(wf(n), /create-github-app-token|app-private-key/);
});

test('fork workflows keep no token in .git/config: checkout has persist-credentials: false', () => {
  for (const n of Object.keys(WRITES)) {
    const y = wf(n);
    assert.match(y, /uses: actions\/checkout@[0-9a-f]{40} # v\S+\n {8}with:\n {10}persist-credentials: false/, n);
  }
});

test('third-party actions are pinned by full commit sha (our own devkit tag excepted)', () => {
  for (const f of fs.readdirSync(dir).filter((n) => n.endsWith('.yml'))) {
    for (const [, ref] of fs.readFileSync(`${dir}${f}`, 'utf8').matchAll(/^\s*-?\s*uses: (\S+)/gm)) {
      if (ref.startsWith('Stealthx3/') || ref.startsWith('./')) continue;
      assert.match(ref, /@[0-9a-f]{40}$/, `${f}: ${ref}`);
    }
  }
});

test('adopt runs in two jobs: the check job has no token, only publish does', () => {
  const y = wf('adopt');
  const check = /^ {2}check:\n([\s\S]*?)^ {2}publish:/m.exec(y)[1];
  const publish = y.slice(y.indexOf('\n  publish:'));
  assert.match(check, /permissions:\n {6}contents: read\n/);
  assert.match(check, /icesuite fork adopt --prepare/);
  assert.doesNotMatch(check, /GH_TOKEN|GITHUB_TOKEN|secrets\.|create-github-app-token|github\.token/);
  assert.match(publish, /needs: check/);
  assert.match(publish, /icesuite fork adopt --publish "\$RUNNER_TEMP\/adoption" --apply/);
  assert.doesNotMatch(publish, /--prepare/);
});

test('adopt\'s check job takes the checks\' toolchain as inputs (Node, optionally a JDK); publish keeps its own', () => {
  const y = wf('adopt');
  assert.match(y, /node-version:\n {8}description:[^\n]+\n {8}type: string\n {8}default: '24'/);
  assert.match(y, /java-version:\n {8}description:[^\n]+\n {8}type: string\n {8}default: ''/);
  const check = /^ {2}check:\n([\s\S]*?)^ {2}publish:/m.exec(y)[1];
  assert.match(check, /node-version: \$\{\{ inputs\.node-version \}\}/);
  assert.match(check, /setup-java@[0-9a-f]{40} # v\S+\n {8}if: inputs\.java-version != ''/);
  assert.doesNotMatch(y.slice(y.indexOf('\n  publish:')), /inputs\.(node|java)-version/);
});
