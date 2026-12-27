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
const { chunkFiles } = await import('../src/lib/rag.ts');

// The helpers below read a chunk's claim back off the source file, so a chunk
// that says it holds lines 184-188, or characters 1200-3000 of line 184, is
// checked against those characters and nothing else. Sources in these tests
// use "\n" line endings, which is what chunkFiles splits on.
function sourceLines(source) {
  return source.split('\n');
}

function lineStarts(lines) {
  const starts = [];
  let offset = 0;
  for (const line of lines) {
    starts.push(offset);
    offset += line.length + 1;
  }
  return starts;
}

function claimedSpan(source, chunk) {
  const lines = sourceLines(source);
  const base = lineStarts(lines)[chunk.startLine - 1];
  if (chunk.charStart !== undefined || chunk.charEnd !== undefined) {
    assert.equal(chunk.startLine, chunk.endLine, `${chunk.id} claims a character range across more than one line`);
    assert.ok(Number.isInteger(chunk.charStart), `${chunk.id} has no integer charStart`);
    assert.ok(Number.isInteger(chunk.charEnd), `${chunk.id} has no integer charEnd`);
    assert.ok(chunk.charEnd > chunk.charStart, `${chunk.id} claims an empty character range`);
    return [base + chunk.charStart, base + chunk.charEnd];
  }
  const text = lines.slice(chunk.startLine - 1, chunk.endLine).join('\n');
  return [base, base + text.length];
}

function assertContentMatchesClaim(source, chunks) {
  const lines = sourceLines(source);
  for (const chunk of chunks) {
    if (chunk.charStart !== undefined) {
      const line = lines[chunk.startLine - 1];
      assert.equal(
        chunk.content,
        line.slice(chunk.charStart, chunk.charEnd),
        `${chunk.id} content is not the characters it claims on line ${chunk.startLine}`
      );
      assert.ok(chunk.charEnd <= line.length, `${chunk.id} claims characters past the end of line ${chunk.startLine}`);
    } else {
      assert.equal(
        chunk.content,
        lines.slice(chunk.startLine - 1, chunk.endLine).join('\n'),
        `${chunk.id} content is not the lines it claims`
      );
    }
  }
}

// Coverage is measured per source character, not per chunk: a chunk count
// stayed green for months while 97% of a line was missing. Line separators are
// the join between chunks rather than content, so they are not counted.
function assertFullCoverage(source, chunks) {
  const covered = new Uint8Array(source.length);
  for (const chunk of chunks) {
    const [start, end] = claimedSpan(source, chunk);
    for (let i = start; i < end; i++) covered[i] = 1;
  }
  let total = 0;
  let claimed = 0;
  const missing = [];
  for (let i = 0; i < source.length; i++) {
    if (source[i] === '\n') continue;
    total++;
    if (covered[i]) claimed++;
    else if (missing.length < 5) missing.push(i);
  }
  assert.equal(
    claimed,
    total,
    `${total - claimed} of ${total} source characters are claimed by no chunk (first at offsets ${missing.join(', ')})`
  );
}

test('long lines are trimmed at a line boundary, not mid-line', () => {
  const lines = Array.from({ length: 20 }, (_, i) => `line${i + 1}:` + 'y'.repeat(500));
  const source = lines.join('\n');
  const { chunks } = chunkFiles([{ path: 'src/wide.ts', language: 'TypeScript', content: source }]);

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
  assertContentMatchesClaim(source, chunks);
  assertFullCoverage(source, chunks);
});

