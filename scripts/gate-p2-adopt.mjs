// Gate P2 (adopt): on a scratch copy of IceRom,
//   1. adopt replays IceRom's most recent adopted release (RomM 5.4.1) and ends with the same tree as the
//      real adoption branch (themeable-upstream/5.4.1, commit f88ae0654), and merges itself (adopt: auto);
//   2. a deliberately broken check leaves the pull request open and files an issue;
//   3. (P3 item 3.0) the same replay in two jobs: adopt --prepare with no token, then adopt --publish, ends with
//      the same tree and merges itself.
// The scratch copy is a bare clone with main set back to where it was before the adoption. GitHub's API is a
// local stand-in that records the requests, so no real repository is touched; nothing is pushed to GitHub.
// Usage: node scripts/gate-p2-adopt.mjs [scratch-dir]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { execFileSync, spawn } from 'node:child_process';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const S = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), 'forkkit-gate-'));
const FORK = path.join(S, 'romm-themeable.git');
const WORK = path.join(S, 'romm-work');
// From IceRom's history: the PR #1 merge 8c5bc7854 = main d5d8c7903 + adoption branch f88ae0654, whose
// first commit 7888fdbc4 merged RomM 5.4.1 into main 0e28e87ff.
const BEFORE = '0e28e87ff';
const ADOPTED = 'f88ae0654';
const git = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8' }).trim();

if (!fs.existsSync(FORK)) execFileSync('git', ['clone', '-q', '--bare', 'https://github.com/Stealthx3/romm-themeable.git', FORK], { stdio: 'inherit' });
const want = git(FORK, 'rev-parse', `${ADOPTED}^{tree}`);

/** IceRom's adoption as its workflow ran it for 5.4.1 (before the later major-version bump was added). */
const fork = {
  upstream: 'rommapp/romm', kind: 'tracking', track: 'releases',
  branches: { upstream: 'upstream', work: 'main', adoptPrefix: 'themeable-upstream/' },
  keepOurs: ['docker-compose.yml'],
  reapply: 'cd themeable && node scripts/catalog.mjs && node scripts/example.mjs && echo "$FORKKIT_TAG" > ROMM_VERSION && sed -i -E "s/(romm-themeable:|ROMM_VERSION: )[0-9]+\\.[0-9]+\\.[0-9]+[A-Za-z0-9.-]*/\\1$FORKKIT_TAG/g" ../docker-compose.yml',
  checks: [
    { name: 'compatibility', run: 'cd themeable && node scripts/check-upstream.mjs --report "$FORKKIT_REPORT_DIR/check.md"' },
    { name: 'tests', run: 'cd themeable && npm test' },
  ],
  adopt: 'auto',
};
const manifest = (name, f) => {
  const file = path.join(S, `${name}.icesuite.json`);
  fs.writeFileSync(file, JSON.stringify({ schemaVersion: 1, devkit: '1.0.0', project: { name: 'romm-themeable', title: 'IceRom (scratch)', repo: 'Stealthx3/romm-themeable', kind: 'app' }, plugins: { 'icesuite-forkkit': '0.1.0' }, fork: f }, null, 2));
  return file;
};

/** Reset the scratch fork: main back to before the adoption, no adoption branches; a fresh working clone. */
function reset() {
  git(FORK, 'update-ref', 'refs/heads/main', git(FORK, 'rev-parse', BEFORE));
  for (const b of git(FORK, 'for-each-ref', '--format=%(refname)', 'refs/heads/themeable-upstream/').split('\n').filter(Boolean)) git(FORK, 'update-ref', '-d', b);
  fs.rmSync(WORK, { recursive: true, force: true });
  execFileSync('git', ['clone', '-q', '--shared', FORK, WORK]);
}

