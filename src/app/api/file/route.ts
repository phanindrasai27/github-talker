import { NextRequest, NextResponse } from 'next/server';
import { detectLanguage, fetchSingleRawFile, RepositoryAccessError, RepositoryCheckError, toCodeFenceLang, treeContainsFile } from '@/lib/github';
import { getPublicRepo, revalidateStoredRepo } from '@/lib/store';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url);
    const repoKey = (searchParams.get('repoKey') ?? '').trim();
    const filePath = (searchParams.get('path') ?? '').trim();

    if (!repoKey || !filePath) {
      return NextResponse.json(
        { error: 'Missing repoKey or path parameter.' },
        { status: 400 }
      );
    }

    const repo = await getPublicRepo(repoKey);
    if (!repo) {
      return NextResponse.json(
        { error: 'Repository not loaded in current session.' },
        { status: 404 }
      );
    }

    if (!treeContainsFile(repo.tree, filePath)) {
      return NextResponse.json({ error: 'This file is not in the verified repository tree.' }, { status: 400 });
    }
    const cached = repo.files.get(filePath);
    if (cached) {
      return NextResponse.json({
        path: filePath,
        language: cached.language,
        fenceLanguage: toCodeFenceLang(cached.language),
        content: cached.content,
        indexed: true,
        githubUrl: `${repo.metadata.url}/blob/${repo.metadata.commitSha}/${filePath}`,
      });
    }

    const content = await fetchSingleRawFile(
      repo.metadata,
      repo.tree,
      filePath
    );

    if (content === null) {
      return NextResponse.json(
        { error: `Could not fetch file "${filePath}" from GitHub.` },
        { status: 404 }
      );
    }

    await revalidateStoredRepo(repo);
    const language = detectLanguage(filePath);
    repo.files.set(filePath, { content, language });

    return NextResponse.json({
      path: filePath,
      language,
      fenceLanguage: toCodeFenceLang(language),
      content,
      indexed: false,
      githubUrl: `${repo.metadata.url}/blob/${repo.metadata.commitSha}/${filePath}`,
    });
  } catch (err: unknown) {
    if (err instanceof RepositoryAccessError) return NextResponse.json({ error: err.message, code: err.code, repositoryId: err.repositoryId, branch: err.branch }, { status: 403 });
    if (err instanceof RepositoryCheckError) return NextResponse.json({ error: err.message, code: err.code }, { status: 503 });
    const message = err instanceof Error ? err.message : 'Failed to load file.';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
