import { NextRequest, NextResponse } from 'next/server';
import { RepositoryAccessError } from '@/lib/github';
import { getPublicRepo, listRepos, toLoadedRepoResponse } from '@/lib/store';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url);
  const repoKey = (searchParams.get('repoKey') ?? '').trim();

  try {
    if (!repoKey) return NextResponse.json({ repos: await listRepos() });
    const repo = await getPublicRepo(repoKey);
    if (!repo) return NextResponse.json({ error: 'Repository not found in memory.' }, { status: 404 });
    return NextResponse.json(toLoadedRepoResponse(repo));
  } catch (error) {
    if (error instanceof RepositoryAccessError) return NextResponse.json({ error: error.message, code: error.code }, { status: 403 });
    return NextResponse.json({ error: 'Repository details are unavailable.' }, { status: 500 });
  }
}
