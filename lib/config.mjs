// The fork section of .icesuite.json: load it through devkit's manifest loader, validate it with
// forkkit's schema, check the rules that span fields, and fill in defaults.
import fs from 'node:fs';
import path from 'node:path';
import { devkit } from './devkit.mjs';

export const SECTION = 'fork';
export const PLUGIN = 'icesuite-forkkit';
const SCHEMA_FILE = new URL('../schemas/fork.schema.json', import.meta.url);
export const forkSchema = () => JSON.parse(fs.readFileSync(SCHEMA_FILE, 'utf8'));

export const DEFAULTS = Object.freeze({
  track: 'releases',
  tagPattern: '^v?[0-9]+\\.[0-9]+\\.[0-9]+$',
  branches: { upstream: 'upstream', work: 'main', adoptPrefix: 'forkkit/adopt/' },
  adopt: 'review',
  overdueHours: 48,
  exempt: [],
  checks: [],
  keepOurs: [],
  watch: { paths: [], topics: [] },
});

/** Rules the schema subset can't express. Returns error strings. */
export function crossChecks(fork) {
  const errs = [];
  if (!fork || typeof fork !== 'object') return errs;
  const track = fork.track ?? DEFAULTS.track;
  if (fork.kind === 'tracking') {
    if (track !== 'releases') errs.push(`/fork/track: a tracking fork follows stable releases only (decided 28 Nov 2026); got "${track}"`);
    if (fork.forkPoint) errs.push('/fork/forkPoint: only hard forks have a fork point');
    if (fork.watch) errs.push('/fork/watch: only hard forks are watched');
  }
  if (fork.kind === 'hard') {
    if (!fork.forkPoint) errs.push('/fork/forkPoint: a hard fork must name its fork point');
    if (fork.adopt && fork.adopt !== 'none') errs.push(`/fork/adopt: a hard fork never adopts; use "none" or leave it out (got "${fork.adopt}")`);
    if (fork.frozen) errs.push('/fork/frozen: only tracking forks are frozen on a release');
    if (track === 'releases') errs.push('/fork/track: a hard fork watches an upstream branch; name it (e.g. "main")');
  }
  if (fork.tagPattern) { try { new RegExp(fork.tagPattern, 'u'); } catch (e) { errs.push(`/fork/tagPattern: not a valid regular expression (${e.message})`); } }
  return errs;
}

/** The fork section with every default filled in. */
export function withDefaults(fork) {
  const kind = fork.kind;
  return {
    ...DEFAULTS,
    ...fork,
    adopt: fork.adopt ?? (kind === 'hard' ? 'none' : DEFAULTS.adopt),
    branches: { ...DEFAULTS.branches, ...(fork.branches || {}) },
    watch: { ...DEFAULTS.watch, ...(fork.watch || {}) },
  };
}

/**
 * Load one manifest: a repository root (folder holding .icesuite.json) or a manifest file.
 * Returns { file, root, data, name, repo, fork, errors, warnings }. Never throws for a bad file.
 */
export async function loadFork(target) {
  const { loadManifest, checkManifest } = await devkit('manifest');
  const { validate, formatErrors } = await devkit('schema');
  const isFile = fs.existsSync(target) && fs.statSync(target).isFile();
  const owned = { [SECTION]: PLUGIN };
  let m;
  if (isFile) {
    m = { root: path.dirname(path.resolve(target)), file: path.resolve(target), exists: true, data: null, errors: [], warnings: [] };
    try { m.data = JSON.parse(fs.readFileSync(target, 'utf8')); Object.assign(m, checkManifest(m.data, { owned })); }
    catch (e) { m.errors.push(`not valid JSON (${e.message})`); }
  } else {
    m = loadManifest(path.resolve(target), { owned });
    if (!m.exists) m.errors.push(`no .icesuite.json in ${target}`);
  }
  const out = { file: m.file, root: m.root, data: m.data, errors: [...m.errors], warnings: [...m.warnings], fork: null };
  const d = m.data || {};
  out.name = (d.project && (d.project.title || d.project.name)) || path.basename(m.root);
  out.repo = d.project && d.project.repo;
  if (m.data && d[SECTION] === undefined) out.errors.push('no "fork" section');
  else if (m.data) {
    out.errors.push(...formatErrors(validate(forkSchema(), d[SECTION], [SECTION])), ...crossChecks(d[SECTION]));
    if (!out.errors.length) out.fork = withDefaults(d[SECTION]);
  }
  return out;
}
