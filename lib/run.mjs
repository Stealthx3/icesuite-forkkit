// Options every fork command shares, and the dry-run plumbing.
//
// Every command that changes something builds a list of steps. With --dry-run it prints each step as
// "would …" and runs none; otherwise it prints "→ …" and runs it. Local runs default to a dry run; CI
// (CI=true, as on GitHub Actions) defaults to acting. --dry-run and --apply override either way.

/** Flags that take a value, by the option name they set: --repo (a working clone), --fork-url (read and
 * push the fork there instead of GitHub), --base and --head (markers), --summary (a Markdown file to append to), --tag (adopt: a release other than the newest), --prepare and
 * --publish (adopt's two jobs: the folder the report and bundle go to, and come from). */
export const VALUE_FLAGS = Object.freeze({ '--repo': 'repo', '--fork-url': 'forkUrl', '--base': 'base', '--head': 'head', '--summary': 'summary', '--tag': 'tag', '--prepare': 'prepare', '--publish': 'publish' });

/** Split argv into shared options and the rest. Throws on a flag that needs a value and has none. */
export function parseCommon(argv, env = process.env) {
  const opts = { dryRun: env.CI === 'true' ? false : true, dryRunExplicit: false, json: false, manifests: [], rest: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const eq = a.indexOf('=');
    const flag = eq > 0 ? a.slice(0, eq) : a;
    if (VALUE_FLAGS[flag]) {
      if (eq > 0) { opts[VALUE_FLAGS[flag]] = a.slice(eq + 1); continue; }
      if (i + 1 >= argv.length) throw new Error(`${a} needs a value`);
      opts[VALUE_FLAGS[flag]] = argv[++i];
      continue;
    }
    if (a === '--dry-run' || a === '-n') { opts.dryRun = true; opts.dryRunExplicit = true; }
    else if (a === '--apply') { opts.dryRun = false; opts.dryRunExplicit = true; }
    else if (a === '--json') opts.json = true;
    else if (a === '--manifest' || a === '-m') {
      if (i + 1 >= argv.length) throw new Error(`${a} needs a file or folder`);
      opts.manifests.push(argv[++i]);
    } else if (a.startsWith('--manifest=')) opts.manifests.push(a.slice('--manifest='.length));
    else opts.rest.push(a);
  }
  return opts;
}

/** A plan of steps that a dry run prints and a real run carries out, in order, stopping at the first failure. */
export class Plan {
  constructor({ dryRun = true, log = console.log } = {}) { this.dryRun = dryRun; this.log = log; this.steps = []; }
  /** Add a step: `what` is a one-line description, `fn` does it (sync or async). */
  step(what, fn) { this.steps.push({ what, fn }); return this; }
  async run() {
    const results = [];
    for (const s of this.steps) {
      if (this.dryRun) { this.log(`would ${s.what}`); results.push({ what: s.what, ran: false }); continue; }
      this.log(`→ ${s.what}`);
      results.push({ what: s.what, ran: true, value: await s.fn() });
    }
    if (this.dryRun && this.steps.length) this.log('(dry run: nothing changed; --apply to act)');
    return results;
  }
}
