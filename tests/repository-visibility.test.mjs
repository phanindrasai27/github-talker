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
    if (specifier === 'next/server') return nextResolve('next/server.js', context);
    // Source modules import each other without an extension; resolve those to .ts.
    if (specifier.startsWith('./') && !/\.[a-z]+$/.test(specifier) && (context.parentURL ?? '').startsWith(srcRoot))
      return nextResolve(`${specifier}.ts`, context);
    return nextResolve(specifier, context);
  },
});
// Loaded after the hook is registered: github.ts imports load-options.ts at run
// time now, and a static import here would be evaluated before the hook exists.
const {
  fetchGitHubRepoSnapshot,
  fetchSingleRawFile,
  isSafeGitRef,
  RepositoryAccessError,
  RepositoryCheckError,
  requireSamePublicRepo,
  treeContainsFile,
  verifyPublicGitHubRepo,
} = await import('../src/lib/github.ts');
const { buildRepoKey, getPublicRepo, listRepos, saveRepo } = await import('../src/lib/store.ts');
const { GET: getFile } = await import('../src/app/api/file/route.ts');
const { GET: getRecent } = await import('../src/app/api/repos/route.ts');
const { POST: postChat } = await import('../src/app/api/chat/route.ts');
const { POST: postLoad } = await import('../src/app/api/load/route.ts');
const { embedTexts } = await import('../src/lib/gemini.ts');

const commitSha = 'a'.repeat(40);
const treeSha = 'b'.repeat(40);
const fixture = {
  id: 101,
  owner: { login: 'example-owner' },
  name: 'example-repo',
  full_name: 'example-owner/example-repo',
  default_branch: 'main',
};
const publicFixture = { ...fixture, visibility: 'public', private: false };
function env(t, name, value) {
  const old = process.env[name];
  process.env[name] = value;
  t.after(() => { if (old === undefined) delete process.env[name]; else process.env[name] = old; });
}
function memory(t) {
  globalThis.__githubTalkerVerifiedStore = new Map();
  t.after(() => {
    delete globalThis.__githubTalkerVerifiedStore;
    delete globalThis.__githubTalkerStore;
  });
}
const metadata = { repositoryId: fixture.id, commitSha, owner: fixture.owner.login, repo: fixture.name, fullName: fixture.full_name, branch: 'main' };
const file = { path: 'src/demo.ts', type: 'blob' };
const entry = {
  repoKey: buildRepoKey(fixture.id, 'main'), metadata,
  stats: { indexedFileCount: 1 }, tree: [file],
  summary: { overview: 'Synthetic test summary' }, files: new Map([[file.path, { content: 'Synthetic test file' }]]),
  chunks: [], loadedAt: 1,
};
function request(path, body) {
  return new Request(`http://localhost${path}`, body === undefined ? undefined : { method: 'POST', body: JSON.stringify(body) });
}

for (const flags of [
  { visibility: 'private', private: true },
  { visibility: 'internal', private: true },
  { private: false },
  { visibility: 'public' },
  { visibility: 'public', private: true },
  { visibility: 'public', private: false, id: undefined },
]) {
  test(`metadata must explicitly confirm public visibility and identity: ${JSON.stringify(flags)}`, async (t) => {
    const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({ ...fixture, ...flags }));
    await assert.rejects(fetchGitHubRepoSnapshot({ owner: fixture.owner.login, repo: fixture.name }), RepositoryAccessError);
    assert.equal(fetch.mock.callCount(), 1);
  });
}

