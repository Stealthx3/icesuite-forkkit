// Through devkit: `icesuite fork …` finds this package as a plug-in, and `icesuite doctor` validates the
// fork section with forkkit's schema. Needs devkit installed (CI installs the pinned 1.0.0); skipped otherwise.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { tmp } from './helpers.mjs';

const ROOT = new URL('..', import.meta.url).pathname;
function devkitBin() {
  try {
    const p = path.join(execFileSync('npm', ['root', '-g'], { encoding: 'utf8' }).trim(), 'icesuite-devkit', 'bin', 'icesuite.mjs');
    return fs.existsSync(p) ? p : null;
  } catch { return null; }
}
const BIN = devkitBin();
const opts = { skip: BIN ? false : 'icesuite-devkit is not installed globally' };

function repoWith(manifest) {
  const d = tmp();
  fs.writeFileSync(path.join(d, '.icesuite.json'), JSON.stringify(manifest, null, 2));
  return d;
}
const icesuite = (cwd, ...args) => spawnSync(process.execPath, [BIN, ...args], {
  cwd, encoding: 'utf8', env: { ...process.env, ICESUITE_PLUGIN_PATH: ROOT, ICESUITE_ROOT: '', FORKKIT_GH: '0' },
});

test('devkit runs icesuite fork from the plug-in', opts, () => {
  const ex = JSON.parse(fs.readFileSync(path.join(ROOT, 'examples/forks/icetome.icesuite.json'), 'utf8'));
  ex.plugins = { 'icesuite-forkkit': JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version };
  const d = repoWith(ex);
  const v = icesuite(d, 'fork', 'version');
  assert.equal(v.status, 0, v.stderr);
  const c = icesuite(d, 'fork', 'check');
  assert.equal(c.status, 0, c.stdout + c.stderr);
  assert.match(c.stdout, /IceTome, tracking fork of grimmory-tools\/grimmory/);
  const doc = icesuite(d, 'doctor');
  assert.match(doc.stdout, /plug-in icesuite-forkkit \S+: fork/);
});

test('devkit doctor rejects a fork section that breaks forkkit\'s schema', opts, () => {
  const d = repoWith({ schemaVersion: 1, devkit: '1.0.0', project: { name: 'x' }, plugins: { 'icesuite-forkkit': '0.1.0' }, fork: { upstream: 'a/b', kind: 'soft' } });
  const doc = icesuite(d, 'doctor');
  assert.equal(doc.status, 1);
  assert.match(doc.stdout, /icesuite-forkkit: \/fork\/kind: must be one of/);
});
