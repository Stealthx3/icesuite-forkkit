import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { loadFork, crossChecks, withDefaults } from '../lib/config.mjs';
import { tmp, manifest } from './helpers.mjs';

const EXAMPLES = new URL('../examples/forks/', import.meta.url).pathname;

test('the five forks\' manifests are valid', async () => {
  const files = fs.readdirSync(EXAMPLES).filter((f) => f.endsWith('.json'));
  assert.equal(files.length, 5);
  for (const f of files) {
    const r = await loadFork(path.join(EXAMPLES, f));
    assert.deepEqual(r.errors, [], f);
    assert.ok(r.fork, f);
  }
});

test('defaults fill in; a hard fork defaults to adopt none', () => {
  const t = withDefaults({ upstream: 'a/b', kind: 'tracking' });
  assert.equal(t.track, 'releases');
  assert.deepEqual(t.branches, { upstream: 'upstream', work: 'main', adoptPrefix: 'forkkit/adopt/' });
  assert.equal(t.adopt, 'review');
  assert.equal(withDefaults({ upstream: 'a/b', kind: 'hard', track: 'main', forkPoint: 'abc1234' }).adopt, 'none');
  assert.equal(withDefaults({ upstream: 'a/b', kind: 'tracking', branches: { work: 'develop' } }).branches.upstream, 'upstream');
});

test('rules across fields', () => {
  assert.match(crossChecks({ upstream: 'a/b', kind: 'tracking', track: 'master' }).join(), /stable releases only/);
  assert.match(crossChecks({ upstream: 'a/b', kind: 'hard', track: 'main' }).join(), /must name its fork point/);
  assert.match(crossChecks({ upstream: 'a/b', kind: 'hard', forkPoint: 'abc1234' }).join(), /watches an upstream branch/);
  assert.match(crossChecks({ upstream: 'a/b', kind: 'hard', track: 'main', forkPoint: 'abc1234', adopt: 'auto' }).join(), /never adopts/);
  assert.match(crossChecks({ upstream: 'a/b', kind: 'tracking', forkPoint: 'abc1234' }).join(), /only hard forks have a fork point/);
  assert.match(crossChecks({ upstream: 'a/b', kind: 'tracking', tagPattern: '(' }).join(), /not a valid regular expression/);
  assert.deepEqual(crossChecks({ upstream: 'a/b', kind: 'tracking' }), []);
});

test('schema errors name the field', async () => {
  const d = tmp();
  const bad = await loadFork(manifest(d, 'x', 'o/x', { upstream: 'a/b', kind: 'soft', adopt: 'sometimes', extra: 1 }));
  const text = bad.errors.join('\n');
  assert.match(text, /\/fork\/kind: must be one of/);
  assert.match(text, /\/fork\/adopt: must be one of/);
  assert.match(text, /\/fork\/extra: unknown key/);
  assert.equal(bad.fork, null);
  const missing = await loadFork(manifest(d, 'y', 'o/y', { kind: 'tracking' }));
  assert.match(missing.errors.join(), /missing required "upstream"/);
});

test('a manifest without the plug-in listed, or without a fork section, is an error', async () => {
  const d = tmp();
  const f = path.join(d, 'a.json');
  fs.writeFileSync(f, JSON.stringify({ schemaVersion: 1, devkit: '1.0.0', project: { name: 'a' }, fork: { upstream: 'a/b', kind: 'tracking' } }));
  assert.match((await loadFork(f)).errors.join(), /belongs to plug-in icesuite-forkkit/);
  fs.writeFileSync(f, JSON.stringify({ schemaVersion: 1, devkit: '1.0.0', project: { name: 'a' } }));
  assert.match((await loadFork(f)).errors.join(), /no "fork" section/);
  fs.writeFileSync(f, '{ nope');
  assert.match((await loadFork(f)).errors.join(), /not valid JSON/);
});

test('a folder is read through devkit\'s loader', async () => {
  const d = tmp();
  fs.writeFileSync(path.join(d, '.icesuite.json'), fs.readFileSync(path.join(EXAMPLES, 'icetome.icesuite.json')));
  const r = await loadFork(d);
  assert.deepEqual(r.errors, []);
  assert.equal(r.name, 'IceTome');
  assert.equal(r.fork.branches.work, 'develop');
  assert.match((await loadFork(tmp())).errors.join(), /no \.icesuite\.json/);
});
