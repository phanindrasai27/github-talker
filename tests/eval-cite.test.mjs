import { test } from 'node:test';
import assert from 'node:assert/strict';
import { verifyCitation } from '../eval/cite.mjs';

// The eval is only worth its number if the checker goes red on a citation that is wrong in each
// of the ways a citation can be wrong. Each case below is one of those ways.

test('a citation to real lines with the right quote passes', () => {
  const v = verifyCitation({ file: 'src/lib/citation.ts', startLine: 13, endLine: 19,
                             quote: 'export function formatSourceSpan(span: SourceSpan): string {' });
  assert.equal(v.ok, true, v.reason);
});

test('a file that is not in the checkout fails', () => {
  const v = verifyCitation({ file: 'src/lib/nope.ts', startLine: 1, endLine: 2, quote: 'x' });
  assert.equal(v.ok, false);
  assert.match(v.reason, /no such file/);
});

test('a range past the end of the file fails', () => {
  const v = verifyCitation({ file: 'src/lib/citation.ts', startLine: 900, endLine: 901, quote: 'x' });
  assert.equal(v.ok, false);
  assert.match(v.reason, /past the end/);
});

test('a quote that is not in the cited lines fails', () => {
  const v = verifyCitation({ file: 'src/lib/rag.ts', startLine: 6, endLine: 9,
                             quote: 'const CHUNK_LINES = 40;' });
  assert.equal(v.ok, false);
  assert.match(v.reason, /not in those lines/);
});

test('a line number with no quote grounds nothing', () => {
  const v = verifyCitation({ file: 'src/lib/rag.ts', startLine: 6, endLine: 6, quote: '   ' });
  assert.equal(v.ok, false);
  assert.match(v.reason, /no quote/);
});

test('a path that leaves the checkout fails rather than reading the machine', () => {
  const v = verifyCitation({ file: '../../etc/passwd', startLine: 1, endLine: 1, quote: 'root' });
  assert.equal(v.ok, false);
  assert.match(v.reason, /outside the checkout/);
});

test('the fixture is scored as the file says, and the run is free', async () => {
  const { execFileSync } = await import('node:child_process');
  const out = execFileSync(process.execPath, ['eval/cite.mjs'], { encoding: 'utf8' });
  assert.match(out, /catches:\s+4\/4/);
  assert.match(out, /false alarms: 0\/5/);
  assert.match(out, /\$0/);
});
