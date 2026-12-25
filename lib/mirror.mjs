// icesuite fork mirror: move the fork's upstream branch to upstream's newest stable release.
//
// Harvested from IceBreaker's sync-upstream-release.yml and IceRom's themeable-upstream.yml, with one rule
// from the plan: mirror only fast-forwards. It never rewrites the branch and never touches the working
// branch. When the branch has moved somewhere the release doesn't descend from, it refuses and files an
// issue. Deciding what to do needs only commits, read into the fork's cache repository; acting fetches the
// release into a working clone (--repo, default the repository devkit runs in) and pushes it from there,
// as a plain push that git itself rejects unless it is a fast-forward.
import fs from 'node:fs';
import path from 'node:path';
import { git, GitError, repoUrl, cacheRepo, fetchInto, remoteHeads, isAncestor, objectsDir, pushClean } from './git.mjs';
import { upstreamReleases } from './releases.mjs';
import { fileIssue } from './github.mjs';
import { Plan } from './run.mjs';

const short = (sha) => sha.slice(0, 7);

/**
 * Work out what mirror would do. Returns { state, branch, from, to, tag, message } where state is one of
 * n/a (hard fork), frozen, current, ahead (already contains the release; left alone), create,
 * fast-forward, diverged (refused).
 */
export function mirrorDecision(f, { env = process.env, forkUrl = null } = {}) {
  const fk = f.fork;
  const branch = fk.branches.upstream;
  if (fk.kind === 'hard') return { state: 'n/a', branch, message: 'a hard fork has no mirror branch' };
  if (fk.frozen) return { state: 'frozen', branch, message: `frozen on ${fk.frozen}: the ${branch} branch is left alone` };
  const rel = upstreamReleases(fk, env);
  if (!rel.latest) throw new Error(`no upstream tag matches ${fk.tagPattern}`);
  const url = forkUrl || repoUrl(f.repo, env);
  const current = remoteHeads(url)[branch] || null;
  const tag = rel.latest.name, to = rel.latest.sha;
  const base = { branch, tag, to, from: current, forkUrl: url, upstreamUrl: rel.url };
  if (!current) return { ...base, state: 'create', message: `create ${branch} at ${tag} (${short(to)})` };
  if (current === to) return { ...base, state: 'current', message: `${branch} is already at ${tag}` };

  const dir = cacheRepo(f.repo, url, rel.url, env);
  fetchInto(dir, 'fork', [`+refs/heads/${branch}:refs/fork/${branch}`]);
  fetchInto(dir, 'upstream', [`+refs/tags/${tag}:refs/up/tags/${tag}`]);
  if (isAncestor(dir, current, to)) return { ...base, state: 'fast-forward', message: `fast-forward ${branch} ${short(current)} → ${tag} (${short(to)})` };
  if (isAncestor(dir, to, current)) return { ...base, state: 'ahead', message: `${branch} (${short(current)}) already contains ${tag} and has commits past it: left alone (mirror never rewrites)` };
  return { ...base, state: 'diverged', message: `${branch} (${short(current)}) is not an ancestor of ${tag} (${short(to)}): refusing to rewrite it` };
}

/** The issue mirror files when it refuses. */
export function divergedIssue(f, d) {
  const title = `forkkit: the ${d.branch} branch has diverged from ${f.fork.upstream}`;
  const body = [
    `\`icesuite fork mirror\` would move \`${d.branch}\` to upstream's newest stable release **${d.tag}** (\`${d.to}\`), but \`${d.branch}\` is at \`${d.from}\`, which that release doesn't descend from.`,
    '',
    'Mirror only fast-forwards, so it left the branch alone. Usually upstream retagged or deleted a release, or someone committed to the mirror branch. Look at the branch, decide which history is right, and move it by hand; the next run carries on from there.',
  ].join('\n');
  return { title, body };
}

/**
 * Did GitHub refuse the push because it changes workflow files and the token lacks the workflows permission?
 * ("refusing to allow a GitHub App to create or update workflow `.github/workflows/x.yml` without `workflows`
 * permission"; an OAuth App or a personal access token gets the same with "scope".)
 */
