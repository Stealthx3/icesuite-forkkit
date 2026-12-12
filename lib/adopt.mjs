// icesuite fork adopt: bring a new upstream release into the fork through a checked pull request.
//
// Harvested from IceRom's themeable-upstream.yml. In a throwaway worktree of a working clone (--repo):
// merge the release into the working branch with a merge commit, resolve the manifest's keepOurs files,
// run the fork's re-apply step and commit what it changes, then run each check. Then, through the dry-run
// plan: push the adoption branch, open a pull request with the report, and either
//   - merge it, only when the manifest says "auto" AND every step explicitly passed (see autoMergeVerdict), or
//   - leave it open for review ("review", or anything not explicitly green), filing an issue when red.
// A merge conflict opens no pull request: it files an issue naming the files.
// A dry run still merges and checks in the throwaway worktree, but pushes, opens, merges and files nothing.
//
// The re-apply step and the checks run upstream's code. In CI they never share a job with the token:
//   adopt --prepare <dir>   (a job with no token) does the local part and writes adoption.json and
//                           adoption.bundle (the adoption commits) to <dir>;
//   adopt --publish <dir>   (the job with the token, which runs no upstream code) resolves the release and the
//                           working branch itself, redoes the merge, checks that the bundle holds exactly that
//                           merge (plus at most one re-apply commit, which may not touch .github/) at the head
//                           and tree the report names, then pushes, opens the pull request and merges.
// The single-process form (no --prepare or --publish) is for local runs; with --apply it refuses to run in CI.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { git, repoUrl, remoteHeads, isAncestor, scrubEnv, objectsDir, pushClean } from './git.mjs';
import { readReport, writeReport, publishCheck, freshObjects } from './adopt-handoff.mjs';
import { upstreamReleases } from './releases.mjs';
import { fetchSha, requireRepo, withWorktree, conflicted, identity } from './worktree.mjs';
import * as gh from './github.mjs';
import { Plan } from './run.mjs';

const short = (sha) => sha.slice(0, 7);
const tail = (text, n = 40) => text.trim().split('\n').slice(-n).join('\n');

