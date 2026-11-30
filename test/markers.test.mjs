import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { countMarkers, checkMarkers, formatMarkers, markdownMarkers, cmdMarkersOne } from '../lib/markers.mjs';
import { withDefaults } from '../lib/config.mjs';
import { tmp, work, manifest } from './helpers.mjs';

const BIN = new URL('../bin/fork.mjs', import.meta.url).pathname;
const M = 'FORK-HOOK';

test('marked lines, a covered line below a marker, unmarked lines, removals', () => {
  const diff = [
    'diff --git a/src/a.c b/src/a.c', '--- a/src/a.c', '+++ b/src/a.c',
    '@@ -1,0 +2,3 @@',
    '+call(); // FORK-HOOK: theme',
    '+next();',            // covered by the marker line above
    '+third();',           // unmarked: the cover lasts one line
    '@@ -9 +10 @@',
    '-old();',
    '+new();',             // unmarked
    'diff --git a/b.txt b/b.txt', '--- a/b.txt', '+++ b/b.txt',
    '@@ -1 +1,2 @@',
    '+# FORK-HOOK: ignore build output',
    '@@ -5,0 +6 @@',
    '+build/',             // a new hunk ends the cover: unmarked
  ].join('\n');
  const r = countMarkers(diff, M);
  assert.deepEqual(r.totals, { add: 6, del: 1, marked: 2, covered: 1, unmarked: 3, files: 2 });
  assert.deepEqual(r.files['src/a.c'], { add: 4, del: 1, marked: 1, covered: 1, unmarked: 2 });
  assert.deepEqual(r.unmarked.map((u) => u.line), ['third();', 'new();', 'build/']);
});

test('hook-count.sh quirks are kept: a removed "-- " line reads as a header; a removal keeps the cover', () => {
  const diff = ['+++ b/q.sql', '@@ -1,2 +1,2 @@', '--- old comment', '+-- FORK-HOOK: new comment', '-x', '+y'].join('\n');
  const r = countMarkers(diff, M);
  assert.equal(r.totals.del, 1);      // "--- old comment" is skipped, as awk's /^--- / does
  assert.equal(r.totals.covered, 1);  // "-x" between the marker and "+y" doesn't end the cover
  assert.equal(r.totals.unmarked, 0);
});

/** upstream base: a.txt, README.md; mirror branch "upstream" there; main edits both and adds a file. */
function repo() {
  const w = work(path.join(tmp(), 'r'));
  w.commit('base a', 'a.txt'); w.commit('base readme', 'README.md');
  w.git('branch', 'upstream');
  fs.appendFileSync(path.join(w.dir, 'a.txt'), `ok // ${M}: why\nnot marked\n`);
  fs.appendFileSync(path.join(w.dir, 'README.md'), 'our readme\n');
  fs.writeFileSync(path.join(w.dir, 'new.txt'), 'a new file is ours\n');
  w.git('add', '-A'); w.git('commit', '-q', '-m', 'fork work');
  return w;
}
const fk = (extra = {}) => withDefaults({ upstream: 'a/b', kind: 'tracking', marker: M, exempt: ['README.md'], ...extra });

test('in a repository: base from the mirror branch, new files and exempt paths skipped', () => {
  const w = repo();
  const r = checkMarkers(fk(), { repo: w.dir });
  assert.equal(r.baseRef, 'upstream');
  assert.equal(r.base, w.git('rev-parse', 'upstream'));
  assert.deepEqual(Object.keys(r.files), ['a.txt']);
  assert.deepEqual(r.totals, { add: 2, del: 0, marked: 1, covered: 1, unmarked: 0, files: 1 });
  const strict = checkMarkers(fk({ exempt: [] }), { repo: w.dir });
  assert.equal(strict.totals.unmarked, 1);
  assert.match(formatMarkers(strict).join('\n'), /README\.md .*UNMARKED 1[\s\S]*markers: FAIL[\s\S]*README\.md: our readme/);
  assert.match(markdownMarkers(strict), /^## FORK-HOOK count\n2 upstream files, 3 added lines, 1 marked, 0 removed, 1 unmarked\n/);
});

test('--base and --head override; no marker or no base is an error', () => {
  const w = repo();
  assert.equal(checkMarkers(fk(), { repo: w.dir, base: 'HEAD~1', head: 'HEAD~1' }).totals.add, 0);
  assert.throws(() => checkMarkers(withDefaults({ upstream: 'a/b', kind: 'tracking' }), { repo: w.dir }), /names no "marker"/);
  assert.throws(() => checkMarkers(fk({ branches: { upstream: 'nope' } }), { repo: w.dir }), /no base/);
});

test('exit code and step summary', () => {
  const w = repo();
  const summary = path.join(tmp(), 'summary.md');
  const lines = [];
  assert.equal(cmdMarkersOne({ fork: fk() }, { repo: w.dir, summary }, { log: (l) => lines.push(l), env: {} }), 0);
  assert.match(lines.at(-1), /markers: OK/);
  assert.match(fs.readFileSync(summary, 'utf8'), /\| `a\.txt` \| 2 \| 0 \| 1 \| 0 \|/);
  assert.equal(cmdMarkersOne({ fork: fk({ exempt: [] }) }, { repo: w.dir }, { log: () => {}, env: {} }), 1);
});

test('CLI: markers --repo with a manifest', () => {
  const w = repo();
  const m = manifest(tmp(), 'm', 'me/m', { upstream: 'a/b', kind: 'tracking', marker: M });
  const r = spawnSync(process.execPath, [BIN, 'markers', '--manifest', m, '--repo', w.dir], { encoding: 'utf8', env: { ...process.env, CI: '' } });
  assert.equal(r.status, 1, r.stderr);
  assert.match(r.stdout, /markers: FAIL/);
  const j = spawnSync(process.execPath, [BIN, 'markers', '--manifest', m, '--repo', w.dir, '--json'], { encoding: 'utf8', env: { ...process.env, CI: '' } });
  assert.equal(JSON.parse(j.stdout).totals.unmarked, 1);
});
