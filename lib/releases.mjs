// Upstream's stable releases, read with git ls-remote (no API, no clone).
import { git, repoUrl } from './git.mjs';
import { parseLsRemoteTags, stableTags } from './tags.mjs';

/** { url, tags, stable, latest } for a loaded fork section. `latest` is { name, sha } or null. */
export function upstreamReleases(fk, env = process.env) {
  const url = repoUrl(fk.upstream, env);
  const tags = parseLsRemoteTags(git(['ls-remote', '--tags', url]));
  const stable = stableTags(tags, fk.tagPattern);
  return { url, tags, stable, latest: stable[0] || null };
}