/** Run a shell command in `dir`. Returns { status: 'pass' | 'fail', code, output }. */
function sh(command, dir, env) {
  const r = spawnSync('sh', ['-c', command], { cwd: dir, env, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  const output = `${r.stdout || ''}${r.stderr || ''}`;
  if (r.error) return { status: 'fail', code: null, output: `cannot run: ${r.error.message}` };
  return { status: r.status === 0 ? 'pass' : 'fail', code: r.status, output };
}

/**
 * May this adoption merge itself? Only with an explicit green on every step: the manifest says "auto", the
 * merge was clean, the re-apply step (if any) passed, there is at least one check, and every check's status
 * is exactly "pass". Anything else — a failure, a step that didn't run, no checks at all — leaves it for a person.
 * Returns { merge: boolean, reasons: string[] } (reasons say why not).
 */
export function autoMergeVerdict(fk, o) {
  const reasons = [];
  if (fk.adopt !== 'auto') reasons.push(`the manifest says adopt "${fk.adopt}"`);
  if (o.merge !== 'clean') reasons.push(`the merge was ${o.merge}`);
  if (fk.reapply && (!o.reapply || o.reapply.status !== 'pass')) reasons.push('the re-apply step did not pass');
  if (!o.checks || o.checks.length === 0) reasons.push('there are no checks, so nothing is known to be green');
  if (o.headMoved) reasons.push('a check moved HEAD (its commits are not part of the adoption)');
  for (const b of o.blocked || []) reasons.push(b);
  for (const c of o.checks || []) if (c.status !== 'pass') reasons.push(`check "${c.name}" ${c.status === 'fail' ? 'failed' : 'did not run'}`);
  return { merge: reasons.length === 0, reasons };
}

/** Red: something failed (as opposed to merely not auto-merging, e.g. review mode). */
export const isRed = (o) => o.merge !== 'clean' || (o.reapply && o.reapply.status !== 'pass') || o.checks.some((c) => c.status !== 'pass');

/**
 * Merge `tagSha` into the worktree at `dir` with a merge commit, resolving keepOurs files to the fork's side.
 * Runs no code from either side (merge drivers and filters come only from the clone's own config).
 * Returns { merge: 'clean' | 'conflict', conflicts, keptOurs, merged (the merge commit), mergedTree }.
 */
export function mergeRelease(fk, dir, id, tag, tagSha) {
  const r = { merge: 'clean', conflicts: [], keptOurs: [], merged: null, mergedTree: null };
  const msg = `Merge ${fk.upstream} ${tag} into ${fk.branches.work}`;
  if (git([...id, 'merge', '--no-ff', '--no-edit', '-q', '-m', msg, tagSha], { cwd: dir, allowFail: true }) === null) {
    let left = conflicted(dir);
    for (const p of fk.keepOurs) if (left.includes(p)) { git(['checkout', '--ours', '--', p], { cwd: dir }); git(['add', '--', p], { cwd: dir }); r.keptOurs.push(p); }
    left = conflicted(dir);
    if (left.length || (!r.keptOurs.length)) {
      r.merge = 'conflict'; r.conflicts = left.length ? left : ['(the merge failed without file conflicts)'];
      git(['merge', '--abort'], { cwd: dir, allowFail: true });
      return r;
    }
    git([...id, 'commit', '-q', '--no-edit'], { cwd: dir });
  }
  r.merged = git(['rev-parse', 'HEAD'], { cwd: dir });
  r.mergedTree = git(['rev-parse', 'HEAD^{tree}'], { cwd: dir });
  return r;
}

/** Do the local part in a worktree: merge, keepOurs, re-apply, checks. Returns the outcome. */
export async function adoptLocal(f, { repo, work, tag, tagSha, env = process.env }) {
  const fk = f.fork;
  // A token kept in the clone's config (actions/checkout does this unless persist-credentials: false) is
  // readable by the checks, which run upstream's code in a worktree sharing that config: refuse.
  if (git(['config', '--get-regexp', '^http\\..*extraheader$'], { cwd: repo, allowFail: true })) {
    throw new Error(`${repo} keeps credentials in its git config (http.*.extraheader); adopt runs upstream's code there, so it refuses (check out with persist-credentials: false)`);
  }
  const reportDir = fs.mkdtempSync(path.join(os.tmpdir(), 'forkkit-report-'));
  // The re-apply step and the checks run upstream's code: no credentials in their environment (scrubEnv), and
  // from then on git runs in the clone without them too (untrusted), since that code can change the clone.
  const stepEnv = { ...scrubEnv(env), FORKKIT_TAG: tag, FORKKIT_UPSTREAM: fk.upstream, FORKKIT_REPORT_DIR: reportDir };
  const id = identity(repo, env);
  const objects = objectsDir(repo);
  return withWorktree(repo, work, (dir) => {
    const o = { merge: 'clean', conflicts: [], keptOurs: [], reapply: null, checks: [], reportDir, reports: [], objects };
    const u = { cwd: dir, untrusted: true };
    Object.assign(o, mergeRelease(fk, dir, id, tag, tagSha));
    if (o.merge === 'conflict') return o;
    if (fk.reapply) {
      o.reapply = sh(fk.reapply, dir, stepEnv);
      git(['add', '-A'], u);
      if (git(['diff', '--cached', '--quiet'], { ...u, allowFail: true }) === null) {
        git([...id, 'commit', '-q', '-m', `chore: adopt ${fk.upstream} ${tag}`, '-m', 'Re-applied by icesuite fork adopt.'], u);
      }
    }
    // What gets pushed is fixed here, before the checks: a check's commits or changes are never part of it.
    o.head = git(['rev-parse', 'HEAD'], u);
    o.tree = git(['rev-parse', `${o.head}^{tree}`], u);
    if (!o.reapply || o.reapply.status === 'pass') {
      for (const c of fk.checks) o.checks.push({ name: c.name, run: c.run, ...sh(c.run, dir, stepEnv) });
    } else {
      for (const c of fk.checks) o.checks.push({ name: c.name, run: c.run, status: 'skipped', code: null, output: 'not run: the re-apply step failed' });
    }
    o.leftovers = git(['status', '--porcelain'], u).split('\n').filter(Boolean);
    o.headMoved = git(['rev-parse', 'HEAD'], u) !== o.head;
    o.reports = fs.readdirSync(reportDir).filter((n) => n.endsWith('.md')).sort().map((n) => fs.readFileSync(path.join(reportDir, n), 'utf8'));
    return o;
  });
}

/** The pull request body. */
export function prBody(f, tag, o, verdict, runUrl = '') {
  const fk = f.fork;
  const icon = (s) => (s === 'pass' ? '✅' : s === 'fail' ? '❌' : '⏭️');
  const lines = [`Adopts ${fk.upstream} **${tag}**, merged into \`${fk.branches.work}\` with a merge commit by \`icesuite fork adopt\`${runUrl ? ` ([run](${runUrl}))` : ''}.`, ''];
  lines.push(verdict.merge ? '**Every step passed; this merges itself (adopt: auto).**'
    : isRed(o) ? '**Needs attention:** a step failed. This stays open and an issue names it.'
      : `**Left for review:** ${verdict.reasons.join('; ')}.`, '');
  if (o.keptOurs.length) lines.push(`Conflicts resolved to the fork's side (keepOurs): ${o.keptOurs.map((p) => `\`${p}\``).join(', ')}`, '');
  lines.push('| Step | Result |', '|---|---|');
  if (fk.reapply) lines.push(`| re-apply: \`${fk.reapply.replace(/\|/g, '\\|').slice(0, 80)}\` | ${icon(o.reapply.status)} ${o.reapply.status} |`);
  for (const c of o.checks) lines.push(`| ${c.name} | ${icon(c.status)} ${c.status}${c.code !== null && c.code !== 0 ? ` (exit ${c.code})` : ''} |`);
  if (!fk.checks.length) lines.push('| (no checks in the manifest) | — |');
  for (const c of o.checks.filter((x) => x.status === 'fail')) lines.push('', `<details><summary>${c.name}: last lines</summary>`, '', '```', tail(c.output), '```', '', '</details>');
  if (o.leftovers && o.leftovers.length) lines.push('', `Checks left ${o.leftovers.length} uncommitted change(s), not included: ${o.leftovers.slice(0, 10).map((l) => `\`${l.slice(3)}\``).join(', ')}`);
  for (const r of o.reports) lines.push('', r.trim());
  return lines.join('\n');
}

/**
 * What there is to adopt: the release, the fork's working branch and the adoption branch, all read from the
 * fork and upstream (never from a report). Returns { skip } when there is nothing to do.
 */
function resolveAdoption(f, opts, env, tagOverride = opts.tag) {
  const fk = f.fork;
  if (fk.kind === 'hard') return { skip: 'a hard fork never adopts' };
  if (fk.adopt === 'none') return { skip: 'the manifest says adopt "none"' };
  if (fk.frozen) return { skip: `frozen on ${fk.frozen}; nothing to adopt` };
  const rel = upstreamReleases(fk, env);
  const pick = tagOverride ? rel.stable.find((t) => t.name === tagOverride) : rel.latest;
  if (!pick) throw new Error(tagOverride ? `${tagOverride} is not a stable upstream release (tagPattern ${fk.tagPattern})` : `no upstream tag matches ${fk.tagPattern}`);
  const tag = pick.name;
  const url = opts.forkUrl || repoUrl(f.repo, env);
  const heads = remoteHeads(url);
  const branch = `${fk.branches.adoptPrefix}${tag}`;
  if (!heads[fk.branches.work]) throw new Error(`the fork has no "${fk.branches.work}" branch`);
  if (heads[branch]) return { skip: `${branch} already exists; adoption of ${tag} is in progress` };
  const repo = path.resolve(opts.repo || env.ICESUITE_ROOT || process.cwd());
  requireRepo(repo);
  const work = fetchSha(repo, url, `refs/heads/${fk.branches.work}`);
  const tagSha = fetchSha(repo, rel.url, `refs/tags/${tag}`);
  if (isAncestor(repo, tagSha, work)) return { skip: `${fk.branches.work} already contains ${tag}` };
  return { tag, tagSha, work, url, branch, repo };
}

const conflictIssue = (fk, tag, conflicts) => ({
  title: `forkkit: adopting ${fk.upstream} ${tag} conflicts`,
  body: [`Merging ${fk.upstream} **${tag}** into \`${fk.branches.work}\` hit conflicts in:`, '', ...conflicts.map((c) => `- \`${c}\``), '',
    'Resolve them by hand on a branch, or add a file the fork always owns to `keepOurs` in `.icesuite.json`, then run adopt again.'].join('\n'),
});

