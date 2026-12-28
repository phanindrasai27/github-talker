import { NextRequest, NextResponse } from 'next/server';
import { generateRepoSummary } from '@/lib/gemini';
import {
  fetchGitHubRepoSnapshot,
  parseGitHubUrl,
  RepositoryAccessError,
  RepositoryCheckError,
  requireSamePublicRepo,
  verifyPublicGitHubRepo,
  type GitHubRepoApiResponse,
} from '@/lib/github';
import {
  buildLoadKey,
  claimNewestLoad,
  isNewestLoad,
  loadOnce,
  nextLoadSequence,
  releaseLoad,
} from '@/lib/load-inflight';
import { resolveMaxFiles } from '@/lib/load-options';
import { chunkFiles, embedRepositoryChunks } from '@/lib/rag';
import {
  buildRepoKey,
  getPublicRepo,
  purgeRepoId,
  purgeRepoName,
  saveRepo,
  toLoadedRepoResponse,
  type StoredRepo,
} from '@/lib/store';

export const dynamic = 'force-dynamic';

interface LoadBody {
  repoUrl?: string;
  repo_url?: string;
  branch?: string;
  maxFiles?: number;
  forceReload?: boolean;
}

interface LoadResult {
  status: number;
  body: unknown;
}

export async function POST(request: NextRequest) {
  let body: LoadBody;
  try {
    body = (await request.json()) as LoadBody;
  } catch (err: unknown) {
    const failed = errorResult(err, '');
    return NextResponse.json(failed.body, { status: failed.status });
  }

  // The repository is confirmed, and its branch resolved, before any work
  // starts. Both are needed for the load key: a request that names no branch and
  // one that names the default branch are the same load, and the only way to
  // know that is to resolve the branch first. The answer is handed to the load
  // so this stays one metadata call per load.
  let verified: GitHubRepoApiResponse;
  let branch: string;
  let loadKey: string;
  try {
    const rawUrl = (body.repoUrl ?? body.repo_url ?? '').trim();
    const parsed = parseGitHubUrl(rawUrl);
    try {
      verified = await verifyPublicGitHubRepo(parsed.owner, parsed.repo);
    } catch (err) {
      if (err instanceof RepositoryAccessError) {
        if (err.repositoryId) purgeRepoId(err.repositoryId);
        else purgeRepoName(`${parsed.owner}/${parsed.repo}`);
      }
      throw err;
    }
    branch = body.branch?.trim() || parsed.branch || verified.default_branch || 'main';
    loadKey = buildLoadKey({
      owner: parsed.owner,
      repo: parsed.repo,
      branch,
      maxFiles: resolveMaxFiles(body.maxFiles),
      forceReload: Boolean(body.forceReload),
    });
  } catch (err: unknown) {
    const failed = errorResult(err, '');
    return NextResponse.json(failed.body, { status: failed.status });
  }

  const sequence = nextLoadSequence();
  const { promise, shared } = loadOnce(loadKey, () => runLoad(body, sequence, verified, branch));
  const result = await promise;
  // A caller that arrived while this load was already running is told what it
  // got: the result of the load it shared, not a second load of its own.
  const payload =
    shared && result.status === 200
      ? { ...(result.body as Record<string, unknown>), sharedLoad: true }
      : result.body;
  return NextResponse.json(payload, { status: result.status });
}

