import test from 'node:test';
import assert from 'node:assert/strict';
import { parseLsRemoteTags, compareTags, stableTags, latestStable } from '../lib/tags.mjs';
import { DEFAULTS } from '../lib/config.mjs';

const A = 'a'.repeat(40), B = 'b'.repeat(40), C = 'c'.repeat(40);

test('ls-remote: an annotated tag resolves to its peeled commit', () => {
  const tags = parseLsRemoteTags(`${A}\trefs/tags/v1.0.0\n${B}\trefs/tags/v1.0.0^{}\n${C}\trefs/tags/v1.1.0\n`);
  assert.deepEqual(tags, [{ name: 'v1.0.0', sha: B }, { name: 'v1.1.0', sha: C }]);
});

test('ls-remote: the peeled line wins in either order', () => {
  assert.equal(parseLsRemoteTags(`${B}\trefs/tags/x^{}\n${A}\trefs/tags/x\n`)[0].sha, B);
});

test('versions compare by number, with or without a v', () => {
  assert.equal(compareTags('5.4.1', 'v2.3.1'), 1); // RomM moved from v-prefixed tags to bare ones
  assert.equal(compareTags('v3.1.10', 'v3.1.9'), 1);
  assert.equal(compareTags('v3.1.1', '3.1.1'), 0);
});

test('stable tags skip pre-releases and odd tags (RomM, argosy-launcher, jellyfin-desktop shapes)', () => {
  const names = ['v2.3.1', '5.4.1', '5.4.0', 'v.2.2.0', 'v3.0.0-beta.10', 'v2.1.0-pre2', 'archive/layer-base', '5.5.0-rc1'];
  assert.deepEqual(stableTags(names.map((name) => ({ name })), DEFAULTS.tagPattern).map((t) => t.name), ['5.4.1', '5.4.0', 'v2.3.1']);
  assert.equal(latestStable([{ name: 'v2.0.0' }, { name: 'v2.1.0-pre2' }, { name: 'v1.12.0' }], DEFAULTS.tagPattern).name, 'v2.0.0');
  assert.equal(latestStable([], DEFAULTS.tagPattern), null);
});
