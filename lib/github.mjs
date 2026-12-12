// GitHub's REST API, with Node's fetch: open pull requests, scheduled runs, issues.
// Reads work anonymously on public repositories; writes need GH_TOKEN or GITHUB_TOKEN (CI).
// FORKKIT_GITHUB_API points at another API root (tests use a local server). FORKKIT_GH=0 turns reads off.

export const apiRoot = (env = process.env) => (env.FORKKIT_GITHUB_API || 'https://api.github.com').replace(/\/$/, '');
const token = (env) => env.GH_TOKEN || env.GITHUB_TOKEN || '';

/** One request. Returns the parsed JSON body; throws with the status on an error response. */
export async function api(method, route, { env = process.env, body } = {}) {
  const headers = { accept: 'application/vnd.github+json', 'user-agent': 'icesuite-forkkit', 'x-github-api-version': '2022-11-28' };
  if (token(env)) headers.authorization = `Bearer ${token(env)}`;
  if (body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(`${apiRoot(env)}${route}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(20000) });
  const text = await res.text();
  if (!res.ok) throw new Error(`GitHub ${method} ${route}: ${res.status} ${text.slice(0, 200)}`);
  return text ? JSON.parse(text) : null;
}

/** Reads are off under FORKKIT_GH=0, and while tests point git at local repositories without an API server. */
const readsOff = (env) => env.FORKKIT_GH === '0' || (env.FORKKIT_GIT_BASE && !env.FORKKIT_GITHUB_API);

/** Open pull requests: [{ number, headRefName, url }], or null when they can't be read. */
export async function openPrs(repo, env = process.env) {
  if (readsOff(env)) return null;
  try {
    const out = [];
    for (let page = 1; page <= 5; page++) {
      const batch = await api('GET', `/repos/${repo}/pulls?state=open&per_page=100&page=${page}`, { env });
      out.push(...batch.map((p) => ({ number: p.number, headRefName: p.head.ref, url: p.html_url })));
      if (batch.length < 100) break;
    }
    return out;
  } catch { return null; }
}

/** The newest scheduled workflow run: { name, created, conclusion, url }, null if there is none, undefined if unreadable. */
export async function lastScheduledRun(repo, env = process.env) {
  if (readsOff(env)) return undefined;
  try {
    const r = await api('GET', `/repos/${repo}/actions/runs?event=schedule&per_page=1`, { env });
    const run = r.workflow_runs && r.workflow_runs[0];
    return run ? { name: run.name, created: run.created_at, conclusion: run.conclusion, url: run.html_url } : null;
  } catch { return undefined; }
}

/**
 * Open an issue unless an open one with the same title exists (then comment on it instead).
 * Returns { number, url, created }.
 */
export async function fileIssue(repo, title, body, env = process.env) {
  const open = await api('GET', `/repos/${repo}/issues?state=open&per_page=100`, { env });
  const same = open.find((i) => !i.pull_request && i.title === title);
  if (same) {
    await api('POST', `/repos/${repo}/issues/${same.number}/comments`, { env, body: { body } });
    return { number: same.number, url: same.html_url, created: false };
  }
  const made = await api('POST', `/repos/${repo}/issues`, { env, body: { title, body } });
  return { number: made.number, url: made.html_url, created: true };
}

/**
 * The upstream commit watch's last report went up to: the newest `<!-- forkkit-watch: through <sha> -->` in the
 * newest issue titled `title` (open or closed), its body or comments. null if there is none or reads are off.
 */
export async function lastWatchMark(repo, title, env = process.env) {
  if (readsOff(env)) return null;
  const mark = /<!-- forkkit-watch: through ([0-9a-f]{40}|[0-9a-f]{64}) -->/g;
  const last = (text) => { let m; let found = null; while ((m = mark.exec(text || ''))) found = m[1]; mark.lastIndex = 0; return found; };
  const issues = await api('GET', `/repos/${repo}/issues?state=all&per_page=100`, { env });
  const issue = issues.filter((i) => !i.pull_request && i.title === title).sort((a, b) => b.number - a.number)[0];
  if (!issue) return null;
  let found = last(issue.body);
  for (let page = 1; page <= 10; page++) {
    const batch = await api('GET', `/repos/${repo}/issues/${issue.number}/comments?per_page=100&page=${page}`, { env });
    for (const c of batch) found = last(c.body) || found;
    if (batch.length < 100) break;
  }
  return found;
}

/** Open a pull request. Returns { number, url }. */
export async function createPr(repo, { base, head, title, body }, env = process.env) {
  const pr = await api('POST', `/repos/${repo}/pulls`, { env, body: { base, head, title, body } });
  return { number: pr.number, url: pr.html_url };
}

/** Merge a pull request with a merge commit, only if its head is still `sha`. Returns the merge commit sha. */
export async function mergePr(repo, number, sha, title, env = process.env) {
  const r = await api('PUT', `/repos/${repo}/pulls/${number}/merge`, { env, body: { merge_method: 'merge', sha, commit_title: title } });
  return r.sha;
}
