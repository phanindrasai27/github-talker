import { RepositoryAccessError, requireSamePublicRepo } from './github';
import type {
  CodeChunk,
  LoadedRepoResponse,
  RepoMetadata,
  RepoStats,
  RepoSummary,
  RepoSummaryListItem,
  SkippedIndexFile,
  TreeItem,
} from './types';

export interface StoredRepo {
  repoKey: string;
  metadata: RepoMetadata;
  stats: RepoStats;
  summary: RepoSummary;
  tree: TreeItem[];
  files: Map<string, { content: string; language: string }>;
  chunks: CodeChunk[];
  skippedFiles?: SkippedIndexFile[];
  loadedAt: number;
}

const MAX_REPOS_IN_MEMORY = 12;

declare global {
  var __githubTalkerStore: Map<string, StoredRepo> | undefined;
  var __githubTalkerVerifiedStore: Map<string, StoredRepo> | undefined;
}

function getStoreMap(): Map<string, StoredRepo> {
  // Old records were keyed by owner/name and are not safe to reuse.
  globalThis.__githubTalkerStore?.clear();
  if (!globalThis.__githubTalkerVerifiedStore) {
    globalThis.__githubTalkerVerifiedStore = new Map<string, StoredRepo>();
  }
  return globalThis.__githubTalkerVerifiedStore;
}

export function buildRepoKey(repositoryId: number, branch: string): string {
  return `github:${repositoryId}@${branch}`;
}

export function purgeRepoName(fullName: string): number[] {
  const wanted = fullName.toLowerCase();
  const map = getStoreMap();
  const purged: number[] = [];
  for (const [key, value] of Array.from(map.entries())) {
    if (value.metadata.fullName.toLowerCase() === wanted) {
      map.delete(key);
      if (!purged.includes(value.metadata.repositoryId)) purged.push(value.metadata.repositoryId);
    }
  }
  return purged;
}

export function purgeRepoId(repositoryId: number): void {
  const map = getStoreMap();
  for (const key of Array.from(map.keys())) {
    if (key.startsWith(`github:${repositoryId}@`)) map.delete(key);
  }
}

export async function revalidateStoredRepo(repo: StoredRepo): Promise<void> {
  try {
    await requireSamePublicRepo(repo.metadata.owner, repo.metadata.repo, repo.metadata.repositoryId, repo.metadata.branch);
  } catch (err) {
    if (err instanceof RepositoryAccessError) purgeRepoId(repo.metadata.repositoryId);
    throw err;
  }
}

export function saveRepo(record: StoredRepo): void {
  const map = getStoreMap();
  for (const [key, old] of map) {
    if (old.metadata.fullName.toLowerCase() === record.metadata.fullName.toLowerCase() &&
        old.metadata.repositoryId !== record.metadata.repositoryId) map.delete(key);
  }
  if (map.has(record.repoKey)) {
    map.delete(record.repoKey);
  }
  map.set(record.repoKey, record);

  // Evict oldest repository if above memory cap
  while (map.size > MAX_REPOS_IN_MEMORY) {
    const oldestKey = map.keys().next().value;
    if (oldestKey) map.delete(oldestKey);
    else break;
  }
}

function getRepo(repoKey: string): StoredRepo | undefined {
  return getStoreMap().get(repoKey);
}

export async function getPublicRepo(repoKey: string): Promise<StoredRepo | undefined> {
  const repo = getRepo(repoKey);
  if (repo) {
    if (!Number.isSafeInteger(repo.metadata.repositoryId) || !/^[a-f0-9]{40}$/i.test(repo.metadata.commitSha ?? '') ||
        repo.repoKey !== buildRepoKey(repo.metadata.repositoryId, repo.metadata.branch)) {
      getStoreMap().delete(repoKey);
      throw new RepositoryAccessError(
        'An old repository session was removed. Reload it to continue.',
        repo.metadata.repositoryId,
        repo.metadata.branch
      );
    }
    await revalidateStoredRepo(repo);
  }
  return repo;
}

export async function listRepos(): Promise<RepoSummaryListItem[]> {
  const items: RepoSummaryListItem[] = [];
  // A repository whose check merely failed to answer is left out of this list rather than
  // shown as available, and stays cached for a later request to re-check.
  const checks = await Promise.allSettled(
    Array.from(getStoreMap().keys(), (repoKey) => getPublicRepo(repoKey))
  );
  for (const check of checks) {
    if (check.status !== 'fulfilled' || !check.value) continue;
    const r = check.value;
    items.push({
      repoKey: r.repoKey,
      fullName: r.metadata.fullName,
      branch: r.metadata.branch,
      description: r.metadata.description,
      language: r.metadata.language,
      stars: r.metadata.stars,
      indexedFileCount: r.stats.indexedFileCount,
      loadedAt: r.loadedAt,
    });
  }
  return items.sort((a, b) => b.loadedAt - a.loadedAt);
}

export function toLoadedRepoResponse(r: StoredRepo): LoadedRepoResponse {
  return {
    repoKey: r.repoKey,
    metadata: r.metadata,
    stats: r.stats,
    summary: r.summary,
    tree: r.tree,
    skippedFiles: r.skippedFiles ?? [],
    loadedAt: r.loadedAt,
  };
}
