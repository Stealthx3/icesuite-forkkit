import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { loadFork } from '../lib/config.mjs';
import { cmdWatchOne, watchRun, markdownWatch, pathMatcher, topicMatcher, issueTitle, inlineCode } from '../lib/watch.mjs';
import { tmp, work, publish, manifest, sh } from './helpers.mjs';

/** upstream main: v1.0.0 (the fork point), then commits in and out of the watched paths and topics, and a merge. */
function world() {
  const root = tmp();
  const base = path.join(root, 'remotes');
  const up = work(path.join(root, 'up'));
  const edit = (file, msg) => { fs.mkdirSync(path.dirname(path.join(up.dir, file)), { recursive: true }); fs.appendFileSync(path.join(up.dir, file), `${msg}\n`); up.git('add', '-A'); up.git('commit', '-q', '-m', msg); return up.git('rev-parse', 'HEAD'); };
  edit('README.md', 'base'); up.tag('v1.0.0');
  const c = {};
  c.api = edit('services/api/server.js', 'fix: handle timeouts in the API');
  c.docs = edit('docs/guide.md', 'docs: typo');
  c.sec = edit('docs/notes.md', 'Security: escape titles\n\nCloses a stored XSS.');
  c.feed = edit('tools/feed-parsing/rss.js', 'chore: tidy');
  up.git('switch', '-q', '-c', 'side', c.api);
  c.side = edit('services/worker/job.js', 'feat: retry jobs');
  up.git('switch', '-q', 'main');
  up.git('merge', '-q', '--no-ff', '-m', 'Merge side', 'side');
  c.merge = up.git('rev-parse', 'HEAD');
  publish(up, base, 'acme/up');
  const env = { ...process.env, FORKKIT_GIT_BASE: `file://${base}`, FORKKIT_CACHE: path.join(root, 'cache'), FORKKIT_GH: '0', CI: '' };
  return { root, base, up, c, env, edit };
}
const hard = { upstream: 'acme/up', kind: 'hard', track: 'main', forkPoint: 'v1.0.0', watch: { paths: ['services/'], topics: ['security', 'feed parsing'] } };
const load = (w, fork = hard) => loadFork(manifest(w.root, 'sig', 'me/sig', fork));
function fakeGh(mark = null) {
  const calls = [];
  return { calls, api: { lastWatchMark: async (repo, title) => { calls.push(['mark', repo, title]); return mark; }, fileIssue: async (repo, title, body) => { calls.push(['issue', repo, title, body]); return { number: 3, url: 'i3', created: true }; } } };
}
const run = async (w, opts, g = fakeGh(), fork = hard) => {
  const lines = [];
  const code = await cmdWatchOne(await load(w, fork), { dryRun: false, ...opts }, { env: w.env, log: (l) => lines.push(l), api: g.api });
  return { code, out: lines.join('\n'), calls: g.calls };
};

