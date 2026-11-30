// Find icesuite-devkit's public modules (manifest loader, schema validator).
// Under `icesuite fork …` devkit sets ICESUITE_DEVKIT to its own folder; run directly, forkkit looks in
// node_modules and then in npm's global folder. forkkit has no dependencies of its own.
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';

const cache = new Map();

function candidates(name, env) {
  const out = [];
  if (env.ICESUITE_DEVKIT) out.push(() => pathToFileURL(path.join(env.ICESUITE_DEVKIT, 'lib', `${name}.mjs`)).href);
  out.push(() => `icesuite-devkit/${name}`);
  out.push(() => {
    const root = execFileSync('npm', ['root', '-g'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    return pathToFileURL(path.join(root, 'icesuite-devkit', 'lib', `${name}.mjs`)).href;
  });
  return out;
}

/** Import devkit's lib/<name>.mjs ("manifest" or "schema"). Throws with an install hint if devkit is absent. */
export async function devkit(name, env = process.env) {
  if (cache.has(name)) return cache.get(name);
  for (const where of candidates(name, env)) {
    try { const mod = await import(where()); cache.set(name, mod); return mod; } catch { /* next */ }
  }
  throw new Error('icesuite-devkit not found. Install devkit 1.0.0 (npm i -g https://github.com/Stealthx3/icesuite-devkit/releases/download/v1.0.0/icesuite-devkit-1.0.0.tgz) or run through `icesuite fork`.');
}
