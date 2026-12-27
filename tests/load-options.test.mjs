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
    if (specifier.startsWith('./') && !/\.[a-z]+$/.test(specifier) && (context.parentURL ?? '').startsWith(srcRoot))
      return nextResolve(`${specifier}.ts`, context);
    return nextResolve(specifier, context);
  },
});
const {
  buildLoadBody,
  resolveMaxFiles,
  DEFAULT_MAX_FILES,
  MAX_FILES_CEILING,
  FILE_COUNT_OPTIONS,
} = await import('../src/lib/load-options.ts');

// These go through the path the landing screen uses - the request body it
// builds - rather than through the route's fallback, because #21 changed the
// default and the app kept sending a literal 60 past it.

test('the landing screen sends no file count until someone picks one', () => {
  const body = buildLoadBody({ repoUrl: 'https://github.com/example-owner/example-repo' });
  assert.deepEqual(body, { repoUrl: 'https://github.com/example-owner/example-repo' });
  assert.equal('maxFiles' in body, false, 'an unset count must be absent, not a literal');
  assert.equal(JSON.stringify(body).includes('maxFiles'), false);
});

test('an explicitly undefined count is also left out', () => {
  const body = buildLoadBody({ repoUrl: 'https://github.com/example-owner/example-repo', maxFiles: undefined });
  assert.equal('maxFiles' in body, false);
});

test('the body the landing screen builds resolves to the server default', () => {
  const body = buildLoadBody({ repoUrl: 'https://github.com/example-owner/example-repo' });
  assert.equal(resolveMaxFiles(body.maxFiles), DEFAULT_MAX_FILES);
  assert.equal(DEFAULT_MAX_FILES, 80);
});

test('a picked count is sent, and clamped to what the server honours', () => {
  assert.equal(buildLoadBody({ repoUrl: 'x', maxFiles: 60 }).maxFiles, 60);
  assert.equal(resolveMaxFiles(200), MAX_FILES_CEILING);
  assert.equal(resolveMaxFiles(1), 15);
  assert.equal(resolveMaxFiles(Number.NaN), DEFAULT_MAX_FILES);
});

test('the picker offers the default it will get', () => {
  assert.ok(FILE_COUNT_OPTIONS.includes(DEFAULT_MAX_FILES), 'the default must be one of the choices');
  for (const option of FILE_COUNT_OPTIONS) {
    assert.ok(option >= 15 && option <= MAX_FILES_CEILING, `${option} is outside what the server honours`);
  }
  assert.equal(new Set(FILE_COUNT_OPTIONS).size, FILE_COUNT_OPTIONS.length, 'no duplicate choices');
});

test('a reload asks for at least what the session already holds', () => {
  // WorkspaceApp's reload path: the same builder, with a floor of the default.
  const body = buildLoadBody({ repoUrl: 'x', maxFiles: Math.max(100, DEFAULT_MAX_FILES), forceReload: true });
  assert.equal(body.maxFiles, 100);
  assert.equal(body.forceReload, true);
});