test('public metadata permits only unauthenticated commit and tree requests', async (t) => {
  env(t, 'GITHUB_TOKEN', 'offline-test-value');
  const fetch = t.mock.method(globalThis, 'fetch', async (url, options) => {
    const headers = new Headers(options.headers);
    if (String(url).includes('/commits/')) {
      assert.equal(headers.has('authorization'), false);
      return Response.json({ sha: commitSha, commit: { tree: { sha: treeSha } } });
    }
    if (String(url).includes('/git/trees/')) {
      assert.equal(headers.has('authorization'), false);
      assert.ok(String(url).includes(treeSha));
      return Response.json({ tree: [] });
    }
    assert.equal(headers.get('authorization'), 'Bearer offline-test-value');
    return Response.json(publicFixture);
  });
  const snapshot = await fetchGitHubRepoSnapshot({ owner: fixture.owner.login, repo: fixture.name });
  assert.equal(snapshot.metadata.repositoryId, fixture.id);
  assert.equal(snapshot.metadata.commitSha, commitSha);
  assert.equal(fetch.mock.callCount(), 3);
});

test('a missing repository is a denial, while an unreadable answer is only unavailable', async (t) => {
  for (const [status, expected, code] of [[404, 403, 'REPO_ACCESS_CHANGED'], [403, 403, 'REPO_ACCESS_CHANGED'], [451, 403, 'REPO_ACCESS_CHANGED'], [503, 503, 'REPO_CHECK_UNAVAILABLE']]) {
    const fetch = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status }));
    const res = await postLoad(request('/api/load', { repoUrl: fixture.full_name, forceReload: true }));
    assert.equal(res.status, expected);
    assert.equal((await res.json()).code, code);
    assert.equal(fetch.mock.callCount(), 1);
    fetch.mock.restore();
  }
});

test('a slow metadata call is aborted rather than yielding a usable record', async (t) => {
  let aborted = false;
  const fetch = t.mock.method(globalThis, 'fetch', (_url, options) => new Promise((_resolve, reject) => {
    options.signal.addEventListener('abort', () => { aborted = true; reject(options.signal.reason); }, { once: true });
  }));
  const keepAlive = setTimeout(() => {}, 100);
  try {
    await assert.rejects(verifyPublicGitHubRepo(fixture.owner.login, fixture.name, 12), RepositoryCheckError);
    assert.ok(aborted);
    assert.equal(fetch.mock.callCount(), 1);
  } finally {
    clearTimeout(keepAlive);
  }
});

test('the shared file helper requires actual validated tree membership and a pinned commit', async (t) => {
  assert.equal(isSafeGitRef('work/next'), true);
  assert.equal(isSafeGitRef('missing ref'), false);
  assert.equal(treeContainsFile([file], '/src/demo.ts'), false);
  assert.equal(treeContainsFile([file], 'src/other.ts'), false);
  const fetch = t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (String(url).startsWith('https://raw.githubusercontent.com/')) {
      assert.ok(String(url).includes(commitSha));
      assert.equal(new Headers(options.headers).has('authorization'), false);
      return new Response('synthetic file');
    }
    return Response.json(publicFixture);
  });
  assert.equal(await fetchSingleRawFile(metadata, [file], 'src/other.ts'), null);
  assert.equal(fetch.mock.callCount(), 0);
  assert.equal(await fetchSingleRawFile(metadata, [file], file.path), 'synthetic file');
  assert.equal(fetch.mock.callCount(), 2);
});

for (const [name, action] of [
  ['file view', () => getFile(request(`/api/file?repoKey=${encodeURIComponent(entry.repoKey)}&path=${encodeURIComponent(file.path)}`))],
  ['chat', () => postChat(request('/api/chat', { repoKey: entry.repoKey, question: 'What is the example?', focusedFile: file.path }))],
  ['recent detail', () => getRecent(request(`/api/repos?repoKey=${encodeURIComponent(entry.repoKey)}`))],
]) {
  test(`${name} rejects the stale identity and purges the old session`, async (t) => {
    memory(t);
    const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({ ...publicFixture, id: 202 }));
    saveRepo(entry);
    const res = await action();
    assert.equal(res.status, 403);
    assert.equal((await res.json()).code, 'REPO_ACCESS_CHANGED');
    assert.equal(await getPublicRepo(entry.repoKey), undefined);
    assert.equal(fetch.mock.callCount(), 1);
  });
}

