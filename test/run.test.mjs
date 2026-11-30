import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCommon, Plan } from '../lib/run.mjs';

test('local runs default to a dry run, CI to acting', () => {
  assert.equal(parseCommon([], {}).dryRun, true);
  assert.equal(parseCommon([], { CI: 'true' }).dryRun, false);
});

test('--dry-run and --apply override the default', () => {
  assert.equal(parseCommon(['--apply'], {}).dryRun, false);
  assert.equal(parseCommon(['--dry-run'], { CI: 'true' }).dryRun, true);
  assert.equal(parseCommon(['-n'], { CI: 'true' }).dryRun, true);
});

test('--manifest collects files; other words are left over', () => {
  const o = parseCommon(['--manifest', 'a.json', '--manifest=b', '-m', 'c', '--json', 'extra'], {});
  assert.deepEqual(o.manifests, ['a.json', 'b', 'c']);
  assert.equal(o.json, true);
  assert.deepEqual(o.rest, ['extra']);
  assert.throws(() => parseCommon(['--manifest'], {}), /needs a file/);
});

test('a dry run prints every step and runs none', async () => {
  const out = []; let ran = 0;
  const r = await new Plan({ dryRun: true, log: (l) => out.push(l) }).step('push x', () => ran++).step('open PR', () => ran++).run();
  assert.equal(ran, 0);
  assert.deepEqual(out, ['would push x', 'would open PR', '(dry run: nothing changed; --apply to act)']);
  assert.ok(r.every((s) => !s.ran));
});

test('a real run carries out each step in order and stops at a failure', async () => {
  const out = []; const order = [];
  const plan = new Plan({ dryRun: false, log: (l) => out.push(l) })
    .step('one', () => order.push(1)).step('two', () => { throw new Error('boom'); }).step('three', () => order.push(3));
  await assert.rejects(plan.run(), /boom/);
  assert.deepEqual(order, [1]);
  assert.deepEqual(out, ['→ one', '→ two']);
});
