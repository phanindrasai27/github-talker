import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

// Only this repository's own source modules resolve extensionless relative imports.
const srcRoot = new URL('../src/', import.meta.url).href;

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith('./') && !/\.[a-z]+$/.test(specifier) && (context.parentURL ?? '').startsWith(srcRoot))
      return nextResolve(`${specifier}.ts`, context);
    return nextResolve(specifier, context);
  },
});
const { retrieveRelevantChunks } = await import('../src/lib/rag.ts');

// No chunk carries an embedding here, so retrieval is lexical and never reaches
// a provider: the suite stays offline.
const metadata = {
  repositoryId: 1,
  commitSha: 'a'.repeat(40),
  owner: 'example-owner',
  repo: 'example-repo',
  fullName: 'example-owner/example-repo',
  url: 'https://github.com/example-owner/example-repo',
  description: '',
  defaultBranch: 'main',
  branch: 'main',
  stars: 0,
  forks: 0,
  openIssues: 0,
  language: 'TypeScript',
  license: null,
  topics: [],
  updatedAt: '2026-01-01T00:00:00Z',
  homepage: null,
};

function chunk(filePath, startLine, content, extra = {}) {
  return { id: `${filePath}#${startLine}`, filePath, startLine, endLine: startLine + content.split('\n').length - 1, language: 'ts', content, ...extra };
}

test('an exact identifier ranks the chunk that defines it above a chunk that merely talks about it', async () => {
  const defining = chunk('src/retry.ts', 1, 'export function maximumRetryDelay(attempt: number) {\n  return attempt * 250;\n}');
  const talking = chunk('src/notes.md', 1, 'The retry delay is computed elsewhere; see the retry policy and the maximum number of attempts allowed.');
  const unrelated = chunk('src/colour.ts', 1, 'export const palette = ["red", "green"];');

  const sources = await retrieveRelevantChunks({
    chunks: [talking, unrelated, defining],
    query: 'maximumRetryDelay',
    metadata,
    topK: 3,
  });

  assert.equal(sources.length, 3);
  assert.equal(sources[0].filePath, 'src/retry.ts');
  assert.ok(sources[0].score >= sources[1].score);
});

test('a chunk from the focused file outranks an equal match elsewhere', async () => {
  const body = 'export function buildIndex(rows: string[]) {\n  return rows.join("\\n");\n}';
  const here = chunk('src/indexer.ts', 1, body);
  const there = chunk('lib/other/indexer.ts', 1, body);

  const sources = await retrieveRelevantChunks({
    chunks: [there, here],
    query: 'buildIndex rows',
    metadata,
    focusedFile: 'src/indexer.ts',
    topK: 2,
  });

  assert.equal(sources[0].filePath, 'src/indexer.ts');
});

test('at most two chunks per file are cited, and three for the focused file', async () => {
  const chunks = [];
  for (let i = 0; i < 6; i++) chunks.push(chunk('src/big.ts', i * 10 + 1, `export function buildIndex${i}() { return ${i}; }`));
  for (let i = 0; i < 3; i++) chunks.push(chunk('src/small.ts', i * 10 + 1, `export function buildIndexOther${i}() { return ${i}; }`));

  const plain = await retrieveRelevantChunks({ chunks, query: 'buildIndex', metadata, topK: 6 });
  const perFile = new Map();
  for (const s of plain) perFile.set(s.filePath, (perFile.get(s.filePath) ?? 0) + 1);
  for (const [file, count] of perFile) assert.ok(count <= 2, `${file} was cited ${count} times`);

  const focused = await retrieveRelevantChunks({
    chunks,
    query: 'buildIndex',
    metadata,
    focusedFile: 'src/big.ts',
    topK: 6,
  });
  assert.equal(focused.filter((s) => s.filePath === 'src/big.ts').length, 3);
});

test('topK bounds how many chunks reach the model, and a line range travels with each', async () => {
  const chunks = Array.from({ length: 12 }, (_, i) =>
    chunk(`src/file${i}.ts`, i * 5 + 1, `export const value${i} = ${i};\nexport const other${i} = ${i + 1};`)
  );
  const sources = await retrieveRelevantChunks({ chunks, query: 'value', metadata, topK: 4 });

  assert.equal(sources.length, 4);
  for (const source of sources) {
    assert.ok(source.startLine >= 1);
    assert.ok(source.endLine >= source.startLine);
    assert.equal(source.content.split('\n').length, source.endLine - source.startLine + 1);
    assert.ok(source.score > 0 && source.score <= 0.99);
  }
});

test('a character window keeps its line number and its offsets through retrieval', async () => {
  const window = chunk('library/library.json', 1, '{"id":1,"name":"x"}', { charStart: 3000, charEnd: 3020 });
  const sources = await retrieveRelevantChunks({ chunks: [window], query: 'library json name', metadata, topK: 1 });

  assert.equal(sources.length, 1);
  assert.equal(sources[0].startLine, 1);
  assert.equal(sources[0].endLine, 1);
  assert.equal(sources[0].charStart, 3000);
  assert.equal(sources[0].charEnd, 3020);
});

test('an empty index returns nothing rather than failing', async () => {
  const sources = await retrieveRelevantChunks({ chunks: [], query: 'anything', metadata });
  assert.deepEqual(sources, []);
});

test('a question phrased the way a person phrases it finds the code that answers it, not the prose around it', async () => {
  // The answer's prose never says "attempts": only its code does. The chunk that
  // shares a word with the question says it in prose and answers nothing.
  const answer = chunk(
    'src/backoff.ts',
    1,
    [
      '// Grows the wait after each failure',
      'export const MAX_ATTEMPTS = 8;',
      'export function attemptsLeft(used: number) {',
      '  return MAX_ATTEMPTS - used;',
      '}',
    ].join('\n')
  );
  const prose = chunk('src/notes.md', 1, 'The caller waits before retrying; see the design note.');
  const unrelated = chunk('src/palette.ts', 1, 'export const colours = ["red", "green"];');

  const sources = await retrieveRelevantChunks({
    chunks: [prose, unrelated, answer],
    query: 'how many attempts before it gives up',
    metadata,
    topK: 3,
  });

  assert.equal(sources.length, 3);
  assert.equal(sources[0].filePath, 'src/backoff.ts');
  assert.ok(!/attempt/i.test(answer.content.split('\n')[0]), 'the answer reaches the question through its code, not its prose');
});