test('recent list omits replaced records and never uses the old name-keyed cache', async (t) => {
  memory(t);
  globalThis.__githubTalkerStore = new Map([['old-name@main', entry]]);
  saveRepo(entry);
  t.mock.method(globalThis, 'fetch', async () => Response.json({ ...publicFixture, id: 202 }));
  assert.deepEqual(await listRepos(), []);
  assert.equal(globalThis.__githubTalkerStore.size, 0);
  assert.notEqual(buildRepoKey(101, 'main'), buildRepoKey(202, 'main'));
});

test('chat focus must exist in the verified tree before any retrieval', async (t) => {
  memory(t);
  saveRepo(entry);
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json(publicFixture));
  const res = await postChat(request('/api/chat', { repoKey: entry.repoKey, question: 'Read this', focusedFile: 'src/missing.ts' }));
  assert.equal(res.status, 400);
  assert.equal(fetch.mock.callCount(), 1);
});

test('a visibility change during a forced reload prevents provider calls and caching', async (t) => {
  memory(t);
  let reads = 0;
  const fetch = t.mock.method(globalThis, 'fetch', async (url) => {
    const target = String(url);
    if (target.includes('/commits/')) return Response.json({ sha: commitSha, commit: { tree: { sha: treeSha } } });
    if (target.includes('/git/trees/')) return Response.json({ tree: [{ ...file, size: 100 }] });
    if (target.startsWith('https://raw.githubusercontent.com/')) return new Response('const example = 1;');
    assert.ok(target.startsWith('https://api.github.com/repos/'));
    return Response.json(++reads === 1 ? publicFixture : { ...publicFixture, visibility: 'private', private: true });
  });
  const res = await postLoad(request('/api/load', { repoUrl: fixture.full_name, forceReload: true }));
  assert.equal(res.status, 403);
  assert.equal(fetch.mock.callCount(), 5);
  assert.deepEqual(await listRepos(), []);
});

test('fresh ID check is required immediately before embedding', async (t) => {
  env(t, 'GEMINI_API_KEY', 'offline-test-value');
  const fetch = t.mock.method(globalThis, 'fetch', async (url) => {
    assert.ok(String(url).startsWith('https://api.github.com/repos/'));
    return Response.json({ ...publicFixture, id: 202 });
  });
  await assert.rejects(requireSamePublicRepo(metadata.owner, metadata.repo, metadata.repositoryId), RepositoryAccessError);
  await assert.rejects(embedTexts(['synthetic text'], metadata), RepositoryAccessError);
  assert.equal(fetch.mock.callCount(), 2);
});

test('a transient GitHub failure refuses to serve but keeps the cached session', async (t) => {
  memory(t);
  saveRepo(entry);
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 503 }));
  const res = await getRecent(request(`/api/repos?repoKey=${encodeURIComponent(entry.repoKey)}`));
  assert.equal(res.status, 503);
  assert.equal((await res.json()).code, 'REPO_CHECK_UNAVAILABLE');
  assert.equal(fetch.mock.callCount(), 1);
  fetch.mock.restore();
  t.mock.method(globalThis, 'fetch', async () => Response.json(publicFixture));
  assert.ok(await getPublicRepo(entry.repoKey));
});

test('a definitive denial purges every cached branch of that repository', async (t) => {
  memory(t);
  const other = { ...entry, repoKey: buildRepoKey(fixture.id, 'release'), metadata: { ...metadata, branch: 'release' } };
  saveRepo(entry);
  saveRepo(other);
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 404 }));
  const res = await getFile(request(`/api/file?repoKey=${encodeURIComponent(entry.repoKey)}&path=${encodeURIComponent(file.path)}`));
  assert.equal(res.status, 403);
  assert.equal(fetch.mock.callCount(), 1);
  fetch.mock.restore();
  t.mock.method(globalThis, 'fetch', async () => Response.json(publicFixture));
  assert.equal(await getPublicRepo(entry.repoKey), undefined);
  assert.equal(await getPublicRepo(other.repoKey), undefined);
});

