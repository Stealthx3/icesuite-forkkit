// Small git helpers, plus where repositories live.
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';

export class GitError extends Error {}

/** Run git; returns trimmed stdout. Throws GitError unless `allowFail`, which returns null instead. */
export function git(args, { cwd, allowFail = false, env = {} } = {}) {
  const r = spawnSync('git', args, {
    cwd, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', ...env },
  });
  if (r.error) throw new GitError(`cannot run git: ${r.error.message}`);
  if (r.status !== 0) {
    if (allowFail) return null;
    throw new GitError(`git ${args.join(' ')} failed: ${(r.stderr || '').trim().split('\n').slice(-3).join(' | ')}`);
  }
  return r.stdout.trim();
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
