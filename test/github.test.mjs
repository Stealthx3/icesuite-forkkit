// The GitHub helpers against a local stand-in for the REST API.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openPrs, lastScheduledRun, fileIssue } from '../lib/github.mjs';
import { fakeApi } from './helpers.mjs';

test('open PRs and the last scheduled run', async () => {
  const api = await fakeApi({
    'GET /repos/me/f/pulls': () => [200, [{ number: 3, head: { ref: 'forkkit/adopt/v1' }, html_url: 'h3' }]],
    'GET /repos/me/f/actions/runs': () => [200, { workflow_runs: [{ name: 'mirror', created_at: '2026-11-30T00:00:00Z', conclusion: 'success', html_url: 'r' }] }],
    'GET /repos/me/empty/actions/runs': () => [200, { workflow_runs: [] }],
  });
  const env = { FORKKIT_GITHUB_API: api.url };
  try {
    assert.deepEqual(await openPrs('me/f', env), [{ number: 3, headRefName: 'forkkit/adopt/v1', url: 'h3' }]);
    assert.equal((await lastScheduledRun('me/f', env)).name, 'mirror');
    assert.equal(await lastScheduledRun('me/empty', env), null);
    assert.equal(await lastScheduledRun('me/missing', env), undefined);
    assert.equal(await openPrs('me/missing', env), null);
    assert.equal(await openPrs('me/f', { ...env, FORKKIT_GH: '0' }), null);
    assert.match(api.seen.find((s) => s.key === 'GET /repos/me/f/actions/runs').url, /event=schedule/);
  } finally { await api.close(); }
});

test('fileIssue opens a new issue, or comments on an open one with the same title', async () => {
  const issues = [{ number: 9, title: 'other', html_url: 'i9' }, { number: 10, title: 'a PR', pull_request: {}, html_url: 'p10' }];
  const api = await fakeApi({
    'GET /repos/me/f/issues': () => [200, issues],
    'POST /repos/me/f/issues': (b) => { issues.push({ number: 11, title: b.title, html_url: 'i11' }); return [201, { number: 11, html_url: 'i11' }]; },
    'POST /repos/me/f/issues/11/comments': () => [201, {}],
  });
  const env = { FORKKIT_GITHUB_API: api.url, GH_TOKEN: 'test-token' };
  try {
    assert.deepEqual(await fileIssue('me/f', 'mirror diverged', 'body', env), { number: 11, url: 'i11', created: true });
    assert.deepEqual(await fileIssue('me/f', 'mirror diverged', 'again', env), { number: 11, url: 'i11', created: false });
    assert.equal(api.seen.filter((s) => s.key === 'POST /repos/me/f/issues').length, 1);
    assert.equal(api.seen.find((s) => s.key === 'POST /repos/me/f/issues/11/comments').body.body, 'again');
    assert.ok(api.seen.every((s) => s.auth === 'Bearer test-token'));
  } finally { await api.close(); }
});