/** Push, open the pull request, merge it or file an issue. `objects` holds o.head. Returns the exit code. */
async function deliver(f, a, o, objects, opts, { env, log, api }) {
  const fk = f.fork;
  const plan = new Plan({ dryRun: opts.dryRun, log: (l) => log(`  ${l}`) });
  if (o.merge === 'conflict') {
    log(`  merge: CONFLICT in ${o.conflicts.join(', ')}`);
    const { title, body } = conflictIssue(fk, a.tag, o.conflicts);
    plan.step(`file an issue in ${f.repo}: "${title}"`, async () => { const r = await api.fileIssue(f.repo, title, body, env); log(`  issue #${r.number}: ${r.url}`); });
    await plan.run();
    return 1;
  }
  log(`  merge: clean${o.keptOurs.length ? ` (kept ours: ${o.keptOurs.join(', ')})` : ''}`);
  if (o.reapply) log(`  re-apply: ${o.reapply.status}`);
  for (const c of o.checks) log(`  check ${c.name}: ${c.status}`);
  log(`  adoption branch head ${short(o.head)}, tree ${short(o.tree)}`);
  const verdict = autoMergeVerdict(fk, o);
  const red = isRed(o);
  const title = `forkkit: adopt ${fk.upstream} ${a.tag}${red ? ' (needs attention)' : ''}`;
  const body = prBody(f, a.tag, o, verdict, env.GITHUB_RUN_ID ? `${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}` : '');
  let pr = null;
  plan.step(`push ${short(o.head)} to ${a.branch} on ${a.url}`, () => pushClean(objects, o.head, a.url, `refs/heads/${a.branch}`, env));
  plan.step(`open a pull request ${a.branch} → ${fk.branches.work}: "${title}"`, async () => { pr = await api.createPr(f.repo, { base: fk.branches.work, head: a.branch, title, body }, env); log(`  pull request #${pr.number}: ${pr.url}`); });
  if (verdict.merge) {
    plan.step(`merge it (adopt: auto, every step passed) with a merge commit`, async () => { const sha = await api.mergePr(f.repo, pr.number, o.head, `Merge ${fk.upstream} ${a.tag} (forkkit adoption #${pr.number})`, env); log(`  merged: ${sha}`); });
  } else {
    log(`  left open: ${verdict.reasons.join('; ')}`);
    if (red) {
      const failed = [...(o.reapply && o.reapply.status !== 'pass' ? ['re-apply'] : []), ...o.checks.filter((c) => c.status !== 'pass').map((c) => c.name)];
      const ititle = `forkkit: adopting ${fk.upstream} ${a.tag} needs attention`;
      plan.step(`file an issue in ${f.repo}: "${ititle}" (${failed.join(', ')})`, async () => {
        const ibody = [`The adoption pull request ${pr ? `#${pr.number}` : ''} for ${fk.upstream} **${a.tag}** stays open: ${failed.map((n) => `\`${n}\``).join(', ')} did not pass.`, '',
          'Fix the fork on the adoption branch (or upstream moved something the fork relies on), then merge the pull request by hand.'].join('\n');
        const r = await api.fileIssue(f.repo, ititle, ibody, env); log(`  issue #${r.number}: ${r.url}`);
      });
    }
  }
  await plan.run();
  return red ? 1 : 0;
}

