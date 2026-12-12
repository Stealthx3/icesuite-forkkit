// Throwaway worktrees for canary and adopt, so neither touches the checkout it runs from.
// Commits are fetched to FETCH_HEAD and read back as shas: no refs are left in the clone.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { git } from './git.mjs';

/** Fetch one ref from a URL into `repo` and return its commit sha (no ref is written). */
export function fetchSha(repo, url, ref) {
  git(['fetch', '-q', '--no-tags', url, ref], { cwd: repo });
  return git(['rev-parse', 'FETCH_HEAD^{commit}'], { cwd: repo });
}

/** Check that `repo` is a git repository; throws a clear error if not. */
export function requireRepo(repo) {
  if (!fs.existsSync(repo) || git(['rev-parse', '--git-dir'], { cwd: repo, allowFail: true }) === null) {
    throw new Error(`${repo} is not a git repository (--repo names a clone of the fork)`);
  }
}

/** Identity for commits forkkit makes: the clone's own if set, else FORKKIT_GIT_NAME/EMAIL, else the Actions bot. */
export function identity(repo, env = process.env) {
  const name = env.FORKKIT_GIT_NAME || git(['config', 'user.name'], { cwd: repo, allowFail: true }) || 'github-actions[bot]';
  const email = env.FORKKIT_GIT_EMAIL || git(['config', 'user.email'], { cwd: repo, allowFail: true }) || '41898282+github-actions[bot]@users.noreply.github.com';
  return ['-c', `user.name=${name}`, '-c', `user.email=${email}`];
}

/** Run fn(dir) in a detached worktree of `repo` at `sha`; the worktree is removed afterwards, even on error. */
export async function withWorktree(repo, sha, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'forkkit-wt-'));
  git(['worktree', 'add', '-q', '--detach', dir, sha], { cwd: repo });
  try { return await fn(dir); }
  finally {
    // Untrusted: adopt's checks may have changed the clone (see git()).
    git(['worktree', 'remove', '--force', dir], { cwd: repo, allowFail: true, untrusted: true });
    fs.rmSync(dir, { recursive: true, force: true });
    git(['worktree', 'prune'], { cwd: repo, allowFail: true, untrusted: true });
  }
}

/** Files left in conflict after a merge. */
export const conflicted = (dir) => git(['diff', '--name-only', '--diff-filter=U'], { cwd: dir }).split('\n').filter(Boolean);
