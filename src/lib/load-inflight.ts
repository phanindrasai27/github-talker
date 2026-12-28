// A load of one repository is one set of provider calls and one write to the
// session cache. The route has no state of its own, so without this a second
// request for the same repository inside the load window fetches the tree and
// the files again, embeds the same chunks again, and writes the same session
// key a second time. Two things are kept here: the loads that are running now,
// so a second caller can share one, and which load for a repository started
// last, so a slow load cannot put an older snapshot back over a newer one.

declare global {
  var __githubTalkerInflightLoads: Map<string, Promise<unknown>> | undefined;
  var __githubTalkerLoadOrder: Map<string, LoadOrder> | undefined;
  var __githubTalkerLoadSequence: number | undefined;
}

interface LoadOrder {
  // The sequence number of the load for this repository that started last.
  newest: number;
  // How many of its loads are still running. The entry is dropped when the last
  // one finishes, so the map only ever holds repositories being loaded now
  // rather than one entry per repository ever seen.
  running: number;
}

function inflightLoads(): Map<string, Promise<unknown>> {
  if (!globalThis.__githubTalkerInflightLoads) {
    globalThis.__githubTalkerInflightLoads = new Map<string, Promise<unknown>>();
  }
  return globalThis.__githubTalkerInflightLoads;
}

function loadOrder(): Map<string, LoadOrder> {
  if (!globalThis.__githubTalkerLoadOrder) {
    globalThis.__githubTalkerLoadOrder = new Map<string, LoadOrder>();
  }
  return globalThis.__githubTalkerLoadOrder;
}

/**
 * What makes two requests the same piece of work: the repository, the branch
 * being loaded, how many files, and whether the cache is to be bypassed. Two
 * requests that differ in any of these produce different records, so they are
 * different loads and are allowed to run at the same time.
 *
 * The branch is the one the load will actually read, not the one the request
 * spelled: a request that names no branch resolves to the default branch before
 * this key is built, so `owner/repo` and `owner/repo` with `branch: main` are
 * one key on a repository whose default branch is main.
 */
export function buildLoadKey(params: {
  owner: string;
  repo: string;
  branch: string;
  maxFiles: number;
  forceReload: boolean;
}): string {
  return [
    `github:${params.owner.toLowerCase()}/${params.repo.toLowerCase()}`,
    params.branch,
    String(params.maxFiles),
    params.forceReload ? 'force' : 'cached',
  ].join('|');
}

/**
 * Run `run` once for `key`. A caller that arrives while the same load is
 * running gets that load's promise and `shared: true`, rather than starting a
 * second one. The entry is dropped when the load settles, so a later request
 * starts fresh and sees whatever was cached.
 */
export function loadOnce<T>(
  key: string,
  run: () => Promise<T>
): { promise: Promise<T>; shared: boolean } {
  const loads = inflightLoads();
  const existing = loads.get(key) as Promise<T> | undefined;
  if (existing) return { promise: existing, shared: true };

  const promise = run().finally(() => {
    if (loads.get(key) === promise) loads.delete(key);
  });
  loads.set(key, promise);
  return { promise, shared: false };
}

/** A number that orders loads by when their requests arrived. */
export function nextLoadSequence(): number {
  return (globalThis.__githubTalkerLoadSequence = (globalThis.__githubTalkerLoadSequence ?? 0) + 1);
}

/**
 * Record that this load is running for `repoKey` and that it started at
 * `sequence`. Called as soon as the repository identity is known, which is
 * before the provider calls, so a load that finishes late still knows a later
 * one exists. Every call needs its `releaseLoad` when the load settles.
 */
export function claimNewestLoad(repoKey: string, sequence: number): void {
  const order = loadOrder();
  const entry = order.get(repoKey);
  if (!entry) {
    order.set(repoKey, { newest: sequence, running: 1 });
    return;
  }
  entry.running += 1;
  if (sequence > entry.newest) entry.newest = sequence;
}

/** Mark this load finished, and forget the repository once nothing is running. */
export function releaseLoad(repoKey: string): void {
  const order = loadOrder();
  const entry = order.get(repoKey);
  if (!entry) return;
  entry.running -= 1;
  if (entry.running <= 0) order.delete(repoKey);
}

/** Whether no load for this repository started after this one. */
export function isNewestLoad(repoKey: string, sequence: number): boolean {
  return loadOrder().get(repoKey)?.newest === sequence;
}
