// The handoff between adopt's two jobs (see lib/adopt.mjs).
//
// --prepare writes <dir>/adoption.json (the outcome of the merge, re-apply step and checks) and, when the merge
// was clean, <dir>/adoption.bundle: a git bundle of the adoption commits on top of the working branch.
// --publish treats both as untrusted input: the check job ran upstream's code, which could have rewritten them.
// readReport keeps only fields of the expected shape and size, and publishCheck checks the bundle against what
// the trusted job worked out itself: the bundle's head is a merge of exactly the working branch and the release,
// with the tree the trusted job got from the same merge, plus at most one re-apply commit on top.
//
// What publish cannot check is whether the checks really passed: their results come from the job that ran
// upstream's code. Code that can forge them could as well make its own tests pass, so trusting the report gives
// upstream nothing more than adopt: auto already does. It never gives upstream the token, and nothing the
// report says can change files beyond what the merge and the re-apply step produce.
import fs from 'node:fs';
import path from 'node:path';
import { git, isolatedEnv, borrowingRepo, objectsDir } from './git.mjs';

export const REPORT = 'adoption.json';
export const BUNDLE = 'adoption.bundle';
const FORMAT = 'forkkit-adoption/1';
const REF = 'refs/forkkit/adoption';
const SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const TAG = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,99}$/;
const MAX_REPORT = 4 * 1024 * 1024;
const cap = (s, n) => (s.length > n ? `${s.slice(0, n)}\n… (cut to ${n} characters)` : s);
const tail = (s, n = 8000) => (s.length > n ? `… (last ${n} characters)\n${s.slice(-n)}` : s);

/** Write the report (and, with `objects`, the bundle) for --publish. */
export function writeReport(dir, { fork, state, message = '', tag = null, tagSha = null, work = null, o = null }, objects = null) {
  fs.mkdirSync(dir, { recursive: true });
  const rep = { format: FORMAT, fork, state };
  if (state === 'skip') rep.message = message;
  else {
    Object.assign(rep, { tag, tagSha, work });
    if (state === 'conflict') rep.conflicts = o.conflicts;
    if (state === 'ready') {
      rep.o = {
        head: o.head, tree: o.tree,
        reapply: o.reapply ? { status: o.reapply.status, code: o.reapply.code, output: tail(o.reapply.output) } : null,
        checks: o.checks.map((c) => ({ name: c.name, status: c.status, code: c.code, output: tail(c.output) })),
        headMoved: !!o.headMoved, leftovers: (o.leftovers || []).slice(0, 50), reports: o.reports.slice(0, 20).map((r) => cap(r, 20000)),
      };
    }
  }
  fs.writeFileSync(path.join(dir, REPORT), `${JSON.stringify(rep, null, 2)}\n`);
  if (state === 'ready') {
    const tmp = borrowingRepo(objects);
    try {
      const env = isolatedEnv();
      git(['update-ref', REF, o.head], { cwd: tmp, env });
      git(['bundle', 'create', '-q', path.resolve(dir, BUNDLE), REF, `^${work}`], { cwd: tmp, env });
    } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  }
}

const bad = (why) => { throw new Error(`the adoption report is not valid: ${why}`); };
const str = (v, what, n = 200000) => (typeof v === 'string' ? v.slice(0, n) : bad(`${what} is not text`));
const code = (v, what) => (v === null || Number.isInteger(v) ? v : bad(`${what} is not an exit code`));
const status = (v, what, allowed) => (allowed.includes(v) ? v : bad(`${what} is "${v}"`));