const TOKEN_VARS = ['GH_TOKEN', 'GITHUB_TOKEN', 'GH_ENTERPRISE_TOKEN', 'GITHUB_ENTERPRISE_TOKEN'];

/**
 * Run adopt for one fork. Returns an exit code: 0 green or nothing to do, 1 red (conflict or a failed step).
 * opts.prepare / opts.publish select the two-job form (see the top of this file).
 */
export async function cmdAdoptOne(f, opts, { env = process.env, log = console.log, api = gh } = {}) {
  const fk = f.fork;
  if (opts.prepare && opts.publish) throw new Error('--prepare and --publish run in separate jobs; give one');
  if (opts.prepare) {
    const held = TOKEN_VARS.filter((k) => env[k]);
    if (held.length) throw new Error(`--prepare runs upstream's code, so its job gets no token (found ${held.join(', ')})`);
  } else if (!opts.publish && !opts.dryRun && env.CI === 'true') {
    throw new Error('in CI, adopt runs as --prepare (a job with no token) and --publish (the job with the token); see docs/WORKFLOWS.md');
  }

  if (opts.publish) return publishAdoption(f, opts, { env, log, api });

  const a = resolveAdoption(f, opts, env);
  if (a.skip) {
    log(`adopt ${f.name}: ${a.skip}`);
    if (opts.prepare) writeReport(opts.prepare, { fork: f.repo, state: 'skip', message: a.skip });
    return 0;
  }
  log(`adopt ${f.name}: ${fk.upstream} ${a.tag} (${short(a.tagSha)}) into ${fk.branches.work} (${short(a.work)})`);
  const o = await adoptLocal(f, { repo: a.repo, work: a.work, tag: a.tag, tagSha: a.tagSha, env });

  if (opts.prepare) {
    writeReport(opts.prepare, { fork: f.repo, state: o.merge === 'conflict' ? 'conflict' : 'ready', tag: a.tag, tagSha: a.tagSha, work: a.work, o }, o.objects);
    log(`  merge: ${o.merge}${o.merge === 'clean' ? `; re-apply: ${o.reapply ? o.reapply.status : '(none)'}; checks: ${o.checks.map((c) => `${c.name} ${c.status}`).join(', ') || '(none)'}` : ''}`);
    log(`  wrote the adoption report${o.merge === 'clean' ? ` and bundle (head ${short(o.head)}, tree ${short(o.tree)})` : ''} to ${opts.prepare}; --publish takes it from there`);
    return 0;
  }
  return deliver(f, a, o, o.objects, opts, { env, log, api });
}

