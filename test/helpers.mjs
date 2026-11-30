// Scratch repositories for tests: local bare repositories stand in for upstream and the fork, reached
// through FORKKIT_GIT_BASE, so no test touches the network or a real fork.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const ENV = { ...process.env, GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.invalid', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.invalid', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
export const sh = (cwd, ...args) => execFileSync('git', args, { cwd, env: ENV, encoding: 'utf8' }).trim();

export function tmp(prefix = 'forkkit-') { return fs.mkdtempSync(path.join(os.tmpdir(), prefix)); }

/** A working repo with one commit per call to commit(). */
export function work(dir) {
  fs.mkdirSync(dir, { recursive: true });
  sh(dir, 'init', '-q', '-b', 'main');
  let n = 0;
  return {
    dir,
    commit(msg = `c${++n}`, file = 'file.txt') { fs.appendFileSync(path.join(dir, file), `${msg}\n`); sh(dir, 'add', '-A'); sh(dir, 'commit', '-q', '-m', msg); return sh(dir, 'rev-parse', 'HEAD'); },
    tag(name, annotated = false) { annotated ? sh(dir, 'tag', '-a', '-m', name, name) : sh(dir, 'tag', name); },
    git: (...a) => sh(dir, ...a),
  };
}

/** Publish a working repo as <base>/<owner>/<name>.git (bare), with filters allowed. Returns the bare path. */
export function publish(w, base, slug, refspecs = ['+refs/heads/*:refs/heads/*', '+refs/tags/*:refs/tags/*']) {
  const bare = path.join(base, `${slug}.git`);
  if (!fs.existsSync(bare)) { fs.mkdirSync(path.dirname(bare), { recursive: true }); sh(base, 'init', '-q', '--bare', bare); sh(bare, 'config', 'uploadpack.allowFilter', 'true'); sh(bare, 'config', 'uploadpack.allowAnySHA1InWant', 'true'); }
  sh(w.dir, 'push', '-q', '--force', bare, ...refspecs);
  return bare;
}

/** Write a manifest file for a fork and return its path. */
export function manifest(dir, name, repo, fork) {
  const file = path.join(dir, `${name}.icesuite.json`);
  fs.writeFileSync(file, JSON.stringify({ schemaVersion: 1, devkit: '1.0.0', project: { name, title: name, repo, kind: 'app' }, plugins: { 'icesuite-forkkit': '0.1.0' }, fork }, null, 2));
  return file;
}