test('lists the commits since the fork point that touch watched paths or topics; merges left out', async () => {
  const w = world();
  const r = watchRun(await load(w), { env: w.env });
  assert.equal(r.base, sh(w.up.dir, 'rev-parse', 'v1.0.0'));
  assert.equal(r.head, w.c.merge);
  assert.equal(r.total, 5);
  const by = Object.fromEntries(r.listed.map((c) => [c.sha, c]));
  assert.deepEqual(new Set(Object.keys(by)), new Set([w.c.api, w.c.sec, w.c.feed, w.c.side]));
  assert.deepEqual(by[w.c.api].paths, ['services/']);
  assert.deepEqual(by[w.c.sec].topics, ['security']); // in the message, any case
  assert.deepEqual(by[w.c.feed].topics, ['feed parsing']); // in a file path
  assert.deepEqual(r.byPath, { 'services/': 2 });
  const md = markdownWatch(await load(w), r);
  assert.match(md, /\*\*4\*\* of 5 commit\(s\)/);
  assert.match(md, new RegExp(`<!-- forkkit-watch: through ${w.c.merge} -->$`));
  assert.match(md, /https:\/\/github\.com\/acme\/up\/commit\//);
});

test('--apply files the standing issue; the next run starts from its mark and reports only what is new', async () => {
  const w = world();
  let r = await run(w, { dryRun: true });
  assert.match(r.out, /4 of 5 upstream commit\(s\)/);
  assert.match(r.out, /would report 4 commit\(s\) in me\/sig/);
  assert.deepEqual(r.calls.map((c) => c[0]), ['mark']);
  r = await run(w, {});
  const issue = r.calls.find((c) => c[0] === 'issue');
  assert.equal(issue[2], 'forkkit watch: upstream changes in acme/up');
  assert.equal(issue[2], issueTitle(await load(w)));
  assert.match(issue[3], new RegExp(`through ${w.c.merge}`));
  r = await run(w, {}, fakeGh(w.c.merge));
  assert.match(r.out, /last report [0-9a-f]{7}.*0 of 0/);
  assert.match(r.out, /nothing new to report/);
  assert.ok(!r.calls.some((c) => c[0] === 'issue'));
  const next = w.edit('services/api/server.js', 'fix: another');
  w.edit('docs/guide.md', 'docs: more');
  publish(w.up, w.base, 'acme/up');
  r = await run(w, {}, fakeGh(w.c.merge));
  assert.match(r.out, /1 of 2 upstream commit\(s\)/);
  assert.match(r.calls.find((c) => c[0] === 'issue')[3], new RegExp(next.slice(0, 7)));
});

test('--base and --head set the range by hand (and ignore the mark); --json prints the report', async () => {
  const w = world();
  const g = fakeGh(w.c.merge);
  const lines = [];
  await cmdWatchOne(await load(w), { dryRun: true, json: true, base: w.c.docs, head: w.c.feed }, { env: w.env, log: (l) => lines.push(l), api: g.api });
  const r = JSON.parse(lines[0]);
  assert.deepEqual(r.listed.map((c) => c.sha), [w.c.feed, w.c.sec]);
  assert.equal(r.total, 2);
  assert.ok(!g.calls.some((c) => c[0] === 'mark'));
});

test('a mark that left the branch\'s history falls back to the fork point, with a note', async () => {
  const w = world();
  const r = await run(w, { dryRun: true }, fakeGh('f'.repeat(40)));
  assert.match(r.out, /no longer in main's history; reporting from the fork point/);
  assert.match(r.out, /4 of 5/);
});

test('a tracking fork is not watched; no paths or topics lists every commit', async () => {
  const w = world();
  let r = await run(w, {}, fakeGh(), { upstream: 'acme/up', kind: 'tracking' });
  assert.match(r.out, /watch is for hard forks/);
  r = await run(w, { dryRun: true }, fakeGh(), { upstream: 'acme/up', kind: 'hard', track: 'main', forkPoint: 'v1.0.0' });
  assert.match(r.out, /5 of 5/);
});

test('path and topic matching', () => {
  assert.ok(pathMatcher('services/')('services/a.js'));
  assert.ok(!pathMatcher('services/')('servicesx/a.js'));
  assert.ok(pathMatcher('packages')('packages/x/y.ts'));
  assert.ok(!pathMatcher('packages')('packages-old/y.ts'));
  assert.ok(pathMatcher('src/*.js')('src/a.js'));
  assert.ok(!pathMatcher('src/*.js')('src/sub/a.js'));
  assert.ok(pathMatcher('**/feeds/**')('services/feeds/x.js'));
  const t = topicMatcher('feed parsing');
  assert.ok(t.text('Fix feed  parsing for Atom'));
  assert.ok(!t.text('feedparsingx'));
  assert.ok(t.file('services/feed-parsing/a.js') && t.file('lib/feed_parsing.js') && t.file('FeedParsing.ts'));
});

// Upstream's commit subjects go into the fork's issue: nothing in them may be live Markdown.
test('a hostile commit subject renders inert: no mentions, references, links, images or HTML', async () => {
  const w = world();
  const evil = 'thanks @someone; Fixes #1, see o/r#2 and https://evil.example/x ![i](https://evil.example/i.png) <details>`tick`</details> a|b';
  w.edit('services/api/server.js', evil);
  publish(w.up, w.base, 'acme/up');
  const f = await load(w);
  const md = markdownWatch(f, watchRun(f, { env: w.env }));
  const row = md.split('\n').find((l) => l.includes('someone'));
  assert.ok(row, md);
  // Remove every code span (a run of backticks up to the same run); what is left must hold none of it.
  const outside = row.replace(/(`+)(?!`)([\s\S]*?[^`])\1(?!`)/g, '');
  for (const live of ['@someone', '#1', 'o/r#2', 'https://evil', '![', '<details>', 'tick']) assert.ok(!outside.includes(live), `${live} is live in: ${row}`);
  assert.equal(row.split(/(?<!\\)\|/).length, 7, `the table row keeps its 5 cells: ${row}`);
});

test('inlineCode: a fence longer than any backtick run, padded at the edges, pipes escaped', () => {
  assert.equal(inlineCode('plain'), '`plain`');
  assert.equal(inlineCode('a `b` c'), '``a `b` c``');
  assert.equal(inlineCode('``x``'), '``` ``x`` ```');
  assert.equal(inlineCode('end`'), '`` end` ``');
  assert.equal(inlineCode('x|y'), '`x\\|y`');
  assert.equal(inlineCode('one\ntwo'), '`one two`');
});