async function runLoad(
  body: LoadBody,
  sequence: number,
  verified: GitHubRepoApiResponse,
  branch: string
): Promise<LoadResult> {
  const owner = verified.owner.login;
  const repo = verified.name;
  const repoFullName = `${owner}/${repo}`;
  try {
    // Return cached repository immediately if the branch matches and reload is not forced
    if (!body.forceReload) {
      const cached = await getPublicRepo(buildRepoKey(verified.id, branch));
      if (cached) {
        return { status: 200, body: toLoadedRepoResponse(cached) };
      }
    }

    const snapshot = await fetchGitHubRepoSnapshot({
      owner,
      repo,
      branch,
      maxFiles: resolveMaxFiles(body.maxFiles),
      verified,
    });

    const repoKey = buildRepoKey(
      snapshot.metadata.repositoryId,
      snapshot.metadata.branch
    );

    // This load now has an identity, so a later load of the same repository can
    // be recognised as later. Claimed before the provider calls, which are the
    // long part: a load that finishes last still knows it started first.
    claimNewestLoad(repoKey, sequence);
    try {
      if (!body.forceReload) {
        const existing = await getPublicRepo(repoKey);
        if (existing && existing.stats.indexedFileCount >= snapshot.files.length) {
          return { status: 200, body: toLoadedRepoResponse(existing) };
        }
      }

      if (snapshot.files.length === 0) {
        return {
          status: 400,
          body: {
            error:
              'No supported source or documentation files were found in this repository.',
          },
        };
      }

      const { chunks, totalLines } = chunkFiles(snapshot.files);
      const totalBytes = snapshot.files.reduce((sum, f) => sum + f.size, 0);

      // Select representative files for the architectural summary (README, manifests, top prioritized files)
      const sampleFiles = snapshot.files.slice(0, 12).map((f) => ({
        path: f.path,
        content: f.content,
      }));

      const { repositoryId } = snapshot.metadata;
      // Check again after all indexing reads and immediately before the provider calls.
      await requireSamePublicRepo(owner, repo, repositoryId);
      const [embeddedChunks, summary] = await Promise.all([
        embedRepositoryChunks(chunks, snapshot.metadata),
        generateRepoSummary({
          metadata: snapshot.metadata,
          treePaths: snapshot.tree.map((t) => t.path),
          sampleFiles,
        }),
      ]);

      const fileMap = new Map<string, { content: string; language: string }>();
      for (const f of snapshot.files) {
        fileMap.set(f.path, { content: f.content, language: f.language });
      }

      const record: StoredRepo = {
        repoKey,
        metadata: snapshot.metadata,
        stats: {
          totalFilesInTree: snapshot.tree.length,
          indexedFileCount: snapshot.files.length,
          totalChunks: chunks.length,
          embeddedChunks,
          totalLines,
          totalBytes,
          skippedFileCount: snapshot.skippedFiles.length,
          skippedBytes: snapshot.skippedBytes,
          languageStats: snapshot.languageStats,
        },
        summary,
        tree: snapshot.tree,
        files: fileMap,
        chunks,
        skippedFiles: snapshot.skippedFiles,
        loadedAt: Date.now(),
      };

      await requireSamePublicRepo(owner, repo, repositoryId);
      await saveIfNewest(repoKey, sequence, record);
      return { status: 200, body: toLoadedRepoResponse(record) };
    } finally {
      releaseLoad(repoKey);
    }
  } catch (err: unknown) {
    return errorResult(err, repoFullName);
  }
}

/**
 * Write the session record unless a load of the same repository that started
 * later is the one that owns this key. The cache is keyed by repository and
 * branch, so the record kept has to be the newest snapshot's; without this the
 * survivor is whichever load finished last, which can be the older one.
 *
 * The exception is a later load that never wrote anything: a load that failed
 * must not leave the session empty when an earlier one has a usable record.
 */
async function saveIfNewest(
  repoKey: string,
  sequence: number,
  record: StoredRepo
): Promise<void> {
  if (isNewestLoad(repoKey, sequence)) {
    saveRepo(record);
    return;
  }
  const newer = await getPublicRepo(repoKey).catch(() => undefined);
  if (!newer) saveRepo(record);
}

function errorResult(err: unknown, repoFullName: string): LoadResult {
  if (err instanceof RepositoryCheckError) {
    return { status: 503, body: { error: err.message, code: err.code } };
  }
  if (err instanceof RepositoryAccessError) {
    let purged: number[] = [];
    if (err.repositoryId) {
      purgeRepoId(err.repositoryId);
      purged = [err.repositoryId];
    } else if (repoFullName) {
      purged = purgeRepoName(repoFullName);
    }
    return {
      status: 403,
      body: {
        error: err.message,
        code: err.code,
        repositoryId: err.repositoryId,
        branch: err.branch,
        purgedRepositoryIds: purged,
      },
    };
  }
  const message =
    err instanceof Error ? err.message : 'Failed to load GitHub repository.';
  const lower = message.toLowerCase();
  const status = lower.includes('not found')
    ? 404
    : lower.includes('invalid') || lower.includes('please enter') || lower.includes('only public')
      ? 400
      : lower.includes('rate limit')
        ? 429
        : 500;

  return { status, body: { error: message } };
}
