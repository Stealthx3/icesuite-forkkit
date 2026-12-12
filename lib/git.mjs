// Small git helpers, plus where repositories live.
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';

export class GitError extends Error {}

/**
 * Run git; returns trimmed stdout. Throws GitError unless `allowFail`, which returns null instead.
 * `untrusted`: the repository may have been changed by code forkkit doesn't trust (adopt's checks), so git
 * runs without credentials in its environment (a planted hook or fsmonitor would otherwise see them).
 */
export function git(args, { cwd, allowFail = false, env = {}, untrusted = false } = {}) {
  const r = spawnSync('git', args, {
    cwd, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024,
    env: { ...(untrusted ? scrubEnv(process.env) : process.env), GIT_TERMINAL_PROMPT: '0', ...env },
  });
  if (r.error) throw new GitError(`cannot run git: ${r.error.message}`);
  if (r.status !== 0) {
    if (allowFail) return null;
    throw new GitError(`git ${args.join(' ')} failed: ${(r.stderr || '').trim().split('\n').slice(-3).join(' | ')}`);
  }
  return r.stdout.trim();
}

/**
 * Environment variables that carry credentials or reach the Actions runtime. Commands the fork defines
 * (adopt's re-apply step and checks) run upstream's code, so they never see these: see scrubEnv.
 */
const SECRET_EXACT = new Set(['GH_TOKEN', 'GITHUB_TOKEN', 'GH_ENTERPRISE_TOKEN', 'GITHUB_ENTERPRISE_TOKEN',
  'ACTIONS_RUNTIME_TOKEN', 'ACTIONS_RUNTIME_URL', 'ACTIONS_ID_TOKEN_REQUEST_TOKEN', 'ACTIONS_ID_TOKEN_REQUEST_URL',
  'ACTIONS_CACHE_URL', 'ACTIONS_RESULTS_URL', 'GIT_ASKPASS', 'SSH_AUTH_SOCK']);
const SECRET_PATTERN = /(TOKEN|SECRET|PASSWORD|PASSWD|PRIVATE_KEY|_KEY|CREDENTIALS?)$|^GIT_CONFIG_|^FORKKIT_.*KEY/i;

/**
 * Environment for git in a repository forkkit made itself: no system or global config (code forkkit doesn't
 * trust may have written the user's), no hooks, no credential helper, TLS verified, plus `cfg` ([key, value]).
 */
export function isolatedEnv(cfg = []) {
  const all = [['core.hooksPath', '/dev/null'], ['credential.helper', ''], ['http.sslVerify', 'true'], ...cfg];
  const env = { GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_COUNT: String(all.length) };
  all.forEach(([k, v], i) => { env[`GIT_CONFIG_KEY_${i}`] = k; env[`GIT_CONFIG_VALUE_${i}`] = v; });
  return env;
}

/** A fresh bare repository that reads `objectsDir` through an alternates file (objects only: no config or hooks). */
export function borrowingRepo(objectsDir) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'forkkit-objects-'));
  git(['init', '-q', '--bare', dir], { env: isolatedEnv() });
  fs.writeFileSync(path.join(dir, 'objects', 'info', 'alternates'), `${objectsDir}\n`);
  return dir;
}

/** The objects folder of the repository at `repo` (shared by its worktrees). */
export function objectsDir(repo) {
  return path.join(path.resolve(repo, git(['rev-parse', '--git-common-dir'], { cwd: repo })), 'objects');
}

/** A copy of `env` without credentials (see SECRET_EXACT and SECRET_PATTERN), for running untrusted code. */
export function scrubEnv(env) {
  const out = {};
  for (const [k, v] of Object.entries(env)) if (!SECRET_EXACT.has(k) && !SECRET_PATTERN.test(k)) out[k] = v;
  return out;
}