export const isWorkflowsRejection = (e) => /refusing to allow an? .{1,40}? to create or update workflow|without [`']?workflows?[`']? (permission|scope)/i.test(String(e && e.message || e));

/** The workflow files the release changes, from `from` (or nothing, when the branch is new) to `to`, in `repo`. */
function workflowFiles(repo, d) {
  const range = d.from ? [d.from, d.to] : [git(['hash-object', '-t', 'tree', '/dev/null'], { cwd: repo }), d.to];
  let out = git(['diff', '--name-only', ...range, '--', '.github/workflows'], { cwd: repo, allowFail: true });
  if (out === null && d.from) { // the old mirror head may not be in the clone yet
    git(['fetch', '-q', '--no-tags', d.forkUrl, `refs/heads/${d.branch}`], { cwd: repo, allowFail: true });
    out = git(['diff', '--name-only', ...range, '--', '.github/workflows'], { cwd: repo, allowFail: true });
  }
  return out === null ? null : out.split('\n').filter(Boolean);
}

/** The issue mirror files when GitHub refuses the push for lack of the workflows permission. */
export function workflowsIssue(f, d, files) {
  const title = `forkkit: mirror needs the workflows permission to move ${d.branch}`;
  const list = files === null ? ['(forkkit could not list them)'] : files.length ? files.map((x) => `- \`${x}\``) : ['(none found in the diff)'];
  const body = [
    `\`icesuite fork mirror\` tried to move \`${d.branch}\` to ${f.fork.upstream}'s newest stable release **${d.tag}** (\`${d.to}\`)${d.from ? `, a fast-forward from \`${d.from}\`` : ''}, and GitHub refused the push: the release changes workflow files, and the token the run used may not create or update workflows.`,
    '',
    'Workflow files the release changes:',
    '',
    ...list,
    '',
    'The branch was left where it was. Either:',
    '',
    `- fast-forward \`${d.branch}\` to \`${d.to}\` once by hand, with a token that has the \`workflow\` scope (for example \`git push origin ${d.to}:refs/heads/${d.branch}\` from a clone with the release fetched); or`,
    '- pass `app-id` (and the `app-private-key` secret) to `fork-mirror.yml`, for a GitHub App that has the **Workflows** permission (read and write), so later releases go through on their own.',
    '',
    'The next run carries on from wherever the branch is.',
  ].join('\n');
  return { title, body };
}

/** Run mirror for one fork. Returns an exit code: 0 done or nothing to do, 1 refused or failed. */
export async function cmdMirrorOne(f, opts, { env = process.env, log = console.log, issue = fileIssue, push = pushClean } = {}) {
  const d = mirrorDecision(f, { env, forkUrl: opts.forkUrl });
  log(`mirror ${f.name}: ${d.message}`);
  const plan = new Plan({ dryRun: opts.dryRun, log: (l) => log(`  ${l}`) });
  if (d.state === 'create' || d.state === 'fast-forward') {
    const repo = path.resolve(opts.repo || env.ICESUITE_ROOT || process.cwd());
    plan.step(`fetch ${d.tag} from ${d.upstreamUrl} into ${repo}`, () => {
      if (!fs.existsSync(repo) || git(['rev-parse', '--git-dir'], { cwd: repo, allowFail: true }) === null) throw new Error(`${repo} is not a git repository (--repo names a clone of the fork)`);
      git(['fetch', '-q', '--no-tags', d.upstreamUrl, `refs/tags/${d.tag}`], { cwd: repo });
    });
    // No --force: the remote rejects anything but a fast-forward (or a new branch).
    let refused = null;
    plan.step(`push ${short(d.to)} (${d.tag}) to ${d.branch} on ${d.forkUrl}, fast-forward only`, () => {
      try { push(objectsDir(repo), d.to, d.forkUrl, `refs/heads/${d.branch}`, env); }
      catch (e) { if (e instanceof GitError && isWorkflowsRejection(e)) refused = e; else throw e; }
    });
    await plan.run();
    if (refused) {
      // Like a diverged branch, this needs a person; unlike it, nothing is wrong with the branch, so the run passes.
      const files = workflowFiles(repo, d);
      log(`  refused: ${d.tag} changes workflow files${files && files.length ? ` (${files.join(', ')})` : ''} and the token lacks the workflows permission; ${d.branch} is unchanged`);
      const { title, body } = workflowsIssue(f, d, files);
      const report = new Plan({ dryRun: opts.dryRun, log: (l) => log(`  ${l}`) });
      report.step(`file an issue in ${f.repo}: "${title}"`, async () => { const r = await issue(f.repo, title, body, env); log(`  issue #${r.number}${r.created ? '' : ' (already open; commented)'}: ${r.url}`); });
      await report.run();
    }
    return 0;
  }
  if (d.state === 'diverged') {
    const { title, body } = divergedIssue(f, d);
    plan.step(`file an issue in ${f.repo}: "${title}"`, async () => { const r = await issue(f.repo, title, body, env); log(`  issue #${r.number}${r.created ? '' : ' (already open; commented)'}: ${r.url}`); });
    await plan.run();
    return 1;
  }
  return 0;
}
