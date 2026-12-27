import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

// Only this repository's own source modules resolve extensionless relative imports.
const srcRoot = new URL('../src/', import.meta.url).href;

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith('@/lib/')) {
      return nextResolve(new URL(`../src/lib/${specifier.slice(6)}.ts`, import.meta.url).href, context);
    }
    if (specifier.startsWith('./') && !/\\.[a-z]+$/.test(specifier) && (context.parentURL ?? '').startsWith(srcRoot))
      return nextResolve(`${specifier}.ts`, context);
    if (specifier === 'next/server') return nextResolve('next/server.js', context);
    return nextResolve(specifier, context);
  },
});
const { POST: postChat } = await import('../src/app/api/chat/route.ts');

function request(body) {
  return new Request('http://localhost/api/chat', { method: 'POST', body: JSON.stringify(body) });
}

test('a chat request without a repository or a question is refused before anything else happens', async () => {
  for (const body of [{}, { repoKey: 'github:1@main' }, { question: 'what does it do' }, { repoKey: '   ', question: '  ' }]) {
    const res = await postChat(request(body));
    assert.equal(res.status, 400, `${JSON.stringify(body)} should be refused`);
    assert.match((await res.json()).error, /repoKey and question/);
  }
});

test('a chat request for a repository that is not loaded says so, and says to reload', async () => {
  globalThis.__githubTalkerVerifiedStore = new Map();
  try {
    const res = await postChat(request({ repoKey: 'github:404@main', question: 'what does it do' }));
    assert.equal(res.status, 404);
    const body = await res.json();
    assert.equal(body.code, 'REPO_NOT_LOADED');
    assert.match(body.error, /reload/i);
  } finally {
    delete globalThis.__githubTalkerVerifiedStore;
    delete globalThis.__githubTalkerStore;
  }
});

test('a focused file that is not in the verified tree is refused', async (t) => {
  // getPublicRepo re-checks the repository before the route uses the record, so
  // the metadata call has to answer; nothing else is reached.
  t.mock.method(globalThis, 'fetch', async () =>
    Response.json({
      id: 7,
      owner: { login: 'example-owner' },
      name: 'example-repo',
      full_name: 'example-owner/example-repo',
      default_branch: 'main',
      visibility: 'public',
      private: false,
    })
  );
  globalThis.__githubTalkerVerifiedStore = new Map([
    [
      'github:7@main',
      {
        repoKey: 'github:7@main',
        metadata: { repositoryId: 7, commitSha: 'a'.repeat(40), owner: 'example-owner', repo: 'example-repo', fullName: 'example-owner/example-repo', branch: 'main' },
        stats: { indexedFileCount: 1 },
        tree: [{ path: 'src/known.ts', name: 'known.ts', type: 'blob', size: 10, indexed: true, language: 'TypeScript' }],
        summary: { overview: '', architecture: '' },
        files: new Map(),
        chunks: [],
        loadedAt: 1,
      },
    ],
  ]);
  try {
    const res = await postChat(
      request({ repoKey: 'github:7@main', question: 'what is in it', focusedFile: '../../etc/passwd' })
    );
    assert.equal(res.status, 400);
    assert.match((await res.json()).error, /not in the verified repository tree/);
  } finally {
    delete globalThis.__githubTalkerVerifiedStore;
    delete globalThis.__githubTalkerStore;
  }
});
