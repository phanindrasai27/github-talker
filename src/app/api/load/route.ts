import { NextRequest, NextResponse } from 'next/server';
import { generateRepoSummary } from '@/lib/gemini';
import { DEFAULT_MAX_FILES, fetchGitHubRepoSnapshot, parseGitHubUrl, RepositoryAccessError, RepositoryCheckError, requireSamePublicRepo, verifyPublicGitHubRepo } from '@/lib/github';
import { chunkFiles, embedRepositoryChunks } from '@/lib/rag';
import {
  buildRepoKey,
  getPublicRepo,
  purgeRepoId,
  purgeRepoName,
  saveRepo,
  toLoadedRepoResponse,
} from '@/lib/store';

export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
  let repoFullName = '';
  try {
    const body = (await request.json()) as {
      repoUrl?: string;
      repo_url?: string;
      branch?: string;
      maxFiles?: number;
      forceReload?: boolean;
    };

    const rawUrl = (body.repoUrl ?? body.repo_url ?? '').trim();
    const parsed = parseGitHubUrl(rawUrl);
    repoFullName = `${parsed.owner}/${parsed.repo}`;
    const requestedBranch = body.branch?.trim() || parsed.branch;
    const maxFiles = typeof body.maxFiles === 'number' ? body.maxFiles : DEFAULT_MAX_FILES;

    // Return cached repository immediately if branch matches and reload is not forced
    if (!body.forceReload && requestedBranch) {
      let verified;
      try {
        verified = await verifyPublicGitHubRepo(parsed.owner, parsed.repo);
      } catch (err) {
        if (err instanceof RepositoryAccessError) {
          if (err.repositoryId) purgeRepoId(err.repositoryId);
          else purgeRepoName(`${parsed.owner}/${parsed.repo}`);
        }
        throw err;
      }
      const possibleKey = buildRepoKey(verified.id, requestedBranch);
      const cached = await getPublicRepo(possibleKey);
      if (cached) {
        return NextResponse.json(toLoadedRepoResponse(cached));
      }
    }

    const snapshot = await fetchGitHubRepoSnapshot({
      owner: parsed.owner,
      repo: parsed.repo,
      branch: requestedBranch,
      maxFiles,
    });

    const repoKey = buildRepoKey(
      snapshot.metadata.repositoryId,
      snapshot.metadata.branch
    );

    if (!body.forceReload) {
      const existing = await getPublicRepo(repoKey);
      if (existing && existing.stats.indexedFileCount >= snapshot.files.length) {
        return NextResponse.json(toLoadedRepoResponse(existing));
      }
    }

    if (snapshot.files.length === 0) {
      return NextResponse.json(
        {
          error:
            'No supported source or documentation files were found in this repository.',
        },
        { status: 400 }
      );
    }

    const { chunks, totalLines } = chunkFiles(snapshot.files);
    const totalBytes = snapshot.files.reduce((sum, f) => sum + f.size, 0);

    // Select representative files for the architectural summary (README, manifests, top prioritized files)
    const sampleFiles = snapshot.files.slice(0, 12).map((f) => ({
      path: f.path,
      content: f.content,
    }));

    const { owner, repo, repositoryId } = snapshot.metadata;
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

    const record = {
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
    saveRepo(record);
    return NextResponse.json(toLoadedRepoResponse(record));
  } catch (err: unknown) {
    if (err instanceof RepositoryCheckError) {
      return NextResponse.json({ error: err.message, code: err.code }, { status: 503 });
    }
    if (err instanceof RepositoryAccessError) {
      let purged: number[] = [];
      if (err.repositoryId) {
        purgeRepoId(err.repositoryId);
        purged = [err.repositoryId];
      } else if (repoFullName) {
        purged = purgeRepoName(repoFullName);
      }
      return NextResponse.json({
        error: err.message,
        code: err.code,
        repositoryId: err.repositoryId,
        branch: err.branch,
        purgedRepositoryIds: purged,
      }, { status: 403 });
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

    return NextResponse.json({ error: message }, { status });
  }
}
