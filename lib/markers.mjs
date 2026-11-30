// icesuite fork markers: every line the fork adds to an upstream file carries the manifest's marker.
//
// Generalized from IceFin Player's scripts/icefin/hook-count.sh, rule for rule, so the two agree:
// - an upstream file is one that exists in the base; only modified files count (--diff-filter=M);
// - the base defaults to merge-base(HEAD, the mirror branch), so it moves forward after each upstream merge;
// - an added line passes if it contains the marker, or sits directly below an added line that does (for
//   formats without trailing comments); a hunk or file boundary ends that cover;
// - paths in `exempt` are skipped.
// Read-only: it runs git diff in a working clone and changes nothing.
import fs from 'node:fs';
import path from 'node:path';
import { git } from './git.mjs';

/** The base for a fork: merge-base(head, first mirror ref that exists), or null. */
export function defaultBase(repo, branch, head = 'HEAD') {
  for (const ref of [branch, `origin/${branch}`, `upstream/${branch}`]) {
    if (git(['rev-parse', '-q', '--verify', `${ref}^{commit}`], { cwd: repo, allowFail: true }) !== null) {
      return { ref, base: git(['merge-base', head, ref], { cwd: repo }) };
    }
  }
  return null;
}

/**
 * Count marked and unmarked added lines in a `git diff -U0` text. Mirrors hook-count.sh's awk program,
 * including its quirks (a removed line that starts with "-- " reads as a header and isn't counted).
 */
export function countMarkers(diff, marker) {
  const files = new Map();
  const tot = { add: 0, del: 0, marked: 0, covered: 0, unmarked: 0 };
  const unmarked = [];
  let file = null, prevmark = false;
  const f = () => { if (!files.has(file)) files.set(file, { add: 0, del: 0, marked: 0, covered: 0, unmarked: 0 }); return files.get(file); };
  for (const line of diff.split('\n')) {
    if (line.startsWith('+++ b/')) { file = line.slice(6); prevmark = false; continue; }
    if (line.startsWith('--- ')) continue;
    if (line.startsWith('@@')) { prevmark = false; continue; }
    if (line.startsWith('-')) { f().del++; tot.del++; continue; }
    if (line.startsWith('+')) {
      const r = f(); r.add++; tot.add++;
      const text = line.slice(1);
      if (text.includes(marker)) { r.marked++; tot.marked++; prevmark = true; continue; }
      if (prevmark) { r.covered++; tot.covered++; prevmark = false; continue; }
      r.unmarked++; tot.unmarked++; unmarked.push({ file, line: text });
    }
  }
  return { files: Object.fromEntries(files), totals: { ...tot, files: files.size }, unmarked };
}

/** Run the check in `repo`. Returns { base, baseRef, head, ...countMarkers }. */
export function checkMarkers(fk, { repo, base = null, head = 'HEAD' }) {
  if (!fk.marker) throw new Error('the fork section names no "marker"');
  let baseRef = null;
  if (!base) {
    const d = defaultBase(repo, fk.branches.upstream, head);
    if (!d) throw new Error(`no base: fetch the mirror branch (git fetch origin ${fk.branches.upstream}) or pass --base`);
    base = d.base; baseRef = d.ref;
  }
  const excludes = fk.exempt.map((p) => `:(exclude)${p}`);
  const diff = git(['diff', '-U0', '--no-color', '--diff-filter=M', base, head, '--', '.', ...excludes], { cwd: repo });
  return { base, baseRef, head, marker: fk.marker, ...countMarkers(diff, fk.marker) };
}

/** Text report, in hook-count.sh's shape. */
export function formatMarkers(r) {
  const t = r.totals;
  const out = [`markers: ${t.files} upstream files touched vs ${r.base}; ${t.add} lines added (${t.marked} marked, ${t.covered} covered by a marker line above), ${t.del} removed`];
  for (const [file, c] of Object.entries(r.files)) out.push(`  ${file.padEnd(48)} +${c.add} -${c.del}  markers ${c.marked}${c.unmarked ? `  UNMARKED ${c.unmarked}` : ''}`);
  if (t.unmarked) {
    out.push(`markers: FAIL, unmarked lines in upstream files (each needs "${r.marker}: <reason>"):`);
    r.unmarked.slice(0, 20).forEach((u) => out.push(`  ${u.file}: ${u.line}`));
    if (r.unmarked.length > 20) out.push(`  … and ${r.unmarked.length - 20} more`);
  } else out.push('markers: OK');
  return out;
}

/** Markdown summary (a CI step summary). */
export function markdownMarkers(r) {
  const t = r.totals;
  const rows = Object.entries(r.files).map(([f, c]) => `| \`${f}\` | ${c.add} | ${c.del} | ${c.marked} | ${c.unmarked} |`);
  return [`## ${r.marker} count`, `${t.files} upstream files, ${t.add} added lines, ${t.marked} marked, ${t.del} removed, ${t.unmarked} unmarked`, '',
    '| File | + | - | markers | unmarked |', '|---|---|---|---|---|', ...rows, ''].join('\n');
}

export function cmdMarkersOne(f, opts, { env = process.env, log = console.log } = {}) {
  const repo = path.resolve(opts.repo || env.ICESUITE_ROOT || process.cwd());
  const r = checkMarkers(f.fork, { repo, base: opts.base, head: opts.head || 'HEAD' });
  if (opts.json) log(JSON.stringify(r, null, 2)); else formatMarkers(r).forEach((l) => log(l));
  const summary = opts.summary || (env.GITHUB_STEP_SUMMARY && env.CI === 'true' ? env.GITHUB_STEP_SUMMARY : null);
  if (summary) fs.appendFileSync(summary, markdownMarkers(r));
  return r.totals.unmarked ? 1 : 0;
}
