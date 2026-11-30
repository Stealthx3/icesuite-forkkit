// Upstream release tags: which are stable, and which is newest.

/**
 * Parse `git ls-remote --tags` output into [{ name, sha }], where sha is the commit an annotated tag
 * points at (its peeled "^{}" line) or the tag's own object for a lightweight tag.
 */
export function parseLsRemoteTags(text) {
  const tags = new Map();
  for (const line of String(text).split('\n')) {
    const m = /^([0-9a-f]{40,64})\trefs\/tags\/(.+?)(\^\{\})?$/.exec(line.trim());
    if (!m) continue;
    const [, sha, name, peeled] = m;
    if (peeled || !tags.has(name)) tags.set(name, sha);
  }
  return [...tags].map(([name, sha]) => ({ name, sha }));
}

/** Numeric parts of a release tag: "v3.1.1" → [3, 1, 1]. */
export const versionParts = (tag) => (String(tag).match(/\d+/g) || []).map(Number);

/** Compare two release tags by their numbers, ignoring a "v" prefix: -1, 0, 1. */
export function compareTags(a, b) {
  const A = versionParts(a), B = versionParts(b);
  for (let i = 0; i < Math.max(A.length, B.length); i++) {
    const x = A[i] ?? 0, y = B[i] ?? 0;
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}

/** The tags that match the stable-release pattern, newest first. */
export function stableTags(tags, pattern) {
  const re = new RegExp(pattern, 'u');
  return tags.filter((t) => re.test(t.name ?? t)).sort((a, b) => compareTags(b.name ?? b, a.name ?? a));
}

/** The newest stable tag, or null. */
export const latestStable = (tags, pattern) => stableTags(tags, pattern)[0] ?? null;