/** Read and check the report --prepare wrote for fork `f`. Returns a sanitized copy. */
export function readReport(dir, f) {
  const file = path.join(dir, REPORT);
  if (!fs.existsSync(file)) throw new Error(`no ${REPORT} in ${dir} (did the check job run adopt --prepare?)`);
  if (fs.statSync(file).size > MAX_REPORT) bad('too large');
  let r;
  try { r = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { bad('not JSON'); }
  if (!r || typeof r !== 'object' || r.format !== FORMAT) bad(`format is not ${FORMAT}`);
  if (r.fork !== f.repo) bad(`it is for ${JSON.stringify(r.fork)}, not ${f.repo}`);
  const state = status(r.state, 'state', ['skip', 'conflict', 'ready']);
  if (state === 'skip') return { state };
  const out = { state, tag: TAG.test(r.tag) ? r.tag : bad('tag'), tagSha: SHA.test(r.tagSha) ? r.tagSha : bad('tagSha'), work: SHA.test(r.work) ? r.work : bad('work') };
  if (state === 'conflict') return out;
  const o = r.o;
  if (!o || typeof o !== 'object') bad('no outcome');
  if (!SHA.test(o.head) || !SHA.test(o.tree)) bad('head or tree');
  const fk = f.fork;
  let reapply = null;
  if (fk.reapply) {
    if (!o.reapply || typeof o.reapply !== 'object') bad('no re-apply result, though the manifest has a re-apply step');
    reapply = { status: status(o.reapply.status, 're-apply status', ['pass', 'fail']), code: code(o.reapply.code, 're-apply code'), output: str(o.reapply.output, 're-apply output') };
  } else if (o.reapply !== null && o.reapply !== undefined) bad('a re-apply result, though the manifest has no re-apply step');
  if (!Array.isArray(o.checks) || o.checks.length !== fk.checks.length) bad('the checks do not match the manifest');
  const checks = o.checks.map((c, i) => {
    if (!c || c.name !== fk.checks[i].name) bad(`check ${i + 1} is not "${fk.checks[i].name}"`);
    return { name: fk.checks[i].name, run: fk.checks[i].run, status: status(c.status, `check "${c.name}"`, ['pass', 'fail', 'skipped']), code: code(c.code, `check "${c.name}" code`), output: str(c.output, `check "${c.name}" output`) };
  });
  if (typeof o.headMoved !== 'boolean') bad('headMoved');
  const list = (v, what, n, len) => (Array.isArray(v) ? v.slice(0, n).map((x) => str(x, what, len)) : bad(what));
  out.o = { head: o.head, tree: o.tree, reapply, checks, headMoved: o.headMoved, leftovers: list(o.leftovers, 'leftovers', 50, 500), reports: list(o.reports, 'reports', 20, 20000) };
  return out;
}

/** A scratch bare repository borrowing the trusted clone's objects, for the bundle's commits. */
export function freshObjects(repo) {
  const dir = borrowingRepo(objectsDir(repo));
  return { dir, objects: path.join(dir, 'objects'), bundle: (d) => path.join(d, BUNDLE), remove: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

/**
 * Check the bundle against the trusted job's own results and bring its commits into `objects`. Throws when it
 * doesn't hold exactly the expected commits. Returns { blocked: [reasons the adoption may not merge itself] }.
 */
export function publishCheck(fk, rep, { objects, bundle, work, tagSha, mergedTree }) {
  if (!fs.existsSync(bundle)) throw new Error(`no ${BUNDLE} next to the report`);
  const env = isolatedEnv();
  const g = (args, allowFail = false) => git(args, { cwd: objects, env, allowFail });
  if (g(['bundle', 'verify', '-q', bundle], true) === null) throw new Error(`${BUNDLE} is not a valid bundle on top of ${work.slice(0, 7)}`);
  g(['fetch', '-q', '--no-tags', bundle, `${REF}:${REF}`]);
  const head = g(['rev-parse', `${REF}^{commit}`]);
  if (head !== rep.o.head) throw new Error(`the bundle's head is ${head.slice(0, 7)}, the report's ${rep.o.head.slice(0, 7)}`);
  if (g(['rev-parse', `${head}^{tree}`]) !== rep.o.tree) throw new Error('the bundle\'s tree is not the one the report names');
  const parents = (c) => g(['rev-list', '--parents', '-n', '1', c]).split(' ').slice(1);
  let merge = head;
  let reapply = null;
  const hp = parents(head);
  if (hp.length === 1 && fk.reapply) { reapply = head; merge = hp[0]; }
  const mp = parents(merge);
  if (mp.length !== 2 || mp[0] !== work || mp[1] !== tagSha) {
    throw new Error(`the bundle is not a merge of ${fk.branches.work} (${work.slice(0, 7)}) and the release (${tagSha.slice(0, 7)}), with at most one re-apply commit on top`);
  }
  if (g(['rev-parse', `${merge}^{tree}`]) !== mergedTree) throw new Error('the bundle\'s merge commit does not have the tree this job got from the same merge');
  const blocked = [];
  if (reapply) {
    const touched = g(['diff-tree', '--no-commit-id', '--name-only', '-r', merge, reapply]).split('\n').filter((p) => p.startsWith('.github/'));
    if (touched.length) blocked.push(`the re-apply commit changes ${touched.slice(0, 5).join(', ')}${touched.length > 5 ? ', …' : ''} (workflows need a person's review)`);
  }
  return { blocked };
}