/** The trusted half: check what --prepare left against the fork and upstream, then deliver it. */
async function publishAdoption(f, opts, { env, log, api }) {
  const fk = f.fork;
  const rep = readReport(opts.publish, f);
  const a = resolveAdoption(f, opts, env, rep.tag || opts.tag);
  if (a.skip) { log(`adopt ${f.name}: ${a.skip}`); return 0; }
  if (rep.state === 'skip') throw new Error(`the report says there is nothing to adopt, but ${a.tag} is not in ${fk.branches.work}: run the check job again`);
  if (rep.tagSha !== a.tagSha) throw new Error(`the report's ${a.tag} is ${short(rep.tagSha)}, but upstream's is ${short(a.tagSha)}`);
  if (rep.work !== a.work) { log(`adopt ${f.name}: ${fk.branches.work} moved since the checks ran (${short(rep.work)} → ${short(a.work)}); the next run adopts on the new head`); return 0; }
  log(`adopt ${f.name}: ${fk.upstream} ${a.tag} (${short(a.tagSha)}) into ${fk.branches.work} (${short(a.work)}), from the check job's report`);

  // Redo the merge here: it runs no code, so its result can be trusted, unlike anything the check job wrote.
  const id = identity(a.repo, env);
  const m = await withWorktree(a.repo, a.work, (dir) => mergeRelease(fk, dir, id, a.tag, a.tagSha));
  if (m.merge === 'conflict') {
    if (rep.state !== 'conflict') throw new Error(`the report says the merge was clean, but it conflicts here (${m.conflicts.join(', ')})`);
    return deliver(f, a, { merge: 'conflict', conflicts: m.conflicts }, null, opts, { env, log, api });
  }
  if (rep.state === 'conflict') throw new Error('the report says the merge conflicted, but it is clean here: run the check job again');

  const objects = freshObjects(a.repo);
  try {
    const shape = publishCheck(fk, rep, { objects: objects.dir, bundle: objects.bundle(opts.publish), work: a.work, tagSha: a.tagSha, mergedTree: m.mergedTree });
    const o = { ...rep.o, merge: 'clean', conflicts: [], keptOurs: m.keptOurs, head: rep.o.head, tree: rep.o.tree, blocked: shape.blocked };
    return await deliver(f, a, o, objects.objects, opts, { env, log, api });
  } finally { objects.remove(); }
}
