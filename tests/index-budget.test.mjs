import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

// Only this repository's own source modules resolve extensionless relative imports.
const srcRoot = new URL('../src/', import.meta.url).href;

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith('./') && !/\\.[a-z]+$/.test(specifier) && (context.parentURL ?? '').startsWith(srcRoot))
      return nextResolve(`${specifier}.ts`, context);
    return nextResolve(specifier, context);
  },
});
const { fetchGitHubRepoSnapshot, DEFAULT_MAX_INDEXED_BYTES, DEFAULT_MAX_FILES } = await import('../src/lib/github.ts');
const { formatUnindexedNotice } = await import('../src/lib/gemini.ts');

const commitSha = 'a'.repeat(40);
const treeSha = 'b'.repeat(40);
const fixture = {
  id: 909,
  owner: { login: 'example-owner' },
  name: 'example-repo',
  full_name: 'example-owner/example-repo',
  default_branch: 'main',
  visibility: 'public',
  private: false,
};

// Serves the three GitHub endpoints a snapshot uses, plus raw file bodies.
function mockGitHub(t, blobs, bodies) {
  const rawCalls = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const href = String(url);
    if (href.startsWith('https://raw.githubusercontent.com/')) {
      const path = href.split(`/${commitSha}/`)[1];
      rawCalls.push(decodeURIComponent(path));
      const body = bodies[path];
      if (body === undefined) return new Response(null, { status: 404 });
      return new Response(body);
    }
    if (href.includes('/commits/')) {
      return Response.json({ sha: commitSha, commit: { tree: { sha: treeSha } } });
    }
    if (href.includes('/git/trees/')) {
      return Response.json({ tree: blobs });
    }
    return Response.json(fixture);
  });
  return rawCalls;
}

test('a file larger than 250 KB is indexed in full, not cut and annotated', async (t) => {
  const body = 'x'.repeat(300000);
  const rawCalls = mockGitHub(
    t,
    [{ path: 'data/big.json', type: 'blob', size: 300000 }],
    { 'data/big.json': body }
  );
  const snapshot = await fetchGitHubRepoSnapshot({ owner: fixture.owner.login, repo: fixture.name });

  assert.deepEqual(rawCalls, ['data/big.json']);
  assert.equal(snapshot.files.length, 1);
  assert.equal(snapshot.files[0].content.length, 300000);
  assert.equal(snapshot.files[0].content, body);
  assert.equal(snapshot.files[0].content.includes('Truncated'), false);
  assert.deepEqual(snapshot.skippedFiles, []);
});

test('a file that does not fit the index budget is left out, named, and not fetched', async (t) => {
  const rawCalls = mockGitHub(
    t,
    [
      { path: 'data/huge.json', type: 'blob', size: 9_000_000 },
      { path: 'src/small.ts', type: 'blob', size: 100 },
    ],
    { 'src/small.ts': 'export const a = 1;\n' }
  );
  const snapshot = await fetchGitHubRepoSnapshot({ owner: fixture.owner.login, repo: fixture.name });

  assert.deepEqual(snapshot.files.map((f) => f.path), ['src/small.ts']);
  assert.deepEqual(rawCalls, ['src/small.ts'], 'a file left out of the index is not downloaded');
  assert.deepEqual(snapshot.skippedFiles, [
    { path: 'data/huge.json', size: 9_000_000, reason: 'total-size-budget' },
  ]);
  assert.equal(snapshot.skippedBytes, 9_000_000);
  // One large file does not cost the rest of the repository its index.
  assert.equal(snapshot.tree.find((item) => item.path === 'data/huge.json')?.indexed, false);
  assert.equal(snapshot.tree.find((item) => item.path === 'src/small.ts')?.indexed, true);
});

test('an ordinary repository is nowhere near the budget', async (t) => {
  // 1,370,237 characters is what cadence indexes at 6a73a05, the ordinary case
  // the default must never touch.
  const sizes = [1_000_000, 300_000, 70_237];
  const bodies = {
    'a/one.json': 'a'.repeat(sizes[0]),
    'b/two.ts': 'b'.repeat(sizes[1]),
    'c/three.md': 'c'.repeat(sizes[2]),
  };
  mockGitHub(
    t,
    Object.entries(bodies).map(([path, body]) => ({ path, type: 'blob', size: body.length })),
    bodies
  );
  const snapshot = await fetchGitHubRepoSnapshot({ owner: fixture.owner.login, repo: fixture.name });

  assert.equal(DEFAULT_MAX_INDEXED_BYTES >= 4 * 1_370_237, true, 'the default leaves an ordinary repository room');
  assert.equal(snapshot.files.length, 3);
  assert.equal(snapshot.files.reduce((sum, f) => sum + f.content.length, 0), 1_370_237);
  assert.deepEqual(snapshot.skippedFiles, []);
  assert.equal(snapshot.skippedBytes, 0);
});

test('the budget can be set per load and reports every file it leaves out', async (t) => {
  mockGitHub(
    t,
    [
      { path: 'a/one.ts', type: 'blob', size: 60 },
      { path: 'b/two.ts', type: 'blob', size: 60 },
      { path: 'c/three.ts', type: 'blob', size: 60 },
    ],
    { 'a/one.ts': 'a'.repeat(60), 'b/two.ts': 'b'.repeat(60), 'c/three.ts': 'c'.repeat(60) }
  );
  const snapshot = await fetchGitHubRepoSnapshot({
    owner: fixture.owner.login,
    repo: fixture.name,
    maxIndexedBytes: 120,
  });

  assert.equal(snapshot.files.length, 2);
  assert.equal(snapshot.skippedFiles.length, 1);
  assert.equal(snapshot.skippedFiles[0].reason, 'total-size-budget');
  assert.equal(snapshot.skippedBytes, 60);
});

test('the model is told which files were not loaded, and why', () => {
  const notice = formatUnindexedNotice(
    [{ path: 'library/library.json', size: 983946, reason: 'total-size-budget' }],
    3
  );
  assert.ok(notice.includes('`library/library.json`'), 'names the file');
  assert.ok(notice.includes('983,946'), 'gives its size');
  assert.ok(notice.includes('size budget'), 'gives the reason');
  assert.ok(notice.includes('3 in all'), 'gives the total it stands for');
  assert.ok(notice.includes('not loaded'), 'tells the model what to say');
  assert.equal(formatUnindexedNotice([], 0), '');
});

test('a load takes up to 80 files by default, and no more', async (t) => {
  assert.equal(DEFAULT_MAX_FILES, 80);
  const blobs = [];
  const bodies = {};
  for (let i = 0; i < 90; i++) {
    const path = `src/file${String(i).padStart(2, '0')}.ts`;
    blobs.push({ path, type: 'blob', size: 40 });
    bodies[path] = 'export const x = 1;\n';
  }
  mockGitHub(t, blobs, bodies);
  const snapshot = await fetchGitHubRepoSnapshot({ owner: fixture.owner.login, repo: fixture.name });

  assert.equal(snapshot.files.length, 80, 'the default is 80 files, not 60');
  assert.ok(snapshot.skippedFiles.length > 0);
  assert.equal(snapshot.skippedFiles[0].reason, 'file-limit');
});
