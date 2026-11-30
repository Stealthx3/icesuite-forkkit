// The reusable workflows: each is callable, runs one forkkit command, holds the per-fork lock, asks only for
// the permissions its command needs, and never forces a push. (YAML syntax is checked in the lab with
// scripts/test-matrix.sh; GitHub checks the rest when a sandbox fork calls them.)
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const dir = new URL('../.github/workflows/', import.meta.url).pathname;
const wf = (n) => fs.readFileSync(`${dir}fork-${n}.yml`, 'utf8');
const WRITES = { mirror: ['contents: write', 'issues: write'], adopt: ['contents: write', 'pull-requests: write', 'issues: write'], canary: ['contents: read'], markers: ['contents: read'] };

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
  for (const n of ['canary', 'markers']) assert.doesNotMatch(wf(n), /create-github-app-token|app-private-key/);
});
