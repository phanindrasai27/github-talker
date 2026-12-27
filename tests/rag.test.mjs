import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith('@/lib/')) {
      return nextResolve(new URL(`../src/lib/${specifier.slice(6)}.ts`, import.meta.url).href, context);
    }
    if (specifier === 'next/server') return nextResolve('next/server.js', context);
    if (specifier === './github' || specifier === './gemini') return nextResolve(`${specifier}.ts`, context);
    return nextResolve(specifier, context);
  },
});
const { chunkFiles } = await import('../src/lib/rag.ts');

test('long lines are trimmed at a line boundary, not mid-line', () => {
  const lines = Array.from({ length: 20 }, (_, i) => `line${i + 1}:` + 'y'.repeat(500));
  const { chunks } = chunkFiles([{ path: 'src/wide.ts', language: 'TypeScript', content: lines.join('\n') }]);

  assert.ok(chunks.length < 11, `expected fewer than 11 chunks, got ${chunks.length}`);
  assert.equal(chunks[0].startLine, 1);
  assert.equal(chunks[chunks.length - 1].endLine, 20);
  for (const chunk of chunks) {
    assert.equal(chunk.content.split('\n').length, chunk.endLine - chunk.startLine + 1);
    assert.ok(chunk.content.length <= 3000);
  }
  for (let i = 1; i < chunks.length; i++) {
    const overlap = chunks[i - 1].endLine - chunks[i].startLine + 1;
    assert.ok(overlap <= 15, `overlap of ${overlap} lines exceeds OVERLAP_LINES`);
  }
});

test('a single line longer than the cap stays one chunk for that line', () => {
  const { chunks } = chunkFiles([
    { path: 'bundle.min.js', language: 'JavaScript', content: 'x'.repeat(60009) },
  ]);

  assert.equal(chunks.length, 1);
  assert.equal(chunks[0].startLine, 1);
  assert.equal(chunks[0].endLine, 1);
  assert.equal(chunks[0].content.length, 3000);
});

test('a short file is still a single chunk with matching line numbers', () => {
  const { chunks, totalLines } = chunkFiles([
    { path: 'src/small.ts', language: 'TypeScript', content: 'const a = 1;\nconst b = 2;' },
  ]);

  assert.equal(totalLines, 2);
  assert.equal(chunks.length, 1);
  assert.equal(chunks[0].startLine, 1);
  assert.equal(chunks[0].endLine, 2);
  assert.equal(chunks[0].content, 'const a = 1;\nconst b = 2;');
});
