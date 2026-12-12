// The `icesuite fork` dispatcher. Each command is (opts) → exit code.
// Exit codes: 0 ok, 1 a fork has a problem, 2 usage or manifest error, 3 command not in this version yet.
import fs from 'node:fs';
import path from 'node:path';
import { loadFork } from './config.mjs';
import { parseCommon } from './run.mjs';
import { forkStatus, cells, formatTable } from './status.mjs';
import { cmdMirrorOne } from './mirror.mjs';
import { cmdMarkersOne } from './markers.mjs';
import { cmdCanaryOne } from './canary.mjs';
import { cmdAdoptOne } from './adopt.mjs';
import { cmdWatchOne } from './watch.mjs';

const VERSION = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;

/** Commands planned for later phases: named here so `help` shows the whole tool and they fail clearly. */
const LATER = {};

const COMMANDS = {
  status: { help: 'one line per fork: kind, adopted release or fork point, latest release, commits behind, mirror, open adoption', run: cmdStatus },
  mirror: { help: "move the fork's upstream branch to upstream's newest stable release; fast-forward only, files an issue if it can't", run: cmdMirror },
  markers: { help: 'fail when a line added to an upstream file carries no marker (--base, --head, --summary)', run: cmdMarkers },
  canary: { help: 'test-merge upstream into the working branch in a throwaway worktree; report conflicts; pushes nothing', run: (o) => each(o, cmdCanaryOne) },
  adopt: { help: 'merge a new release, re-apply, run the checks, open a pull request; merge it only when every step passed and adopt is "auto"', run: (o) => each(o, cmdAdoptOne) },
  watch: { help: 'for hard forks: upstream changes since the fork point (or the last report) in the watched paths and topics; --apply files them as an issue', run: (o) => each(o, cmdWatchOne) },
  check: { help: "validate the fork section of each manifest (the schema and the rules across fields)", run: cmdCheck },
  version: { help: 'print the forkkit version', run: () => { console.log(VERSION); return 0; } },
  help: { help: 'this list', run: () => { usage(); return 0; } },
};

function usage(out = console.log) {
  out(`icesuite fork ${VERSION} — keep a fork up with its upstream (icesuite-forkkit)

Usage: icesuite fork <command> [--manifest <file|folder>]… [--dry-run | --apply] [--json]
                     [--repo <clone>] [--fork-url <url>]

Each --manifest names a fork's .icesuite.json (or a folder holding one); without one, the repository's own.
Commands that change anything default to a dry run locally and act in CI; --dry-run and --apply override.
--repo is the working clone mirror, canary and adopt work in, and markers reads (default: this repository).
--base and --head set the range for markers and watch (watch: default the fork point, or its last report, to
the upstream branch).
adopt --tag <release> adopts a stable release other than the newest.
adopt --prepare <dir> (a CI job with no token) merges, re-applies and checks, and writes a report and bundle;
adopt --publish <dir> (the job with the token) verifies them, then pushes, opens the pull request and merges.
--fork-url reads and pushes the fork somewhere other than GitHub (a scratch copy).
`);
  const rows = [...Object.entries(COMMANDS).map(([k, c]) => [k, c.help]), ...Object.entries(LATER).map(([k, [p, h]]) => [k, `${h} (coming in ${p})`])];
  const w = Math.max(...rows.map(([k]) => k.length));
  for (const [k, h] of rows) out(`  ${k.padEnd(w)}  ${h}`);
}

/** The manifests to work on: --manifest values, else the repository root devkit passed in. */
function targets(opts, env = process.env) {
  if (opts.manifests.length) return opts.manifests;
  return [env.ICESUITE_ROOT || process.cwd()];
}

async function loadAll(opts) {
  const forks = [];
  for (const t of targets(opts)) forks.push({ target: t, ...(await loadFork(t)) });
  return forks;
}

const where = (f) => path.relative(process.cwd(), f.file || f.target) || f.target;

async function cmdCheck(opts) {
  const forks = await loadAll(opts);
  let bad = 0;
  for (const f of forks) {
    if (f.errors.length) { bad++; console.log(`✗ ${where(f)}`); f.errors.forEach((e) => console.log(`    ${e}`)); }
    else console.log(`✓ ${where(f)}: ${f.name}, ${f.fork.kind} fork of ${f.fork.upstream}`);
    f.warnings.forEach((w) => console.log(`  ! ${w}`));
  }
  return bad ? 2 : 0;
}

/** Load the manifests; print their errors. Returns the forks, or null if any manifest is broken. */
async function loadValid(opts) {
  const forks = await loadAll(opts);
  const broken = forks.filter((f) => f.errors.length);
  for (const f of broken) { console.error(`icesuite fork: ${where(f)}:`); f.errors.forEach((e) => console.error(`    ${e}`)); }
  if (opts.forkUrl && forks.length > 1) { console.error('icesuite fork: --fork-url takes one manifest'); return null; }
  return broken.length ? null : forks;
}

/** Run a per-fork command over every manifest; the exit code is the worst one. */
async function each(opts, one) {
  const forks = await loadValid(opts); if (!forks) return 2;
  let worst = 0;
  for (const f of forks) worst = Math.max(worst, await one(f, opts));
  return worst;
}

async function cmdMirror(opts) {
  const forks = await loadValid(opts); if (!forks) return 2;
  let worst = 0;
  for (const f of forks) worst = Math.max(worst, await cmdMirrorOne(f, opts));
  return worst;
}

async function cmdMarkers(opts) {
  const forks = await loadValid(opts); if (!forks) return 2;
  let worst = 0;
  for (const f of forks) worst = Math.max(worst, cmdMarkersOne(f, opts));
  return worst;
}

async function cmdStatus(opts) {
  const forks = await loadValid(opts); if (!forks) return 2;
  const recs = await Promise.all(forks.map((f) => forkStatus(f, { forkUrl: opts.forkUrl })));
  if (opts.json) console.log(JSON.stringify(recs, null, 2));
  else formatTable(recs.map(cells)).forEach((l) => console.log(l));
  return recs.some((r) => r.error || r.problems.length) ? 1 : 0;
}

export async function main(argv) {
  const [cmd, ...rest] = argv;
  if (!cmd || cmd === '-h' || cmd === '--help') { usage(); return cmd ? 0 : 2; }
  if (cmd === '-v' || cmd === '--version') return COMMANDS.version.run();
  if (LATER[cmd]) { console.error(`icesuite fork ${cmd}: not in forkkit ${VERSION} yet (planned for ${LATER[cmd][0]})`); return 3; }
  const c = COMMANDS[cmd];
  if (!c) { console.error(`icesuite fork: unknown command "${cmd}"`); usage(console.error); return 2; }
  let opts;
  try { opts = parseCommon(rest); } catch (e) { console.error(`icesuite fork ${cmd}: ${e.message}`); return 2; }
  if (opts.rest.length) { console.error(`icesuite fork ${cmd}: unexpected argument(s): ${opts.rest.join(' ')}`); return 2; }
  try { return await c.run(opts); } catch (e) { console.error(`icesuite fork ${cmd}: ${e.message}`); return 2; }
}
