import { NextRequest } from 'next/server';
import { createChatResponseStream } from '@/lib/gemini';
import { detectLanguage, fetchSingleRawFile, RepositoryAccessError, RepositoryCheckError, treeContainsFile } from '@/lib/github';
import { chunkFiles, retrieveRelevantChunks } from '@/lib/rag';
import { getPublicRepo, revalidateStoredRepo } from '@/lib/store';
import type { ChatTurn } from '@/lib/types';

export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
  try {
    const body = (await request.json()) as {
      repoKey?: string;
      question?: string;
      history?: ChatTurn[];
      historyRepositoryId?: number;
      historyBranch?: string;
      focusedFile?: string;
    };

    const repoKey = (body.repoKey ?? '').trim();
    const question = (body.question ?? '').trim();

    const focusedFile = body.focusedFile?.trim() || undefined;

    if (!repoKey || !question) {
      return new Response(
        JSON.stringify({ error: 'Both repoKey and question are required.' }),
        { status: 400, headers: { 'Content-Type': 'application/json' } }
      );
    }

    const repo = await getPublicRepo(repoKey);
    if (!repo) {
      return new Response(
        JSON.stringify({
          error:
            'This repository session has expired from server memory. Click reload to re-index it.',
          code: 'REPO_NOT_LOADED',
        }),
        { status: 404, headers: { 'Content-Type': 'application/json' } }
      );
    }

    if (focusedFile && !treeContainsFile(repo.tree, focusedFile)) {
      return Response.json({ error: 'The focused file is not in the verified repository tree.' }, { status: 400 });
    }
    const history =
      body.historyRepositoryId === repo.metadata.repositoryId &&
      body.historyBranch === repo.metadata.branch &&
      Array.isArray(body.history)
        ? body.history
        : [];
    // If the user focused a file that was not indexed initially, load it at the verified commit.
    let activeChunks = repo.chunks;
    if (focusedFile && !repo.files.has(focusedFile)) {
      const fetched = await fetchSingleRawFile(
        repo.metadata,
        repo.tree,
        focusedFile
      );
      if (fetched !== null) {
        await revalidateStoredRepo(repo);
        const language = detectLanguage(focusedFile);
        repo.files.set(focusedFile, { content: fetched, language });
        const { chunks: extraChunks } = chunkFiles([
          { path: focusedFile, language, content: fetched },
        ]);
        activeChunks = [...repo.chunks, ...extraChunks];
        repo.chunks = activeChunks;
      }
    }

    await revalidateStoredRepo(repo);
    const sources = await retrieveRelevantChunks({
      chunks: activeChunks,
      metadata: repo.metadata,
      query: question,
      focusedFile,
      topK: 6,
    });

    const encoder = new TextEncoder();

    const stream = new ReadableStream({
      async start(controller) {
        const sendEvent = (payload: Record<string, unknown>) => {
          controller.enqueue(
            encoder.encode(`data: ${JSON.stringify(payload)}\n\n`)
          );
        };

        try {
          await revalidateStoredRepo(repo);
          const geminiStream = await createChatResponseStream({
            metadata: repo.metadata,
            summaryOverview: `${repo.summary.overview}\n\n${repo.summary.architecture}`,
            filePathsPreview: repo.tree.map((t) => t.path),
            sources,
            history,
            question,
            focusedFile,
            skippedFiles: repo.skippedFiles ?? [],
            skippedFileCount: repo.stats.skippedFileCount ?? (repo.skippedFiles ?? []).length,
          });

          await revalidateStoredRepo(repo);
          sendEvent({ type: 'sources', sources });
          for await (const chunk of geminiStream) {
            const text = chunk.text;
            if (text) {
              sendEvent({ type: 'delta', text });
            }
          }

          sendEvent({ type: 'done' });
        } catch (err: unknown) {
          const message =
            err instanceof Error
              ? err.message
              : 'Failed to generate a response from Gemini.';
          sendEvent({
            type: 'error',
            message,
            code: err instanceof RepositoryAccessError ? err.code : undefined,
            repositoryId: err instanceof RepositoryAccessError ? err.repositoryId : undefined,
            branch: err instanceof RepositoryAccessError ? err.branch : undefined,
          });
        } finally {
          controller.close();
        }
      },
    });

    return new Response(stream, {
      headers: {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
      },
    });
  } catch (err: unknown) {
    if (err instanceof RepositoryAccessError) return Response.json({ error: err.message, code: err.code, repositoryId: err.repositoryId, branch: err.branch }, { status: 403 });
    if (err instanceof RepositoryCheckError) return Response.json({ error: err.message, code: err.code }, { status: 503 });
    const message =
      err instanceof Error ? err.message : 'Unexpected server error.';
    return new Response(JSON.stringify({ error: message }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    });
  }
}