/** A stand-in for GitHub's API that records requests. */
async function fakeGitHub() {
  const seen = [];
  let n = 100;
  const server = http.createServer((req, res) => {
    let data = '';
    req.on('data', (c) => { data += c; });
    req.on('end', () => {
      const body = data ? JSON.parse(data) : null;
      const key = `${req.method} ${req.url.split('?')[0]}`;
      seen.push({ key, body });
      let out = [404, { message: 'Not Found' }];
      if (key === 'POST /repos/Stealthx3/romm-themeable/pulls') out = [201, { number: ++n, html_url: `(scratch PR #${n})` }];
      else if (/^PUT \/repos\/Stealthx3\/romm-themeable\/pulls\/\d+\/merge$/.test(key)) out = [200, { sha: '(scratch merge)', merged: true }];
      else if (key === 'GET /repos/Stealthx3/romm-themeable/issues') out = [200, []];
      else if (key === 'POST /repos/Stealthx3/romm-themeable/issues') out = [201, { number: ++n, html_url: `(scratch issue #${n})` }];
      res.writeHead(out[0], { 'content-type': 'application/json' }); res.end(JSON.stringify(out[1]));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${server.address().port}`, seen, close: () => new Promise((r) => server.close(r)) };
}

const adopt = (m, api, mode = ['--apply'], token = true) => new Promise((resolve) => {
  const env = { ...process.env, ICESUITE_PLUGIN_PATH: ROOT, ICESUITE_ROOT: ROOT, FORKKIT_GITHUB_API: api.url, GH_TOKEN: token ? 'scratch-token' : '', CI: '', FORKKIT_GIT_NAME: 'romm-themeable bot', FORKKIT_GIT_EMAIL: '41898282+github-actions[bot]@users.noreply.github.com' };
  if (!token) delete env.GH_TOKEN;
  const p = spawn('icesuite', ['fork', 'adopt', '--manifest', m, '--tag', '5.4.1', '--repo', WORK, '--fork-url', `file://${FORK}`, ...mode], { env, cwd: ROOT });
  let out = '';
  p.stdout.on('data', (d) => { out += d; }); p.stderr.on('data', (d) => { out += d; });
  p.on('exit', (code) => resolve({ code, out }));
});

const results = [];
const api = await fakeGitHub();
try {
  // 1. Replay.
  reset();
  let r = await adopt(manifest('replay', fork), api);
  console.log('== replay RomM 5.4.1 (adopt: auto)\n' + r.out.trim().replace(new RegExp(S, 'g'), '<scratch>'));
  const got = git(FORK, 'rev-parse', 'themeable-upstream/5.4.1^{tree}');
  const calls = api.seen.map((s) => s.key);
  const merged = calls.some((k) => /^PUT \/repos\/[^ ]+\/pulls\/\d+\/merge$/.test(k));
  console.log(`\nexit code ${r.code}\nadoption branch tree ${got}\nreal adoption tree   ${want} (${ADOPTED})\nrequests: ${calls.join(', ')}`);
  results.push(['replay ends with the same tree', got === want]);
  results.push(['replay is green and merges itself', r.code === 0 && merged]);

  // 2. A deliberately broken check.
  reset();
  api.seen.length = 0;
  const broken = { ...fork, checks: [...fork.checks, { name: 'deliberately broken', run: 'echo "this check is broken on purpose" >&2; exit 1' }] };
  r = await adopt(manifest('broken', broken), api);
  console.log('\n== same replay with a deliberately broken check\n' + r.out.trim().replace(new RegExp(S, 'g'), '<scratch>'));
  const keys = api.seen.map((s) => s.key);
  const pr = api.seen.find((s) => s.key.endsWith('/pulls') && s.key.startsWith('POST'));
  const issue = api.seen.find((s) => s.key === 'POST /repos/Stealthx3/romm-themeable/issues');
  console.log(`\nexit code ${r.code}\nrequests: ${keys.join(', ')}`);
  if (pr) console.log(`PR title: ${pr.body.title}`);
  if (issue) console.log(`issue: ${issue.body.title}\n  ${issue.body.body.split('\n')[0]}`);
  results.push(['broken check: exit 1', r.code === 1]);
  results.push(['broken check: PR opened and not merged', !!pr && !keys.some((k) => k.endsWith('/merge'))]);
  results.push(['broken check: issue filed naming the check', !!issue && issue.body.body.includes('deliberately broken')]);

  // 3. Two jobs.
  reset();
  api.seen.length = 0;
  const hand = path.join(S, 'adoption');
  fs.rmSync(hand, { recursive: true, force: true });
  const m3 = manifest('split', fork);
  const prep = await adopt(m3, api, ['--prepare', hand], false);
  console.log('\n== the same replay in two jobs: --prepare (no token)\n' + prep.out.trim().replace(new RegExp(S, 'g'), '<scratch>'));
  const afterPrep = api.seen.length;
  const pushedByPrep = git(FORK, 'for-each-ref', '--format=%(refname)', 'refs/heads/themeable-upstream/');
  const pub = await adopt(m3, api, ['--publish', hand, '--apply']);
  console.log('\n== --publish\n' + pub.out.trim().replace(new RegExp(S, 'g'), '<scratch>'));
  const got3 = git(FORK, 'rev-parse', 'themeable-upstream/5.4.1^{tree}');
  const calls3 = api.seen.map((x) => x.key);
  console.log(`\nexit codes ${prep.code}, ${pub.code}\nadoption branch tree ${got3}\nrequests: ${calls3.join(', ')}`);
  results.push(['two jobs: --prepare makes no requests and pushes nothing', prep.code === 0 && afterPrep === 0 && pushedByPrep === '']);
  results.push(['two jobs: same tree', got3 === want]);
  results.push(['two jobs: --publish merges itself', pub.code === 0 && calls3.some((k) => /^PUT \/repos\/[^ ]+\/pulls\/\d+\/merge$/.test(k))]);
} finally { await api.close(); }

console.log('');
for (const [name, ok] of results) console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}`);
const all = results.every(([, ok]) => ok);
console.log(`\nGATE adopt: ${all ? 'PASS' : 'FAIL'}`);
process.exitCode = all ? 0 : 1;