/**
 * Push `sha` to `ref` on `url` from a fresh bare repository that borrows the working clone's objects
 * (`objectsDir`, see objectsDir()) through an alternates file, never from the working clone itself: adopt's checks run
 * upstream's code in a worktree of that clone, and could have planted hooks or config there (or in the user's
 * git config) to catch the token or redirect the push. The fresh repository reads no global or system config and
 * runs no hooks. For an https://github.com URL the token (GH_TOKEN, else GITHUB_TOKEN) goes to this one push as
 * an Authorization header passed through the environment, so it never lands in a config file or on a command
 * line. A plain push, never forced: the remote refuses anything but a fast-forward or a new branch.
 */
export function pushClean(objectsDir, sha, url, ref, env = process.env) {
  const cfg = [];
  const token = env.GH_TOKEN || env.GITHUB_TOKEN;
  if (token && /^https:\/\/github\.com\//.test(url)) {
    const key = 'http.https://github.com/.extraheader';
    cfg.push([key, ''], [key, `AUTHORIZATION: basic ${Buffer.from(`x-access-token:${token}`).toString('base64')}`]);
  }
  const clean = isolatedEnv(cfg);
  const dir = borrowingRepo(objectsDir);
  try {
    git(['push', '-q', url, `${sha}:${ref}`], { cwd: dir, env: clean });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

/**
 * The clone URL for owner/name, or a URL as given. FORKKIT_GIT_BASE (default https://github.com) lets
 * tests point every owner/name at local bare repositories: <base>/<owner>/<name>.git.
 */
export function repoUrl(spec, env = process.env) {
  if (/^(https?|file|ssh):\/\//.test(spec) || spec.startsWith('/')) return spec;
  const base = (env.FORKKIT_GIT_BASE || 'https://github.com').replace(/\/$/, '');
  return `${base}/${spec}.git`;
}

/** forkkit's cache folder: $FORKKIT_CACHE, else $XDG_CACHE_HOME/icesuite-forkkit, else ~/.cache/icesuite-forkkit. */
export function cacheRoot(env = process.env) {
  if (env.FORKKIT_CACHE) return path.resolve(env.FORKKIT_CACHE);
  return path.join(env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache'), 'icesuite-forkkit');
}

/**
 * A bare, commits-only cache repository for one fork, outside any working copy, so reading status never
 * touches a checkout. Remotes "fork" and "upstream" fetch with --filter=tree:0 (commits, no trees or files).
 */
export function cacheRepo(slug, forkUrl, upstreamUrl, env = process.env) {
  const dir = path.join(cacheRoot(env), `${slug.replace(/[^A-Za-z0-9._-]+/g, '-')}.git`);
  if (!fs.existsSync(path.join(dir, 'HEAD'))) {
    fs.mkdirSync(dir, { recursive: true });
    git(['init', '-q', '--bare', dir]);
  }
  for (const [name, url] of [['fork', forkUrl], ['upstream', upstreamUrl]]) {
    if (git(['remote', 'get-url', name], { cwd: dir, allowFail: true }) === null) git(['remote', 'add', name, url], { cwd: dir });
    else git(['remote', 'set-url', name, url], { cwd: dir });
    git(['config', `remote.${name}.promisor`, 'true'], { cwd: dir });
    git(['config', `remote.${name}.partialclonefilter`, 'tree:0'], { cwd: dir });
  }
  return dir;
}

/** Fetch refspecs from a cache remote, commits only, no tags. */
export function fetchInto(dir, remote, refspecs) {
  if (!refspecs.length) return;
  git(['fetch', '-q', '--no-tags', '--prune', '--filter=tree:0', remote, ...refspecs], { cwd: dir });
}

/** Branch name → commit sha for a remote, from ls-remote. */
export function remoteHeads(url) {
  const out = git(['ls-remote', '--heads', url]);
  return Object.fromEntries(out.split('\n').filter(Boolean).map((l) => { const [sha, ref] = l.split('\t'); return [ref.replace(/^refs\/heads\//, ''), sha]; }));
}

/** Does `a` sit in the history of `b`? */
export const isAncestor = (dir, a, b) => git(['merge-base', '--is-ancestor', a, b], { cwd: dir, allowFail: true }) !== null;
