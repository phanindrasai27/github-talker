// A load of one repository is one set of provider calls and one write to the
// session cache. The route has no state of its own, so without this a second
// request for the same repository inside the load window fetches the tree and
// the files again, embeds the same chunks again, and writes the same session
// key a second time. Two things are kept here: the loads that are running now,
// so a second caller can share one, and the order the loads for a repository
// started in, so a slow load cannot put an older snapshot back over a newer one.

declare global {
  var __githubTalkerInflightLoads: Map<string, Promise<unknown>> | undefined;
  var __githubTalkerLoadOrder:
    | { sequence: number; newest: Map<string, number> }
    | undefined;
}

function inflightLoads(): Map<string, Promise<unknown>> {
  if (!globalThis.__githubTalkerInflightLoads) {
    globalThis.__githubTalkerInflightLoads = new Map<string, Promise<unknown>>();
  }
  return globalThis.__githubTalkerInflightLoads;
}

function loadOrder(): { sequence: number; newest: Map<string, number> } {
  if (!globalThis.__githubTalkerLoadOrder) {
    globalThis.__githubTalkerLoadOrder = { sequence: 0, newest: new Map<string, number>() };
  }
  return globalThis.__githubTalkerLoadOrder;
}

/**
 * What makes two requests the same piece of work: the repository, the branch
 * asked for, how many files, and whether the cache is to be bypassed. Two
 * requests that differ in any of these produce different records, so they are
 * different loads and are allowed to run at the same time.
 *
 * The branch is part of it even when the request leaves it out: a request with
 * no branch resolves to the default branch only after the metadata call, so
 * there is nothing earlier to key on.
 */
export function buildLoadKey(params: {
  owner: string;
  repo: string;
  branch?: string;
  maxFiles: number;
  forceReload: boolean;
}): string {
  return [
    `github:${params.owner.toLowerCase()}/${params.repo.toLowerCase()}`,
    params.branch || '(default)',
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
  const order = loadOrder();
  order.sequence += 1;
  return order.sequence;
}

/**
 * Record that this load is the newest one running for `repoKey`. Called as soon
 * as the repository identity is known, which is before the provider calls, so
 * a load that finishes late still knows a later one exists.
 */
export function claimNewestLoad(repoKey: string, sequence: number): void {
  const order = loadOrder();
  const newest = order.newest.get(repoKey);
  if (newest === undefined || sequence > newest) order.newest.set(repoKey, sequence);
}

/** Whether no load for this repository started after this one. */
export function isNewestLoad(repoKey: string, sequence: number): boolean {
  return loadOrder().newest.get(repoKey) === sequence;
}