test('a missing file stays a file error and does not clear the session', async (t) => {
  memory(t);
  saveRepo(entry);
  const fetch = t.mock.method(globalThis, 'fetch', async (url) => {
    if (String(url).startsWith('https://raw.githubusercontent.com/')) return new Response(null, { status: 500 });
    return Response.json(publicFixture);
  });
  const missing = { ...file, path: 'src/known-but-unreadable.ts' };
  const session = { ...entry, tree: [file, missing] };
  saveRepo(session);
  const res = await getFile(request(`/api/file?repoKey=${encodeURIComponent(entry.repoKey)}&path=${encodeURIComponent(missing.path)}`));
  assert.equal(res.status, 404);
  assert.equal(fetch.mock.callCount(), 3);
  fetch.mock.restore();
  t.mock.method(globalThis, 'fetch', async () => Response.json(publicFixture));
  assert.ok(await getPublicRepo(entry.repoKey));
});

test('a denial on the load path empties every cached branch of that repository', async (t) => {
  memory(t);
  const other = { ...entry, repoKey: buildRepoKey(fixture.id, 'release'), metadata: { ...metadata, branch: 'release' } };
  saveRepo(entry);
  saveRepo(other);
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 404 }));
  const res = await postLoad(request('/api/load', { repoUrl: fixture.full_name, forceReload: true }));
  assert.equal(res.status, 403);
  assert.equal((await res.json()).code, 'REPO_ACCESS_CHANGED');
  assert.equal(fetch.mock.callCount(), 1);
  fetch.mock.restore();
  t.mock.method(globalThis, 'fetch', async () => Response.json(publicFixture));
  assert.equal(await getPublicRepo(entry.repoKey), undefined);
  assert.equal(await getPublicRepo(other.repoKey), undefined);
});

test('a renamed repository keeps its session because the ID is unchanged', async (t) => {
  memory(t);
  saveRepo(entry);
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({ ...publicFixture, full_name: 'example-owner/renamed-repo' }));
  const res = await getRecent(request(`/api/repos?repoKey=${encodeURIComponent(entry.repoKey)}`));
  assert.equal(res.status, 200);
  assert.equal(fetch.mock.callCount(), 1);
  assert.ok(await getPublicRepo(entry.repoKey));
});

test('a secondary rate limit keeps the cached session instead of treating it as a denial', async (t) => {
  memory(t);
  const other = { ...entry, repoKey: buildRepoKey(fixture.id, 'release'), metadata: { ...metadata, branch: 'release' } };
  saveRepo(entry);
  saveRepo(other);
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response('You have exceeded a secondary rate limit.', { status: 403, headers: { 'retry-after': '60' } }));
  const res = await getRecent(request(`/api/repos?repoKey=${encodeURIComponent(entry.repoKey)}`));
  assert.equal(res.status, 503);
  assert.equal((await res.json()).code, 'REPO_CHECK_UNAVAILABLE');
  assert.equal(fetch.mock.callCount(), 1);
  fetch.mock.restore();
  t.mock.method(globalThis, 'fetch', async () => Response.json(publicFixture));
  assert.ok(await getPublicRepo(entry.repoKey));
  assert.ok(await getPublicRepo(other.repoKey));
});

test('a redirect that lands on another origin is not trusted', async (t) => {
  memory(t);
  saveRepo(entry);
  const fetch = t.mock.method(globalThis, 'fetch', async () => {
    const res = Response.json(publicFixture);
    Object.defineProperty(res, 'url', { value: 'https://example.invalid/repos/example-owner/example-repo' });
    return res;
  });
  const res = await getRecent(request(`/api/repos?repoKey=${encodeURIComponent(entry.repoKey)}`));
  assert.equal(res.status, 503);
  assert.equal((await res.json()).code, 'REPO_CHECK_UNAVAILABLE');
  assert.equal(fetch.mock.callCount(), 1);
});