test('a single line longer than the cap becomes windows of that line, not one truncated chunk', () => {
  const source = 'x'.repeat(60009);
  const { chunks } = chunkFiles([
    { path: 'bundle.min.js', language: 'JavaScript', content: source },
  ]);

  // This test used to assert the defect: one chunk, content.length === 3000,
  // endLine === 1, with 57009 characters of a line it claimed to hold in full
  // silently dropped. Replaced rather than deleted, so the record survives.
  assert.ok(chunks.length > 1, `expected the over-cap line split into windows, got ${chunks.length} chunk(s)`);
  for (const chunk of chunks) {
    assert.equal(chunk.startLine, 1);
    assert.equal(chunk.endLine, 1);
    assert.ok(chunk.content.length <= 3000, `${chunk.id} holds ${chunk.content.length} characters`);
    assert.equal(typeof chunk.charStart, 'number');
    assert.equal(typeof chunk.charEnd, 'number');
    assert.equal(chunk.charEnd - chunk.charStart, chunk.content.length);
  }
  assert.equal(
    chunks.reduce((sum, chunk) => sum + chunk.content.length, 0),
    source.length,
    'the windows together hold fewer characters than the line'
  );
  assertContentMatchesClaim(source, chunks);
  assertFullCoverage(source, chunks);
});

test('a window boundary lands on a delimiter instead of inside a token', () => {
  const entry = '{"id":1234,"name":"maximumRetryDelay","enabled":true},';
  const line = '[' + entry.repeat(Math.ceil(9000 / entry.length)) + ']';
  const { chunks } = chunkFiles([{ path: 'core/catalog.json', language: 'JSON', content: line }]);

  assert.ok(chunks.length > 1);
  assert.ok(line.length > 3000);
  for (const chunk of chunks) {
    const endsAtLineEnd = chunk.charEnd === line.length;
    const lastChar = line[chunk.charEnd - 1];
    assert.ok(
      endsAtLineEnd || ['}', ']', ',', ';', ' '].includes(lastChar),
      `${chunk.id} ends mid-token on ${JSON.stringify(lastChar)}`
    );
    assert.equal(chunk.content, line.slice(chunk.charStart, chunk.charEnd));
  }
  assertContentMatchesClaim(line, chunks);
  assertFullCoverage(line, chunks);
});

test('every character of a mixed file reaches a chunk', () => {
  const longLine = 'k'.repeat(7000);
  const lines = ['const a = 1;', longLine, 'const b = 2;', 'const c = 3;', 'const d = 4;'];
  const source = lines.join('\n');
  const { chunks } = chunkFiles([{ path: 'src/mixed.ts', language: 'TypeScript', content: source }]);

  assertContentMatchesClaim(source, chunks);
  assertFullCoverage(source, chunks);
});

test('a megabyte-long single line is carried in full', () => {
  // library/library.json in phanindrasai27/cadence at 6a73a05: 983,946
  // characters on one line, skipped by the old size gate and truncated by the
  // old chunker. At 3,000 characters per window that is 329 windows.
  const entry = '{"id":' + '9'.repeat(40) + ',"name":"entry","ok":true},';
  const source = ('[' + entry.repeat(Math.ceil(983946 / entry.length))).slice(0, 983946);
  const t0 = Date.now();
  const { chunks } = chunkFiles([{ path: 'library/library.json', language: 'JSON', content: source }]);
  const elapsed = Date.now() - t0;

  assert.ok(source.length === 983946);
  // A hard cut every 3,000 characters is the floor; a boundary that moves back
  // to a delimiter shortens a window, and it never moves back past half a
  // window, so the ceiling is one window per 1,500 characters.
  assert.ok(chunks.length >= Math.ceil(source.length / 3000), `${chunks.length} windows`);
  assert.ok(chunks.length <= Math.ceil(source.length / 1500) + 1, `${chunks.length} windows`);
  assert.ok(elapsed < 2000, `chunking took ${elapsed}ms`);
  for (const chunk of chunks) {
    assert.equal(chunk.startLine, 1);
    assert.equal(chunk.endLine, 1);
    assert.ok(chunk.content.length <= 3000);
  }
  assertContentMatchesClaim(source, chunks);
  assertFullCoverage(source, chunks);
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
  assert.equal(chunks[0].charStart, undefined);
  assert.equal(chunks[0].charEnd, undefined);
});
